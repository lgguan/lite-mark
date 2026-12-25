import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, Extension, Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import katex from "katex";
import emojiDefs from "markdown-it-emoji/lib/data/full.mjs";
import { t } from "../i18n";
import {
  ExtractedTocHeading,
  extractTocHeadings,
  renderMarkdownToSafeHtml,
} from "../preview/markdownEngine";
import { renderMermaidCached, resolveMarkdownImageSrc } from "../preview/previewRenderer";
import {
  ParsedTable,
  TableAlign,
  findTableCellDocOffset,
  parseTableAtLine,
  runTableMutation,
  splitCellAlignmentWrapper,
  unescapeTableCellValue,
  updateTableCellText,
} from "./tableCommands";

export interface LivePreviewDeps {
  getDocPath: () => string | null;
  getTheme: () => "light" | "dark";
  onToggleTaskAtLine: (lineZeroBased: number, checked: boolean) => void;
  onOpenLink: (href: string) => void;
  onOpenImageLightbox: (src: string) => void;
  onExecuteCommand?: (cmdId: string) => void;
  onCopyTable?: (tableMarkdown: string) => Promise<boolean> | boolean | void;
}

export interface MultiLineBlockCandidate {
  from: number;
  to: number;
  kind: "frontmatter" | "mermaid" | "math" | "table" | "alert" | "code" | "details" | "toc";
  raw: string;
}

export interface InlineExtMatch {
  from: number;
  to: number;
  markLen: number;
  kind: "highlight" | "sup" | "sub" | "math" | "footnoteRef" | "emoji";
  inner: string;
}

export const refreshLivePreviewEffect = StateEffect.define<void>();
export const toggleTableRawSourceEffect = StateEffect.define<{ from: number; to: number } | null>();

