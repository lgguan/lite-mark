import { EditorSelection, StateEffect, StateField } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { t } from "../i18n";
import { renderMarkdownToSafeHtml } from "../preview/markdownEngine";
import {
  ParsedTable,
  TableAlign,
  escapeTableCellValue,
  findTableCellDocOffset,
  parseTableAtLine,
  runTableMutation,
  splitCellAlignmentWrapper,
  unescapeTableCellValue,
  updateTableCellText,
} from "./tableCommands";

export interface TableWidgetDeps {
  onOpenLink?: (href: string) => void;
  onExecuteCommand?: (cmdId: string) => void;
  onCopyTable?: (tableMarkdown: string) => Promise<boolean> | boolean | void;
}

export const toggleTableRawSourceEffect = StateEffect.define<{ from: number; to: number } | null>();

/** Inclusive overlap test so placing the cursor on a delimiter edge reveals source marks. */
export function rangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom <= bTo && bFrom <= aTo;
}

export function selectionOverlapsRange(
  selection: EditorSelection,
  from: number,
  to: number
): boolean {
  for (const r of selection.ranges) {
    if (rangesOverlap(r.from, r.to, from, to)) return true;
  }
  return false;
}

export function selectionOverlapsLines(
  selection: EditorSelection,
  doc: EditorView["state"]["doc"],
  from: number,
  to: number
): boolean {
  const startLine = doc.lineAt(Math.max(0, from)).number;
  const endLine = doc.lineAt(Math.min(doc.length, Math.max(from, to))).number;
  for (const r of selection.ranges) {
    const selStartLine = doc.lineAt(r.from).number;
    const selEndLine = doc.lineAt(r.to).number;
    if (selStartLine <= endLine && selEndLine >= startLine) {
      return true;
    }
  }
  return false;
}

export const rawSourceTablePosField = StateField.define<{ from: number; to: number } | null>({
  create() {
    return null;
  },
  update(prev, tr) {
    for (const e of tr.effects) {
      if (e.is(toggleTableRawSourceEffect)) {
        return e.value;
      }
    }
    if (!prev) return null;
    const mappedFrom = tr.changes.mapPos(prev.from, 1);
    const mappedTo = tr.changes.mapPos(prev.to, -1);
    if (mappedTo <= mappedFrom) return null;
    if (tr.selection && !selectionOverlapsLines(tr.selection, tr.state.doc, mappedFrom, mappedTo)) {
      return null;
    }
    return { from: mappedFrom, to: mappedTo };
  },
});

interface TableCellSession {
  row: number;
  col: number;
  input: HTMLTextAreaElement;
  dirty: boolean;
  composing: boolean;
  timer: number | null;
  initialDocValue: string;
}

interface TableDomController {
  view: EditorView;
  raw: string;
  startLineZero: number;
  parsed: ParsedTable;
  toolbarEl: HTMLElement;
  tableEl: HTMLTableElement;
  activeCell: TableCellSession | null;
}

const tableControllers = new WeakMap<HTMLElement, TableDomController>();
const inputFlushers = new WeakMap<HTMLTextAreaElement, () => void>();

export function getActiveTableCellInput(view: EditorView): HTMLTextAreaElement | null {
  const active = document.activeElement;
  if (
    active instanceof HTMLTextAreaElement &&
    active.dataset.lpTableCell === "1" &&
    view.dom.contains(active)
  ) {
    return active;
  }
  return null;
}

export function flushActiveTableCell(view: EditorView): void {
  const input = getActiveTableCellInput(view);
  if (input) {
    inputFlushers.get(input)?.();
  }
}

export function focusTableCell(
  view: EditorView,
  startLineZero: number,
  row: number,
  col: number
): void {
  const host = view.dom.querySelector<HTMLElement>(
    `.cm-lp-table-editor[data-lp-table-start="${startLineZero}"]`
  );
  const ctrl = host ? tableControllers.get(host) : undefined;
  if (ctrl) {
    activateTableCell(ctrl, row, col);
  }
}

function renderCellDisplayHtml(cellMd: string): string {
  const { inner } = splitCellAlignmentWrapper(cellMd);
  if (!inner.trim()) return "";
  let html = renderMarkdownToSafeHtml(inner).trim();
  // Unwrap single-paragraph <p>...</p> wrapper so table row heights remain compact
  const singlePara = html.match(/^<p>([\s\S]*)<\/p>$/);
  if (singlePara && !singlePara[1].includes("</p>")) {
    html = singlePara[1];
  }
  return html;
}