const rawSourceTablePosField = StateField.define<{ from: number; to: number } | null>({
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

/** Inclusive overlap test so placing the cursor on a delimiter edge reveals source marks. */
export function rangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom <= bTo && bFrom <= aTo;
}

function strictRangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom < bTo && bFrom < aTo;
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

function addProtectedSpan(
  spans: Array<{ from: number; to: number }>,
  from: number,
  to: number
): void {
  spans.push({ from, to });
}

function isInsideSpans(
  spans: Array<{ from: number; to: number }>,
  from: number,
  to: number
): boolean {
  return spans.some((s) => from >= s.from && to <= s.to);
}

/** Locate multi-line blocks that render as block replacement widgets when cursor is outside. */
export function findMultiLineBlocks(state: EditorView["state"]): MultiLineBlockCandidate[] {
  const doc = state.doc;
  const text = doc.toString();
  const candidates: MultiLineBlockCandidate[] = [];
  const occupied: Array<{ from: number; to: number }> = [];

  const pushCandidate = (c: MultiLineBlockCandidate) => {
    if (c.to <= c.from) return;
    if (occupied.some((o) => rangesOverlap(o.from, o.to, c.from, c.to))) return;
    occupied.push({ from: c.from, to: c.to });
    candidates.push(c);
  };

  // 1. YAML Front Matter at document start
  const fmMatch = text.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/);
  if (fmMatch) {
    pushCandidate({
      from: 0,
      to: fmMatch[0].length,
      kind: "frontmatter",
      raw: fmMatch[0],
    });
  }

  // 2. Display math blocks $$...$$
  const mathRegex = /^[ \t]*\$\$[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\$\$[ \t]*(?=\r?\n|$)/gm;
  let m: RegExpExecArray | null;
  while ((m = mathRegex.exec(text)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "math",
      raw: m[1],
    });
  }

  // 3. Syntax tree blocks: FencedCode (mermaid / math), Table, GitHub Alerts
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (isInsideSpans(occupied, node.from, node.to)) return false;

      if (node.name === "FencedCode") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const info = startLine.text.replace(/^[ \t]*[`~]{3,}/, "").trim();
        const lang = info.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (lang === "mermaid" || lang === "math" || lang === "katex") {
          const innerFrom = Math.min(startLine.to + 1, endLine.from);
          const innerTo = Math.max(innerFrom, endLine.from - (endLine.text.match(/^[ \t]*[`~]{3,}/) ? 1 : 0));
          const innerLines: string[] = [];
          for (let ln = startLine.number + 1; ln < endLine.number; ln++) {
            innerLines.push(doc.line(ln).text);
          }
          // If closing fence is missing on last line, include last line
          if (!/^[ \t]*[`~]{3,}[ \t]*$/.test(endLine.text) && endLine.number > startLine.number) {
            innerLines.push(endLine.text);
          }
          void innerFrom;
          void innerTo;
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: lang === "mermaid" ? "mermaid" : "math",
            raw: innerLines.join("\n"),
          });
        } else {
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: "code",
            raw: doc.sliceString(startLine.from, endLine.to),
          });
        }
        return false;
      }

      if (node.name === "Table") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        pushCandidate({
          from: startLine.from,
          to: endLine.to,
          kind: "table",
          raw: doc.sliceString(startLine.from, endLine.to),
        });
        return false;
      }

      if (node.name === "Blockquote") {
        const startLine = doc.lineAt(node.from);
        if (/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(startLine.text.trim())) {
          const endLine = doc.lineAt(node.to);
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: "alert",
            raw: doc.sliceString(startLine.from, endLine.to),
          });
          return false;
        }
      }

      return true;
    },
  });

  // 4. <details>...</details> collapsible HTML blocks (outside code/frontmatter)
  const detailsRegex = /^[ \t]*<details(?:\s[^>]*)?>[\s\S]*?<\/details>[ \t]*(?=\r?\n|$)/gm;
  while ((m = detailsRegex.exec(text)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "details",
      raw: m[0],
    });
  }

  // 5. Dynamic [TOC] markers
  const tocRegex = /^[ \t]*\[\[?toc\]\]?[ \t]*$/gim;
  while ((m = tocRegex.exec(text)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "toc",
      raw: m[0],
    });
  }

  candidates.sort((a, b) => a.from - b.from);
  return candidates;
}

/** Find LiteMark extension inline syntax inside a single line fragment (outside code spans). */
export function findInlineExtMatches(
  lineText: string,
  lineFrom: number,
  skipRanges: Array<{ from: number; to: number }>
): InlineExtMatch[] {
  const matches: InlineExtMatch[] = [];
  const used: Array<{ from: number; to: number }> = [...skipRanges];

  const tryMatch = (
    regex: RegExp,
    markLen: number,
    kind: InlineExtMatch["kind"]
  ) => {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(lineText)) !== null) {
      const from = lineFrom + m.index;
      const to = from + m[0].length;
      if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
      used.push({ from, to });
      matches.push({ from, to, markLen, kind, inner: m[1] });
    }
  };

  tryMatch(/==([^=\n]+)==/g, 2, "highlight");
  tryMatch(/(?<!\$)\$([^$\n]+?)\$(?!\$)/g, 1, "math");
  tryMatch(/\[\^([^\s\]\n]+)\](?!:)/g, 2, "footnoteRef");
  tryMatch(/\^([^^\s\n]+)\^/g, 1, "sup");
  tryMatch(/(?<!~)~([^~\s\n]+)~(?!~)/g, 1, "sub");

  const emojiRegex = /:([a-zA-Z0-9_+-]+):/g;
  let emMatch: RegExpExecArray | null;
  while ((emMatch = emojiRegex.exec(lineText)) !== null) {
    const key = emMatch[1];
    if (!Object.prototype.hasOwnProperty.call(emojiDefs, key)) continue;
    const from = lineFrom + emMatch.index;
    const to = from + emMatch[0].length;
    if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
    used.push({ from, to });
    matches.push({ from, to, markLen: 1, kind: "emoji", inner: emojiDefs[key] });
  }

  return matches.sort((a, b) => a.from - b.from);
}

class EmojiWidget extends WidgetType {
  constructor(
    private glyph: string,
    private shortcode: string
  ) {
    super();
  }

  eq(other: EmojiWidget): boolean {
    return other.glyph === this.glyph && other.shortcode === this.shortcode;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-emoji";
    span.textContent = this.glyph;
    span.title = this.shortcode;
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(span), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.textContent = "•";
    return span;
  }
}

class HrWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-hr-line";
    return span;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    private checked: boolean,
    private lineZeroBased: number,
    private onToggle: (lineZeroBased: number, checked: boolean) => void
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.lineZeroBased === this.lineZeroBased;
  }

  toDOM(): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-lp-task-checkbox";
    input.checked = this.checked;
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      this.onToggle(this.lineZeroBased, input.checked);
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function jumpToFootnoteTarget(view: EditorView, id: string, toDefinition: boolean): void {
  const doc = view.state.doc;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = toDefinition
    ? new RegExp(`^\\[\\^${escaped}\\]:`)
    : new RegExp(`\\[\\^${escaped}\\](?!:)`);

  for (let ln = 1; ln <= doc.lines; ln++) {
    const line = doc.line(ln);
    const m = pattern.exec(line.text);
    if (m) {
      const targetPos = line.from + m.index;
      view.dispatch({
        selection: EditorSelection.cursor(targetPos),
        effects: EditorView.scrollIntoView(targetPos, { y: "center" }),
      });
      view.focus();
      return;
    }
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: FootnoteRefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement("sup");
    sup.className = "cm-lp-footnote-ref";
    sup.textContent = `[${this.id}]`;
    sup.title = `[^${this.id}]`;
    sup.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      jumpToFootnoteTarget(view, this.id, true);
    });
    return sup;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteDefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: FootnoteDefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-footnote-def-badge";
    span.textContent = `[^${this.id}] ↩`;
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      jumpToFootnoteTarget(view, this.id, false);
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  constructor(
    private latex: string,
    private displayMode: boolean
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return other.latex === this.latex && other.displayMode === this.displayMode;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? "div" : "span");
    el.className = this.displayMode ? "cm-lp-widget cm-lp-math-block" : "cm-lp-math-inline";
    const target = this.displayMode ? document.createElement("div") : el;
    if (this.displayMode) {
      target.className = "cm-lp-card cm-lp-math-card";
      el.appendChild(target);
    }
    try {
      target.innerHTML = katex.renderToString(this.latex, {
        displayMode: this.displayMode,
        throwOnError: false,
        strict: false,
      });
    } catch {
      target.textContent = this.latex;
    }
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(el), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HtmlBlockWidget extends WidgetType {
  constructor(
    private markdownRaw: string,
    private className: string,
    private expandFrontMatter = false
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return (
      other.markdownRaw === this.markdownRaw &&
      other.className === this.className &&
      other.expandFrontMatter === this.expandFrontMatter
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = `cm-lp-widget markdown-body ${this.className}`;
    wrapper.innerHTML = renderMarkdownToSafeHtml(this.markdownRaw);
    if (this.expandFrontMatter) {
      wrapper.querySelectorAll("details.lm-frontmatter").forEach((el) => {
        el.setAttribute("open", "");
      });
    }
    wrapper.querySelectorAll("details.lm-frontmatter").forEach((el) => {
      el.addEventListener("toggle", () => {
        if (wrapper.isConnected) view.requestMeasure();
      });
    });
    wrapper.addEventListener("mousedown", (e) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest("summary")) return;
      const copyBtn = targetEl?.closest(".lm-copy-btn") as HTMLButtonElement | null;
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();
        const codeEl = copyBtn.closest(".lm-code-wrapper")?.querySelector("pre code");
        if (codeEl) {
          void navigator.clipboard?.writeText(codeEl.textContent ?? "");
          const orig = copyBtn.textContent;
          copyBtn.textContent = t("preview.copied");
          window.setTimeout(() => {
            copyBtn.textContent = orig || t("preview.copy");
          }, 1200);
        }
        return;
      }
      e.preventDefault();
      let pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      const clickedTr = targetEl?.closest("tr");
      if (clickedTr && this.className === "cm-lp-table-block") {
        const allRows = Array.from(wrapper.querySelectorAll("tr"));
        const rowIndex = allRows.indexOf(clickedTr);
        if (rowIndex > 0) {
          const baseLine = view.state.doc.lineAt(pos).number;
          // Skip markdown separator line (index 1 in raw source) for tbody rows
          const targetLineNum = Math.min(view.state.doc.lines, baseLine + rowIndex + 1);
          pos = view.state.doc.line(targetLineNum).from;
        }
      } else if (this.className === "cm-lp-code-block") {
        const baseLine = view.state.doc.lineAt(pos).number;
        const targetLineNum = Math.min(view.state.doc.lines, baseLine + 1);
        pos = view.state.doc.line(targetLineNum).from;
      }
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return wrapper;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "mouseup" || event.type === "click";
  }
}

class MermaidBlockWidget extends WidgetType {
  constructor(
    private code: string,
    private theme: "light" | "dark"
  ) {
    super();
  }

  eq(other: MermaidBlockWidget): boolean {
    return other.code === this.code && other.theme === this.theme;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-lp-widget cm-lp-mermaid-block";
    const card = document.createElement("div");
    card.className = "cm-lp-card cm-lp-mermaid-card";
    card.textContent = "Mermaid...";
    wrapper.appendChild(card);

    let cancelled = false;
    void renderMermaidCached(this.code, this.theme).then((html) => {
      if (!cancelled && wrapper.isConnected) {
        card.innerHTML = html;
        view.requestMeasure();
      }
    });
    wrapper.addEventListener("mousedown", (e) => {
      e.preventDefault();
      cancelled = true;
      const pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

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
  const session = ctrl.activeCell;
  if (!session) return;
  if (session.timer !== null) {
    window.clearTimeout(session.timer);
    session.timer = null;
  }
  if (!session.dirty) return;

  const val = session.input.value;
  session.dirty = false;
  session.initialDocValue = val;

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

class TableEditWidget extends WidgetType {
  private parsed: ParsedTable | null;

  constructor(
    private raw: string,
    private startLineZero: number,
    private deps?: LivePreviewDeps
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
      btn.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgInner}</svg>`;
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
      '<path d="M2.5 3h11M8 13.5V5.5M5.2 8.2L8 5.4l2.8 2.8"/>',
      t("tableWidget.addRowAbove"),
      () => runAction({ type: "add-row", above: true }),
      { actionId: "row-above" }
    );
    addBtn(
      '<path d="M2.5 13h11M8 2.5v8M5.2 7.8L8 10.6l2.8-2.8"/>',
      t("tableWidget.addRow"),
      () => runAction({ type: "add-row", above: false }),
      { actionId: "row-below" }
    );
    addBtn(
      '<path d="M3.5 8h9"/>',
      t("tableWidget.delRow"),
      () => runAction({ type: "delete-row" }),
      { actionId: "row-delete" }
    );
    addSep();
    // Group 2: Column operations (insert left, insert right, delete column)
    addBtn(
      '<path d="M3 2.5v11M13.5 8h-8M8.2 5.2L5.4 8l2.8 2.8"/>',
      t("tableWidget.addColLeft"),
      () => runAction({ type: "add-col", left: true }),
      { actionId: "col-left" }
    );
    addBtn(
      '<path d="M13 2.5v11M2.5 8h8M7.8 5.2L10.6 8l-2.8 2.8"/>',
      t("tableWidget.addCol"),
      () => runAction({ type: "add-col", left: false }),
      { actionId: "col-right" }
    );
    addBtn(
      '<circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/>',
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
      '<path d="M4.5 13V3M2.2 5.3L4.5 3l2.3 2.3M9 4.5h4.5M9 8h3.5M9 11.5h2.2"/>',
      t("tableWidget.sortAsc"),
      () => runAction({ type: "sort-col", dir: "asc" }),
      { actionId: "sort-asc" }
    );
    addBtn(
      '<path d="M4.5 3v10M2.2 10.7L4.5 13l2.3-2.3M9 4.5h4.5M9 8h3.5M9 11.5h2.2"/>',
      t("tableWidget.sortDesc"),
      () => runAction({ type: "sort-col", dir: "desc" }),
      { actionId: "sort-desc" }
    );
    addSep();
    addBtn(
      '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"/>',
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
      '<rect x="5" y="4.5" width="8.5" height="9.5" rx="1.5"/><path d="M3.5 11.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/>';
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
      '<rect x="2.2" y="2.5" width="11.6" height="11" rx="1.5"/><path d="M2.2 6.5h11.6M8 2.5v11M4 9h2.2M9.8 11h2.2"/>',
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

  ignoreEvent(): boolean {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    private rawSrc: string,
    private alt: string,
    private resolvedSrc: string,
    private onOpenLightbox: (src: string) => void
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.rawSrc === this.rawSrc &&
      other.alt === this.alt &&
      other.resolvedSrc === this.resolvedSrc
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-lp-image-wrap";
    const img = document.createElement("img");
    img.className = "cm-lp-image";
    img.src = this.resolvedSrc;
    img.alt = this.alt;
    img.title = this.alt || this.rawSrc;
    img.addEventListener("load", () => {
      if (wrap.isConnected) {
        view.requestMeasure();
      }
    });
    img.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenLightbox(img.src);
    });
    const editBadge = document.createElement("button");
    editBadge.type = "button";
    editBadge.className = "cm-lp-image-edit";
    editBadge.textContent = "</>";
    editBadge.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(wrap);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    wrap.appendChild(img);
    wrap.appendChild(editBadge);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class EmbeddedImageDefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: EmbeddedImageDefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-lp-img-def";
    chip.textContent = t("lp.embeddedImageDef", { id: this.id });
    chip.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(chip), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return chip;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown";
  }
}