function commitTableCellSession(ctrl: TableDomController): void {
  if (ctrl.view.state.readOnly || !ctrl.tableEl.isConnected) return;
  const session = ctrl.activeCell;
  if (!session) return;
  if (session.timer !== null) {
    window.clearTimeout(session.timer);
    session.timer = null;
  }
  if (!session.dirty) return;

  const val = session.input.value;
  session.dirty = false;
  session.initialDocValue = unescapeTableCellValue(escapeTableCellValue(val));

  const docText = ctrl.view.state.doc.toString();
  const res = updateTableCellText(
    docText,
    ctrl.startLineZero,
    session.row,
    session.col,
    val
  );
  if (!res) return;

  const doc = ctrl.view.state.doc;
  const startFrom = doc.line(res.startLine + 1).from;
  const endTo = doc.line(res.endLine + 1).to;
  ctrl.view.dispatch({
    changes: { from: startFrom, to: endTo, insert: res.tableText },
    userEvent: "input",
  });
}

function deactivateTableCell(ctrl: TableDomController, commit: boolean): void {
  const session = ctrl.activeCell;
  if (!session) return;
  if (commit) {
    commitTableCellSession(ctrl);
  } else if (session.timer !== null) {
    window.clearTimeout(session.timer);
    session.timer = null;
  }
  ctrl.activeCell = null;
  rebuildTableGrid(ctrl);
  ctrl.view.requestMeasure();
}

function activateTableCell(
  ctrl: TableDomController,
  row: number,
  col: number,
  selectAll = false
): void {
  if (ctrl.view.state.readOnly) return;
  const latestParsed =
    parseTableAtLine(ctrl.view.state.doc.toString().split("\n"), ctrl.startLineZero, 0) ??
    ctrl.parsed;
  ctrl.parsed = latestParsed;

  const safeRow = Math.max(0, Math.min(row, latestParsed.rows.length - 1));
  const safeCol = Math.max(0, Math.min(col, latestParsed.alignments.length - 1));

  if (ctrl.activeCell && ctrl.activeCell.row === safeRow && ctrl.activeCell.col === safeCol) {
    ctrl.activeCell.input.focus();
    return;
  }

  if (ctrl.activeCell) {
    commitTableCellSession(ctrl);
    if (ctrl.activeCell.timer !== null) {
      window.clearTimeout(ctrl.activeCell.timer);
    }
    ctrl.activeCell = null;
  }

  const rawCell = latestParsed.rows[safeRow]?.[safeCol] ?? "";
  const initialVal = unescapeTableCellValue(splitCellAlignmentWrapper(rawCell).inner);

  const input = document.createElement("textarea");
  input.rows = 1;
  input.className = "cm-lp-table-input";
  input.dataset.lpTableCell = "1";
  input.dataset.row = String(safeRow);
  input.dataset.col = String(safeCol);
  input.value = initialVal;

  const session: TableCellSession = {
    row: safeRow,
    col: safeCol,
    input,
    dirty: false,
    composing: false,
    timer: null,
    initialDocValue: initialVal,
  };
  ctrl.activeCell = session;
  inputFlushers.set(input, () => commitTableCellSession(ctrl));

  const autoResize = () => {
    input.style.height = "auto";
    input.style.height = `${Math.max(22, input.scrollHeight)}px`;
  };

  input.addEventListener("compositionstart", () => {
    session.composing = true;
    if (session.timer !== null) {
      window.clearTimeout(session.timer);
      session.timer = null;
    }
  });

  input.addEventListener("compositionend", () => {
    session.composing = false;
    session.dirty = true;
    autoResize();
    session.timer = window.setTimeout(() => commitTableCellSession(ctrl), 80);
  });

  input.addEventListener("input", () => {
    session.dirty = true;
    autoResize();
    ctrl.view.requestMeasure();
    if (session.composing) return;
    if (session.timer !== null) window.clearTimeout(session.timer);
    session.timer = window.setTimeout(() => commitTableCellSession(ctrl), 120);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      commitTableCellSession(ctrl);
      const colCount = ctrl.parsed.alignments.length;
      const rowCount = ctrl.parsed.rows.length;
      if (!e.shiftKey) {
        if (session.col + 1 < colCount) {
          activateTableCell(ctrl, session.row, session.col + 1, true);
        } else if (session.row + 1 < rowCount) {
          activateTableCell(ctrl, session.row + 1, 0, true);
        } else {
          const offset = findTableCellDocOffset(
            ctrl.view.state.doc.toString(),
            ctrl.startLineZero,
            session.row,
            session.col
          );
          ctrl.view.dispatch({ selection: EditorSelection.cursor(offset) });
          const res = runTableMutation(ctrl.view, { type: "add-row", above: false });
          if (res) activateTableCell(ctrl, res.targetRowIndex, 0, true);
        }
      } else {
        if (session.col > 0) {
          activateTableCell(ctrl, session.row, session.col - 1, true);
        } else if (session.row > 0) {
          activateTableCell(ctrl, session.row - 1, colCount - 1, true);
        }
      }
      return;
    }

    if (e.key === "Enter" && !e.shiftKey && !session.composing) {
      e.preventDefault();
      e.stopPropagation();
      commitTableCellSession(ctrl);
      if (session.row + 1 < ctrl.parsed.rows.length) {
        activateTableCell(ctrl, session.row + 1, session.col);
      } else {
        const offset = findTableCellDocOffset(
          ctrl.view.state.doc.toString(),
          ctrl.startLineZero,
          session.row,
          session.col
        );
        ctrl.view.dispatch({ selection: EditorSelection.cursor(offset) });
        const res = runTableMutation(ctrl.view, { type: "add-row", above: false });
        if (res) activateTableCell(ctrl, res.targetRowIndex, session.col);
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      deactivateTableCell(ctrl, true);
      ctrl.view.focus();
    }
  });

  input.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (ctrl.activeCell === session && document.activeElement !== input) {
        deactivateTableCell(ctrl, true);
      }
    }, 0);
  });

  // Sync CM6 selection so toolbar table:* actions and status bar reflect this cell
  const docOffset = findTableCellDocOffset(
    ctrl.view.state.doc.toString(),
    ctrl.startLineZero,
    safeRow,
    safeCol
  );
  ctrl.view.dispatch({ selection: EditorSelection.cursor(docOffset) });

  rebuildTableGrid(ctrl);
  autoResize();
  input.focus();
  if (selectAll) {
    input.select();
  } else {
    input.setSelectionRange(input.value.length, input.value.length);
  }
  ctrl.view.requestMeasure();
}

function rebuildTableGrid(ctrl: TableDomController): void {
  const { parsed, tableEl, activeCell } = ctrl;
  tableEl.innerHTML = "";

  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");

  parsed.rows.forEach((rowCells, rIdx) => {
    const tr = document.createElement("tr");
    parsed.alignments.forEach((colAlign, cIdx) => {
      const cellMd = rowCells[cIdx] ?? "";
      const { align: inlineAlign } = splitCellAlignmentWrapper(cellMd);
      const effectiveAlign = inlineAlign ?? colAlign;
      const cellEl = document.createElement(rIdx === 0 ? "th" : "td");
      cellEl.setAttribute("align", effectiveAlign);
      cellEl.style.textAlign = effectiveAlign;
      cellEl.dataset.row = String(rIdx);
      cellEl.dataset.col = String(cIdx);

      if (activeCell && activeCell.row === rIdx && activeCell.col === cIdx) {
        cellEl.classList.add("cm-lp-table-cell-active");
        cellEl.appendChild(activeCell.input);
      } else {
        cellEl.innerHTML = renderCellDisplayHtml(cellMd);
        cellEl.addEventListener("mousedown", (e) => {
          if ((e.target as HTMLElement | null)?.closest("a")) return;
          e.preventDefault();
          e.stopPropagation();
          activateTableCell(ctrl, rIdx, cIdx);
        });
      }
      tr.appendChild(cellEl);
    });

    if (rIdx === 0) {
      thead.appendChild(tr);
    } else {
      tbody.appendChild(tr);
    }
  });

  tableEl.appendChild(thead);
  tableEl.appendChild(tbody);

  const activeAlign = activeCell ? (parsed.alignments[activeCell.col] ?? null) : null;
  ctrl.toolbarEl.querySelectorAll<HTMLButtonElement>("[data-lp-table-align]").forEach((btn) => {
    btn.classList.toggle("is-active", activeAlign !== null && btn.dataset.lpTableAlign === activeAlign);
  });

  const dimEl = ctrl.toolbarEl.querySelector<HTMLElement>(".cm-lp-table-dim");
  if (dimEl) {
    dimEl.textContent = t("tableWidget.dimBadge", {
      rows: parsed.rows.length,
      cols: parsed.alignments.length,
    });
  }
}