class TocBlockWidget extends WidgetType {
  private signature: string;

  constructor(private headings: ExtractedTocHeading[]) {
    super();
    this.signature = headings.map((h) => `${h.level}:${h.id}:${h.line}:${h.text}`).join("|");
  }

  eq(other: TocBlockWidget): boolean {
    return other.signature === this.signature;
  }

  toDOM(view: EditorView): HTMLElement {
    const nav = document.createElement("nav");
    nav.className = "cm-lp-widget lm-toc cm-lp-toc-block";

    const title = document.createElement("div");
    title.className = "lm-toc-title";
    title.textContent = t("toc.blockTitle");
    nav.appendChild(title);

    if (this.headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "lm-toc-empty";
      empty.textContent = t("toc.blockEmpty");
      nav.appendChild(empty);
    } else {
      const ul = document.createElement("ul");
      const minLevel = Math.min(...this.headings.map((h) => h.level));
      for (const h of this.headings) {
        const li = document.createElement("li");
        li.style.marginLeft = `${(h.level - minLevel) * 16}px`;
        const a = document.createElement("a");
        a.href = `#${h.id}`;
        a.textContent = h.text;
        a.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const lineNum = Math.max(1, Math.min(h.line, view.state.doc.lines));
          const lineObj = view.state.doc.line(lineNum);
          view.dispatch({
            selection: EditorSelection.cursor(lineObj.from),
            effects: EditorView.scrollIntoView(lineObj.from, { y: "start", yMargin: 40 }),
          });
          view.focus();
        });
        li.appendChild(a);
        ul.appendChild(li);
      }
      nav.appendChild(ul);
    }

    nav.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement | null)?.closest("a")) return;
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(nav), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return nav;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