export class TableEditWidget extends WidgetType {
  private parsed: ParsedTable | null;

  constructor(
    private raw: string,
    private startLineZero: number,
    private deps?: TableWidgetDeps
  ) {
    super();
    this.parsed = parseTableAtLine(raw.split("\n"), 0, 0);
  }

  eq(other: TableEditWidget): boolean {
    return other.raw === this.raw && other.startLineZero === this.startLineZero;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-lp-widget cm-lp-table-editor";
    wrapper.dataset.lpTableStart = String(this.startLineZero);
    if (this.startLineZero === 0) {
      wrapper.classList.add("is-top-edge");
    }

    const updateEdgePlacement = () => {
      const scroller = wrapper.closest(".cm-scroller");
      if (!scroller) return;
      const wRect = wrapper.getBoundingClientRect();
      const sRect = scroller.getBoundingClientRect();
      wrapper.classList.toggle("is-top-edge", wRect.top - sRect.top < 36);
    };
    wrapper.addEventListener("mouseenter", updateEdgePlacement);
    wrapper.addEventListener("focusin", updateEdgePlacement);

    const toolbar = document.createElement("div");
    toolbar.className = "cm-lp-table-toolbar";
    toolbar.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const addBtn = (
      svgInner: string,
      tooltip: string,
      onClick: (btn: HTMLButtonElement) => void,
      opts?: { alignAttr?: TableAlign; danger?: boolean; actionId?: string; parent?: HTMLElement }
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-lp-table-act-btn";
      if (opts?.danger) btn.classList.add("is-danger");
      btn.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgInner}</svg>`;
      btn.dataset.tooltip = tooltip;
      btn.setAttribute("aria-label", tooltip);
      if (opts?.alignAttr) btn.dataset.lpTableAlign = opts.alignAttr;
      if (opts?.actionId) btn.dataset.lpTableAct = opts.actionId;
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick(btn);
      });
      (opts?.parent ?? toolbar).appendChild(btn);
      return btn;
    };

    const addSep = () => {
      const sep = document.createElement("span");
      sep.className = "cm-lp-table-sep";
      toolbar.appendChild(sep);
    };

    const scrollWrap = document.createElement("div");
    scrollWrap.className = "cm-lp-table-scroll markdown-body";
    const tableEl = document.createElement("table");
    tableEl.addEventListener("click", (e) => {
      const link = (e.target as HTMLElement | null)?.closest("a");
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const wikiTarget = link.getAttribute("data-wiki-target");
      if (wikiTarget) {
        this.deps?.onOpenLink?.(`[[${wikiTarget}]]`);
        return;
      }
      const href = link.getAttribute("href");
      if (href) {
        this.deps?.onOpenLink?.(href);
      }
    });
    scrollWrap.appendChild(tableEl);

    const parsed = this.parsed ?? {
      startLine: 0,
      endLine: 0,
      rows: [[""]],
      alignments: ["left"],
      currentRowIndex: 0,
      currentColIndex: 0,
    };

    const ctrl: TableDomController = {
      view,
      raw: this.raw,
      startLineZero: this.startLineZero,
      parsed,
      toolbarEl: toolbar,
      tableEl,
      activeCell: null,
    };
    tableControllers.set(wrapper, ctrl);

    const runAction = (mutation: Parameters<typeof runTableMutation>[1]) => {
      if (ctrl.view.state.readOnly) return;
      commitTableCellSession(ctrl);
      const targetRow = ctrl.activeCell?.row ?? 0;
      const targetCol = ctrl.activeCell?.col ?? 0;
      const docOffset = findTableCellDocOffset(
        ctrl.view.state.doc.toString(),
        ctrl.startLineZero,
        targetRow,
        targetCol
      );
      ctrl.view.dispatch({ selection: EditorSelection.cursor(docOffset) });
      const res = runTableMutation(ctrl.view, mutation);
      if (res) {
        activateTableCell(ctrl, res.targetRowIndex, res.targetColIndex);
      }
    };

    const deleteWholeTable = () => {
      if (ctrl.view.state.readOnly) return;
      const targetRow = ctrl.activeCell?.row ?? 0;
      const targetCol = ctrl.activeCell?.col ?? 0;
      ctrl.activeCell = null;
      const docOffset = findTableCellDocOffset(
        ctrl.view.state.doc.toString(),
        ctrl.startLineZero,
        targetRow,
        targetCol
      );
      ctrl.view.dispatch({ selection: EditorSelection.cursor(docOffset) });
      runTableMutation(ctrl.view, { type: "delete-table" });
    };

    // Group 1: Row operations (insert above, insert below, delete row)
    addBtn(
      '<path d="M2.5 3.5h11M8 13V6.5M5.5 9L8 6.5 10.5 9"/>',
      t("tableWidget.addRowAbove"),
      () => runAction({ type: "add-row", above: true }),
      { actionId: "row-above" }
    );
    addBtn(
      '<path d="M2.5 12.5h11M8 3v6.5M5.5 7L8 9.5 10.5 7"/>',
      t("tableWidget.addRow"),
      () => runAction({ type: "add-row", above: false }),
      { actionId: "row-below" }
    );
    addBtn(
      '<path d="M2.5 5h6.5M2.5 8h4.5M2.5 11h6.5M10 6.5l3.5 3.5M13.5 6.5L10 10"/>',
      t("tableWidget.delRow"),
      () => runAction({ type: "delete-row" }),
      { actionId: "row-delete" }
    );
    addSep();
    // Group 2: Column operations (insert left, insert right, delete column)
    addBtn(
      '<path d="M3.5 2.5v11M13 8H6.5M9 5.5L6.5 8 9 10.5"/>',
      t("tableWidget.addColLeft"),
      () => runAction({ type: "add-col", left: true }),
      { actionId: "col-left" }
    );
    addBtn(
      '<path d="M12.5 2.5v11M3 8h6.5M7 5.5L9.5 8 7 10.5"/>',
      t("tableWidget.addCol"),
      () => runAction({ type: "add-col", left: false }),
      { actionId: "col-right" }
    );
    addBtn(
      '<path d="M5 2.5v6.5M8 2.5v4.5M11 2.5v6.5M6.5 10l3.5 3.5M10 10l-3.5 3.5"/>',
      t("tableWidget.delCol"),
      () => runAction({ type: "delete-col" }),
      { actionId: "col-delete" }
    );
    addSep();
    // Group 3: Column alignment
    addBtn(
      '<path d="M2.5 4h11M2.5 8h7M2.5 12h9.5"/>',
      t("float.colLeft"),
      () => runAction({ type: "align", align: "left" }),
      { alignAttr: "left" }
    );
    addBtn(
      '<path d="M2.5 4h11M4.5 8h7M3.5 12h9"/>',
      t("float.colCenter"),
      () => runAction({ type: "align", align: "center" }),
      { alignAttr: "center" }
    );
    addBtn(
      '<path d="M2.5 4h11M6.5 8h7M4 12h9.5"/>',
      t("float.colRight"),
      () => runAction({ type: "align", align: "right" }),
      { alignAttr: "right" }
    );
    addSep();
    // Group 4: Column sorting & Delete table
    addBtn(
      '<path d="M4.5 13V3M2.5 5L4.5 3 6.5 5M9 4.5h4.5M9 8h3.5M9 11.5h2"/>',
      t("tableWidget.sortAsc"),
      () => runAction({ type: "sort-col", dir: "asc" }),
      { actionId: "sort-asc" }
    );
    addBtn(
      '<path d="M4.5 3v10M2.5 11L4.5 13l2-2M9 4.5h4.5M9 8h3.5M9 11.5h2"/>',
      t("tableWidget.sortDesc"),
      () => runAction({ type: "sort-col", dir: "desc" }),
      { actionId: "sort-desc" }
    );
    addSep();
    addBtn(
      '<path d="M3.5 4.5h9M6 4.5V3h4v1.5M5 4.5l.5 8.5h5l.5-8.5"/>',
      t("tableWidget.delTable"),
      deleteWholeTable,
      { danger: true, actionId: "table-delete" }
    );

    const tail = document.createElement("div");
    tail.className = "cm-lp-table-tail";
    const dimBadge = document.createElement("span");
    dimBadge.className = "cm-lp-table-dim";
    tail.appendChild(dimBadge);

    const copySvg =
      '<rect x="5" y="5" width="8" height="8.5" rx="1.5"/><path d="M3.5 11H3a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1V4"/>';
    const checkSvg = '<path d="M3 8.5l3.2 3.2L13 4.8"/>';
    addBtn(
      copySvg,
      t("tableWidget.copyTable"),
      async (btn) => {
        commitTableCellSession(ctrl);
        const doc = ctrl.view.state.doc;
        const parsedLatest = parseTableAtLine(doc.toString().split("\n"), ctrl.startLineZero, 0);
        const tableMd = parsedLatest
          ? doc
              .sliceString(
                doc.line(parsedLatest.startLine + 1).from,
                doc.line(parsedLatest.endLine + 1).to
              )
              .trim()
          : ctrl.raw;
        try {
          if (this.deps?.onCopyTable) {
            await this.deps.onCopyTable(tableMd);
          } else {
            await navigator.clipboard?.writeText(tableMd);
          }
          btn.classList.add("is-copied");
          btn.querySelector("svg")!.innerHTML = checkSvg;
          window.setTimeout(() => {
            btn.classList.remove("is-copied");
            const svg = btn.querySelector("svg");
            if (svg) svg.innerHTML = copySvg;
          }, 1200);
        } catch {
          // Clipboard failure handled by caller
        }
      },
      { actionId: "copy-table", parent: tail }
    );
    addBtn(
      '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M2.5 6.5h11M8 2.5v11M4.5 9h2M9.5 11h2"/>',
      t("tableWidget.alignSettings"),
      () => {
        commitTableCellSession(ctrl);
        const targetRow = ctrl.activeCell?.row ?? 0;
        const targetCol = ctrl.activeCell?.col ?? 0;
        const docOffset = findTableCellDocOffset(
          ctrl.view.state.doc.toString(),
          ctrl.startLineZero,
          targetRow,
          targetCol
        );
        ctrl.view.dispatch({ selection: EditorSelection.cursor(docOffset) });
        this.deps?.onExecuteCommand?.("table:align-matrix");
      },
      { actionId: "align-matrix", parent: tail }
    );
    addBtn(
      '<path d="M5 4.5L1.8 8 5 11.5M11 4.5L14.2 8 11 11.5M9 3.5L7 12.5"/>',
      t("tableWidget.rawSource"),
      () => {
        commitTableCellSession(ctrl);
        ctrl.activeCell = null;
        const doc = ctrl.view.state.doc;
        const parsedLatest =
          parseTableAtLine(doc.toString().split("\n"), ctrl.startLineZero, 0) ?? ctrl.parsed;
        const from = doc.line(ctrl.startLineZero + 1).from;
        const to = doc.line(
          Math.min(doc.lines, ctrl.startLineZero + parsedLatest.endLine - parsedLatest.startLine + 1)
        ).to;
        ctrl.view.dispatch({
          effects: toggleTableRawSourceEffect.of({ from, to }),
          selection: EditorSelection.cursor(from),
        });
        ctrl.view.focus();
      },
      { actionId: "raw-source", parent: tail }
    );
    toolbar.appendChild(tail);

    wrapper.appendChild(toolbar);
    wrapper.appendChild(scrollWrap);
    rebuildTableGrid(ctrl);
    return wrapper;
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const ctrl = tableControllers.get(dom);
    if (!ctrl || !this.parsed) return false;

    ctrl.view = view;
    ctrl.raw = this.raw;
    ctrl.startLineZero = this.startLineZero;
    ctrl.parsed = this.parsed;
    dom.dataset.lpTableStart = String(this.startLineZero);

    if (ctrl.activeCell) {
      const { row, col, input, dirty, initialDocValue } = ctrl.activeCell;
      if (row >= this.parsed.rows.length || col >= this.parsed.alignments.length) {
        ctrl.activeCell = null;
      } else if (!dirty) {
        const latestInner = unescapeTableCellValue(
          splitCellAlignmentWrapper(this.parsed.rows[row]?.[col] ?? "").inner
        );
        if (latestInner !== initialDocValue) {
          input.value = latestInner;
          ctrl.activeCell.initialDocValue = latestInner;
        }
      }
    }

    const hadFocus =
      ctrl.activeCell !== null && document.activeElement === ctrl.activeCell.input;
    rebuildTableGrid(ctrl);
    if (hadFocus && ctrl.activeCell) {
      ctrl.activeCell.input.focus();
    }
    view.requestMeasure();
    return true;
  }

  destroy(dom: HTMLElement): void {
    const ctrl = tableControllers.get(dom);
    if (ctrl?.activeCell) {
      if (ctrl.activeCell.timer !== null) {
        window.clearTimeout(ctrl.activeCell.timer);
        ctrl.activeCell.timer = null;
      }
      ctrl.activeCell = null;
    }
    tableControllers.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}