interface BlockCacheState {
  blocks: MultiLineBlockCandidate[];
  refImages: Map<string, string>;
  mask: string;
  decorations: DecorationSet;
}

function extractRefImageDefinitions(doc: EditorView["state"]["doc"]): Map<string, string> {
  const map = new Map<string, string>();
  let fence: { ch: string; len: number } | null = null;
  for (let ln = 1; ln <= doc.lines; ln++) {
    const text = doc.line(ln).text;
    const trimmed = text.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) fence = { ch, len };
      else if (fence.ch === ch && len >= fence.len) fence = null;
      continue;
    }
    if (fence) continue;
    const defMatch = text.match(/^\[([^\]]+)\]:\s*(?:<([^>\s]+)>|(\S+))/);
    if (defMatch) {
      const id = defMatch[1].trim().toLowerCase();
      const url = defMatch[2] ?? defMatch[3] ?? "";
      if (id && url) map.set(id, url);
    }
  }
  return map;
}

function computeBlockMask(
  state: EditorView["state"],
  blocks: MultiLineBlockCandidate[],
  rawTableRange: { from: number; to: number } | null
): string {
  return blocks
    .map((blk) => {
      if (blk.kind === "table") {
        const showRaw =
          rawTableRange !== null &&
          rangesOverlap(rawTableRange.from, rawTableRange.to, blk.from, blk.to) &&
          selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
        return `T:${blk.from}:${blk.to}:${showRaw ? 1 : 0}`;
      }
      const hidden = selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
      return `${blk.kind[0]}:${blk.from}:${blk.to}:${hidden ? 1 : 0}`;
    })
    .join(",");
}

function buildBlockDecorationsFromBlocks(
  state: EditorView["state"],
  blocks: MultiLineBlockCandidate[],
  deps: LivePreviewDeps,
  rawTableRange: { from: number; to: number } | null
): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const theme = deps.getTheme();
  let cachedHeadings: ExtractedTocHeading[] | null = null;

  for (const blk of blocks) {
    if (blk.kind === "table") {
      const showRaw =
        rawTableRange !== null &&
        rangesOverlap(rawTableRange.from, rawTableRange.to, blk.from, blk.to) &&
        selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
      if (showRaw) continue;
      const startLineZero = state.doc.lineAt(blk.from).number - 1;
      decos.push(
        Decoration.replace({
          widget: new TableEditWidget(blk.raw, startLineZero, deps),
          block: true,
        }).range(blk.from, blk.to)
      );
      continue;
    }

    if (selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to)) {
      continue;
    }

    let widget: WidgetType;
    if (blk.kind === "mermaid") {
      widget = new MermaidBlockWidget(blk.raw, theme);
    } else if (blk.kind === "math") {
      widget = new MathWidget(blk.raw, true);
    } else if (blk.kind === "frontmatter") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-frontmatter-block", false);
    } else if (blk.kind === "code") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-code-block");
    } else if (blk.kind === "details") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-details-block");
    } else if (blk.kind === "toc") {
      cachedHeadings ??= extractTocHeadings(state.doc.toString());
      widget = new TocBlockWidget(cachedHeadings);
    } else {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-alert-block");
    }

    decos.push(Decoration.replace({ widget, block: true }).range(blk.from, blk.to));
  }

  return Decoration.set(decos, true);
}

function buildBlockCache(state: EditorView["state"], deps: LivePreviewDeps): BlockCacheState {
  const blocks = findMultiLineBlocks(state);
  const refImages = extractRefImageDefinitions(state.doc);
  const rawTableRange = state.field(rawSourceTablePosField, false) ?? null;
  return {
    blocks,
    refImages,
    mask: computeBlockMask(state, blocks, rawTableRange),
    decorations: buildBlockDecorationsFromBlocks(state, blocks, deps, rawTableRange),
  };
}

function buildViewportInlineDecorations(
  view: EditorView,
  blockState: BlockCacheState,
  deps: LivePreviewDeps
): DecorationSet {
  const blockDecos = blockState.decorations;
  const refImages = blockState.refImages;
  const state = view.state;
  const doc = state.doc;
  const sel = state.selection;
  const docPath = deps.getDocPath();
  const decos: Range<Decoration>[] = [];
  const replacedRanges: Array<{ from: number; to: number }> = [];
  const codeSpans: Array<{ from: number; to: number }> = [];

  // Record block replacement ranges so inline logic skips already-replaced blocks
  blockDecos.between(0, doc.length, (from, to) => {
    replacedRanges.push({ from, to });
  });

  const addReplace = (from: number, to: number, deco: Decoration) => {
    if (from >= to) return;
    if (replacedRanges.some((r) => strictRangesOverlap(r.from, r.to, from, to))) return;
    replacedRanges.push({ from, to });
    decos.push(deco.range(from, to));
  };

  const maxVisibleEnd = view.visibleRanges.reduce((max, r) => Math.max(max, r.to), 0);
  const tree = ensureSyntaxTree(state, maxVisibleEnd, 50) ?? syntaxTree(state);

  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    // 1. Collect FencedCode line styling + Lezer syntax tree decorations
    tree.iterate({
      from: vFrom,
      to: vTo,
      enter(node) {
        if (replacedRanges.some((r) => r.from <= node.from && r.to >= node.to)) {
          return false;
        }

        if (node.name === "FencedCode") {
          const startLine = doc.lineAt(node.from);
          const endLine = doc.lineAt(node.to);
          addProtectedSpan(codeSpans, node.from, node.to);
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            const lineObj = doc.line(ln);
            const cls =
              ln === startLine.number
                ? "cm-lp-codeblock-line cm-lp-codeblock-start"
                : ln === endLine.number
                  ? "cm-lp-codeblock-line cm-lp-codeblock-end"
                  : "cm-lp-codeblock-line";
            decos.push(Decoration.line({ class: cls }).range(lineObj.from));
          }
          return false;
        }

        if (node.name === "InlineCode") {
          addProtectedSpan(codeSpans, node.from, node.to);
          decos.push(Decoration.mark({ class: "cm-lp-inline-code" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            const raw = doc.sliceString(node.from, node.to);
            const openLen = raw.match(/^`+/)?.[0].length ?? 0;
            const closeLen = raw.match(/`+$/)?.[0].length ?? 0;
            if (openLen > 0 && closeLen > 0 && node.from + openLen < node.to - closeLen) {
              addReplace(node.from, node.from + openLen, Decoration.replace({}));
              addReplace(node.to - closeLen, node.to, Decoration.replace({}));
            }
          }
          return false;
        }

        if (node.name.startsWith("ATXHeading")) {
          const level = parseInt(node.name.slice("ATXHeading".length), 10);
          if (level >= 1 && level <= 6) {
            const line = doc.lineAt(node.from);
            decos.push(Decoration.line({ class: `cm-lp-h cm-lp-h${level}` }).range(line.from));
          }
        } else if (node.name === "HeaderMark") {
          const line = doc.lineAt(node.from);
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
            const hideTo = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            addReplace(node.from, hideTo, Decoration.replace({}));
          }
        } else if (node.name === "StrongEmphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-strong" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            addReplace(node.from, node.from + 2, Decoration.replace({}));
            addReplace(node.to - 2, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Emphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-em" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            addReplace(node.from, node.from + 1, Decoration.replace({}));
            addReplace(node.to - 1, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Strikethrough") {
          decos.push(Decoration.mark({ class: "cm-lp-strike" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            addReplace(node.from, node.from + 2, Decoration.replace({}));
            addReplace(node.to - 2, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Blockquote") {
          const startLine = doc.lineAt(node.from);
          const endLine = doc.lineAt(node.to);
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            decos.push(Decoration.line({ class: "cm-lp-quote-line" }).range(doc.line(ln).from));
          }
        } else if (node.name === "QuoteMark") {
          const line = doc.lineAt(node.from);
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
            const hideTo = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            addReplace(node.from, hideTo, Decoration.replace({}));
          }
        } else if (node.name === "ListMark") {
          const line = doc.lineAt(node.from);
          const markText = doc.sliceString(node.from, node.to);
          const isBullet = markText === "-" || markText === "*" || markText === "+";
          const afterMark = doc.sliceString(node.to, Math.min(doc.length, node.to + 6));
          const isTaskLine = /^ \[[ xX]\](?: |$)/.test(afterMark);
          if (isBullet && isTaskLine) {
            if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
              addReplace(node.from, node.to + 1, Decoration.replace({}));
            }
          } else if (isBullet && !selectionOverlapsLines(sel, doc, line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          }
        } else if (node.name === "TaskMarker") {
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            const markerText = doc.sliceString(node.from, node.to);
            const checked = /\[[xX]\]/.test(markerText);
            const lineZero = doc.lineAt(node.from).number - 1;
            addReplace(
              node.from,
              node.to,
              Decoration.replace({
                widget: new TaskCheckboxWidget(checked, lineZero, deps.onToggleTaskAtLine),
              })
            );
          }
        } else if (node.name === "HorizontalRule") {
          const line = doc.lineAt(node.from);
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
          }
        } else if (node.name === "Link") {
          const raw = doc.sliceString(node.from, node.to);
          const m = !raw.includes("\n")
            ? raw.match(/^\[([^\]]+)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)$/)
            : null;
          if (m) {
            decos.push(Decoration.mark({ class: "cm-lp-link" }).range(node.from, node.to));
            addProtectedSpan(codeSpans, node.from + 1 + m[1].length, node.to);
            if (!selectionOverlapsRange(sel, node.from, node.to)) {
              const labelLen = m[1].length;
              addReplace(node.from, node.from + 1, Decoration.replace({}));
              addReplace(node.from + 1 + labelLen, node.to, Decoration.replace({}));
            }
          }
          return false;
        } else if (node.name === "URL") {
          addProtectedSpan(codeSpans, node.from, node.to);
          return false;
        } else if (node.name === "Image") {
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            const raw = doc.sliceString(node.from, node.to);
            const inlineMatch = !raw.includes("\n")
              ? raw.match(/^!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)$/)
              : null;
            if (inlineMatch) {
              const rawSrc = inlineMatch[2] ?? inlineMatch[3] ?? "";
              const resolved = resolveMarkdownImageSrc(rawSrc, docPath);
              addReplace(
                node.from,
                node.to,
                Decoration.replace({
                  widget: new ImageWidget(rawSrc, inlineMatch[1], resolved, deps.onOpenImageLightbox),
                })
              );
            } else {
              const refMatch = !raw.includes("\n")
                ? raw.match(/^!\[([^\]]*)\]\[([^\]]*)\]$/)
                : null;
              if (refMatch) {
                const refKey = (refMatch[2] || refMatch[1]).trim().toLowerCase();
                const refUrl = refImages.get(refKey);
                if (refUrl) {
                  const resolved = resolveMarkdownImageSrc(refUrl, docPath);
                  addReplace(
                    node.from,
                    node.to,
                    Decoration.replace({
                      widget: new ImageWidget(refUrl, refMatch[1], resolved, deps.onOpenImageLightbox),
                    })
                  );
                }
              }
            }
          }
          return false;
        }
        return true;
      },
    });

    // 2. Scan visible lines for LiteMark extensions (==mark==, ^sup^, ~sub~, $math$, [^fn])
    const startLn = doc.lineAt(vFrom).number;
    const endLn = doc.lineAt(vTo).number;
    for (let ln = startLn; ln <= endLn; ln++) {
      const line = doc.line(ln);
      if (isInsideSpans(replacedRanges, line.from, line.to)) continue;

      const fnDefMatch = line.text.match(/^(\[\^([^\s\]]+)\]):/);
      if (fnDefMatch) {
        decos.push(Decoration.line({ class: "cm-lp-footnote-def" }).range(line.from));
        if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
          addReplace(
            line.from,
            line.from + fnDefMatch[1].length,
            Decoration.replace({ widget: new FootnoteDefWidget(fnDefMatch[2]) })
          );
        }
      }

      const imgDefMatch = line.text.match(/^\[([^\]]+)\]:\s*data:image\//i);
      if (imgDefMatch && !selectionOverlapsLines(sel, doc, line.from, line.to)) {
        addReplace(
          line.from,
          line.to,
          Decoration.replace({ widget: new EmbeddedImageDefWidget(imgDefMatch[1]) })
        );
        continue;
      }

      const lineCodeSpans = codeSpans.filter((s) => rangesOverlap(s.from, s.to, line.from, line.to));
      const extMatches = findInlineExtMatches(line.text, line.from, lineCodeSpans);

      for (const em of extMatches) {
        if (em.kind === "math") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new MathWidget(em.inner, false) })
            );
          }
          continue;
        }

        if (em.kind === "footnoteRef") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new FootnoteRefWidget(em.inner) })
            );
          }
          continue;
        }

        if (em.kind === "emoji") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({
                widget: new EmojiWidget(em.inner, doc.sliceString(em.from, em.to)),
              })
            );
          }
          continue;
        }

        const cls =
          em.kind === "highlight"
            ? "cm-lp-highlight"
            : em.kind === "sup"
              ? "cm-lp-sup"
              : "cm-lp-sub";
        decos.push(Decoration.mark({ class: cls }).range(em.from, em.to));
        if (!selectionOverlapsRange(sel, em.from, em.to)) {
          addReplace(em.from, em.from + em.markLen, Decoration.replace({}));
          addReplace(em.to - em.markLen, em.to, Decoration.replace({}));
        }
      }
    }
  }

  return Decoration.set(decos, true);
}

/**
 * Create the CodeMirror 6 Live Preview extension bundle for LiteMark's WYSIWYG mode.
 */
export function createLivePreviewExtension(deps: LivePreviewDeps): Extension {
  const blockField = StateField.define<BlockCacheState>({
    create(state) {
      return buildBlockCache(state, deps);
    },
    update(prev, tr) {
      if (tr.isUserEvent("input.type.compose")) {
        return {
          blocks: prev.blocks.map((b) => ({
            ...b,
            from: tr.changes.mapPos(b.from, 1),
            to: tr.changes.mapPos(b.to, -1),
          })),
          refImages: prev.refImages,
          mask: prev.mask,
          decorations: prev.decorations.map(tr.changes),
        };
      }
      const hasRefresh = tr.effects.some((e) => e.is(refreshLivePreviewEffect));
      const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
      if (tr.docChanged || hasRefresh || treeChanged) {
        return buildBlockCache(tr.state, deps);
      }
      const hasRawToggle = tr.effects.some((e) => e.is(toggleTableRawSourceEffect));
      if (tr.selection || hasRawToggle) {
        const rawTableRange = tr.state.field(rawSourceTablePosField, false) ?? null;
        const nextMask = computeBlockMask(tr.state, prev.blocks, rawTableRange);
        if (nextMask === prev.mask) {
          return prev;
        }
        return {
          blocks: prev.blocks,
          refImages: prev.refImages,
          mask: nextMask,
          decorations: buildBlockDecorationsFromBlocks(tr.state, prev.blocks, deps, rawTableRange),
        };
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });

  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private wasComposing = false;
      constructor(view: EditorView) {
        this.decorations = buildViewportInlineDecorations(
          view,
          view.state.field(blockField),
          deps
        );
      }
      update(update: ViewUpdate) {
        if (update.view.composing) {
          this.wasComposing = true;
          if (update.docChanged) {
            this.decorations = this.decorations.map(update.changes);
          }
          return;
        }
        if (
          this.wasComposing ||
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.geometryChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(refreshLivePreviewEffect))
          )
        ) {
          this.wasComposing = false;
          this.decorations = buildViewportInlineDecorations(
            update.view,
            update.view.state.field(blockField),
            deps
          );
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(event, view) {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(".cm-lp-link")) return false;
          if (!event.ctrlKey && !event.metaKey) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const linkRegex = /\[[^\]]+\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g;
          let m: RegExpExecArray | null;
          while ((m = linkRegex.exec(line.text)) !== null) {
            const from = line.from + m.index;
            const to = from + m[0].length;
            if (pos >= from && pos <= to) {
              event.preventDefault();
              deps.onOpenLink(m[1] ?? m[2] ?? "");
              return true;
            }
          }
          return false;
        },
      },
    }
  );

  return [rawSourceTablePosField, blockField, inlinePlugin];
}
