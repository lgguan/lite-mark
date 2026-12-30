import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { t } from "../i18n";

export type TableAlign = "left" | "center" | "right";

export interface ParsedTable {
  startLine: number; // 0-based
  endLine: number;   // 0-based inclusive
  rows: string[][];  // rows[0] = header, rows[1..] = data (delimiter row excluded)
  alignments: TableAlign[];
  currentRowIndex: number; // index inside `rows` (or -1 if cursor is on delimiter row)
  currentColIndex: number;
}

/**
 * Compute visual column width counting CJK / full-width runes as width 2.
 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x20000
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function padRightVisual(text: string, targetWidth: number): string {
  const diff = Math.max(0, targetWidth - displayWidth(text));
  return `${text}${" ".repeat(diff)}`;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  let inner = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  if (inner.endsWith("|")) {
    let slashes = 0;
    for (let k = inner.length - 2; k >= 0 && inner[k] === "\\"; k--) slashes++;
    if (slashes % 2 === 0) {
      inner = inner.slice(0, -1);
    }
  }
  // Split on unescaped pipes (track consecutive backslashes accurately)
  const cells: string[] = [];
  let current = "";
  let slashRun = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\") {
      current += ch;
      slashRun++;
    } else if (ch === "|" && slashRun % 2 === 0) {
      cells.push(current.trim());
      current = "";
      slashRun = 0;
    } else {
      current += ch;
      slashRun = 0;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isPipeTableLine(line: string): boolean {
  const t = line.trim();
  return t.includes("|") && !t.startsWith("```");
}

function parseDelimiterRow(line: string): TableAlign[] | null {
  if (!isPipeTableLine(line)) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) {
      return null;
    }
    if (cell.startsWith(":") && cell.endsWith(":")) {
      aligns.push("center");
    } else if (cell.endsWith(":")) {
      aligns.push("right");
    } else {
      aligns.push("left");
    }
  }
  return aligns;
}

function isUnescapedPipe(lineText: string, idx: number): boolean {
  if (lineText[idx] !== "|") return false;
  let bs = 0;
  for (let k = idx - 1; k >= 0 && lineText[k] === "\\"; k--) bs++;
  return bs % 2 === 0;
}

function findColumnIndexAtChar(lineText: string, colChar: number): number {
  let pipesBefore = 0;
  const limit = Math.min(colChar, lineText.length);
  const trimmedStart = lineText.length - lineText.trimStart().length;
  const startsWithPipe = lineText.trimStart().startsWith("|");

  for (let i = trimmedStart; i < limit; i++) {
    if (isUnescapedPipe(lineText, i)) {
      pipesBefore++;
    }
  }
  if (startsWithPipe) {
    return Math.max(0, pipesBefore - 1);
  }
  return pipesBefore;
}

export function parseTableAtLine(
  lines: string[],
  cursorLineZeroBased: number,
  colChar = 0
): ParsedTable | null {
  if (cursorLineZeroBased < 0 || cursorLineZeroBased >= lines.length) return null;
  if (!isPipeTableLine(lines[cursorLineZeroBased])) return null;

  let delimLine = -1;
  if (
    cursorLineZeroBased + 1 < lines.length &&
    parseDelimiterRow(lines[cursorLineZeroBased + 1]) !== null
  ) {
    delimLine = cursorLineZeroBased + 1;
  } else if (
    cursorLineZeroBased > 0 &&
    parseDelimiterRow(lines[cursorLineZeroBased]) !== null &&
    isPipeTableLine(lines[cursorLineZeroBased - 1])
  ) {
    delimLine = cursorLineZeroBased;
  } else {
    for (let i = cursorLineZeroBased - 1; i >= 1; i--) {
      if (!isPipeTableLine(lines[i])) break;
      if (parseDelimiterRow(lines[i]) !== null && isPipeTableLine(lines[i - 1])) {
        delimLine = i;
        break;
      }
    }
  }

  if (delimLine < 1) return null;
  const aligns = parseDelimiterRow(lines[delimLine]);
  if (!aligns) return null;

  const start = delimLine - 1;
  let end = delimLine;
  while (
    end + 1 < lines.length &&
    isPipeTableLine(lines[end + 1]) &&
    parseDelimiterRow(lines[end + 1]) === null
  ) {
    end++;
  }

  const colCount = Math.max(aligns.length, splitTableRow(lines[start]).length);
  const normalizedAligns: TableAlign[] = Array.from(
    { length: colCount },
    (_, idx) => aligns[idx] ?? "left"
  );

  const rows: string[][] = [];
  for (let i = start; i <= end; i++) {
    if (i === start + 1) continue; // skip delimiter row
    const rawCells = splitTableRow(lines[i]);
    const padded = Array.from({ length: colCount }, (_, idx) => rawCells[idx] ?? "");
    rows.push(padded);
  }

  const currentRowIndex =
    cursorLineZeroBased === start
      ? 0
      : cursorLineZeroBased === start + 1
      ? -1
      : cursorLineZeroBased - start - 1;
  const currentColIndex = Math.min(colCount - 1, findColumnIndexAtChar(lines[cursorLineZeroBased], colChar));

  return {
    startLine: start,
    endLine: end,
    rows,
    alignments: normalizedAligns,
    currentRowIndex,
    currentColIndex,
  };
}

export function formatTableLines(rows: string[][], alignments: TableAlign[]): string[] {
  const colCount = Math.max(
    alignments.length,
    ...rows.map((r) => r.length)
  );
  const colWidths = Array.from({ length: colCount }, () => 3);

  for (const row of rows) {
    for (let c = 0; c < colCount; c++) {
      const w = displayWidth(row[c] ?? "");
      if (w > colWidths[c]) colWidths[c] = w;
    }
  }

  const formatRow = (cells: string[]) =>
    `| ${Array.from({ length: colCount }, (_, c) => padRightVisual(cells[c] ?? "", colWidths[c])).join(" | ")} |`;

  const delimCells = Array.from({ length: colCount }, (_, c) => {
    const align = alignments[c] ?? "left";
    const w = colWidths[c];
    if (align === "center") {
      return `:${"-".repeat(Math.max(1, w - 2))}:`;
    }
    if (align === "right") {
      return `${"-".repeat(Math.max(2, w - 1))}:`;
    }
    return "-".repeat(w);
  });

  const result: string[] = [];
  result.push(formatRow(rows[0] ?? []));
  result.push(`| ${delimCells.join(" | ")} |`);
  for (let r = 1; r < rows.length; r++) {
    result.push(formatRow(rows[r]));
  }
  return result;
}

export function buildEmptyTable(rows = 3, cols = 3): string {
  const headers = Array.from({ length: cols }, (_, i) => t("table.colPrefix", { idx: i + 1 }));
  const body = Array.from({ length: Math.max(1, rows - 1) }, () =>
    Array.from({ length: cols }, () => "")
  );
  const aligns: TableAlign[] = Array.from({ length: cols }, () => "left");
  return `${formatTableLines([headers, ...body], aligns).join("\n")}\n`;
}

export type TableMutation =
  | { type: "format" }
  | { type: "add-row"; above: boolean }
  | { type: "delete-row" }
  | { type: "add-col"; left: boolean }
  | { type: "delete-col" }
  | { type: "delete-table" }
  | { type: "sort-col"; dir: "asc" | "desc" }
  | { type: "align"; align: TableAlign }
  | { type: "set-alignments"; alignments: TableAlign[] }
  | { type: "align-row"; align: TableAlign | "clear" }
  | { type: "align-cell"; align: TableAlign | "clear" };

export function escapeTableCellValue(raw: string): string {
  return raw
    .replace(/\r?\n/g, "<br>")
    .replace(/(\\*)(\|)/g, (_m, bs: string, pipe: string) =>
      bs.length % 2 === 1 ? `${bs}${pipe}` : `${bs}\\${pipe}`
    )
    .trim();
}

export function unescapeTableCellValue(cell: string): string {
  return cell.replace(/<br\s*\/?>/gi, "\n").replace(/\\\|/g, "|");
}

export function splitCellAlignmentWrapper(cell: string): {
  align: TableAlign | null;
  inner: string;
} {
  const m = cell.match(/^<div\s+align="(left|center|right)">([\s\S]*)<\/div>$/i);
  if (!m) {
    return { align: null, inner: cell };
  }
  return { align: m[1].toLowerCase() as TableAlign, inner: m[2] };
}

function setCellInlineAlignment(cell: string, align: TableAlign | "clear"): string {
  const stripped = splitCellAlignmentWrapper(cell).inner.trim();
  if (align === "clear" || stripped === "") {
    return stripped;
  }
  return `<div align="${align}">${stripped}</div>`;
}

export function findTableCellDocOffset(
  docText: string,
  startLineZeroBased: number,
  rowIndex: number,
  colIndex: number
): number {
  const lines = docText.split("\n");
  const targetLineZero =
    rowIndex <= 0 ? startLineZeroBased : startLineZeroBased + 1 + rowIndex;
  const clampedLine = Math.max(0, Math.min(targetLineZero, lines.length - 1));

  let lineStartOffset = 0;
  for (let i = 0; i < clampedLine; i++) {
    lineStartOffset += lines[i].length + 1;
  }

  const lineText = lines[clampedLine] ?? "";
  let pipeCount = 0;
  const targetPipe = Math.max(0, colIndex) + 1;
  for (let i = 0; i < lineText.length; i++) {
    if (isUnescapedPipe(lineText, i)) {
      pipeCount++;
      if (pipeCount === targetPipe) {
        const afterPipe = i + 1 < lineText.length && lineText[i + 1] === " " ? i + 2 : i + 1;
        return lineStartOffset + Math.min(afterPipe, lineText.length);
      }
    }
  }
  return lineStartOffset + Math.min(2, lineText.length);
}

export function updateTableCellText(
  docText: string,
  startLineZeroBased: number,
  rowIndex: number,
  colIndex: number,
  rawCellInput: string
): {
  nextText: string;
  tableText: string;
  startLine: number;
  endLine: number;
} | null {
  const lines = docText.split("\n");
  const table = parseTableAtLine(lines, startLineZeroBased, 0);
  if (!table) return null;
  if (rowIndex < 0 || rowIndex >= table.rows.length) return null;
  if (colIndex < 0 || colIndex >= table.alignments.length) return null;

  const rows = table.rows.map((r) => [...r]);
  const prevAlign = splitCellAlignmentWrapper(rows[rowIndex][colIndex]).align;
  const escaped = escapeTableCellValue(rawCellInput);
  rows[rowIndex][colIndex] =
    prevAlign && escaped !== "" ? `<div align="${prevAlign}">${escaped}</div>` : escaped;

  const formatted = formatTableLines(rows, table.alignments);
  const tableText = formatted.join("\n");
  const newLines = [
    ...lines.slice(0, table.startLine),
    ...formatted,
    ...lines.slice(table.endLine + 1),
  ];

  return {
    nextText: newLines.join("\n"),
    tableText,
    startLine: table.startLine,
    endLine: table.endLine,
  };
}

export function applyTableMutationToText(
  docText: string,
  cursorLineZeroBased: number,
  colChar: number,
  mutation: TableMutation
): {
  nextText: string;
  tableText: string;
  startLine: number;
  endLine: number;
  targetLineZeroBased: number;
  targetRowIndex: number;
  targetColIndex: number;
} | null {
  const lines = docText.split("\n");
  const table = parseTableAtLine(lines, cursorLineZeroBased, colChar);
  if (!table) return null;

  let { rows, alignments, currentRowIndex, currentColIndex } = table;
  rows = rows.map((r) => [...r]);
  alignments = [...alignments];

  const colCount = alignments.length;
  let targetRow = Math.max(0, currentRowIndex);
  let targetCol = Math.max(0, currentColIndex);

  switch (mutation.type) {
    case "format":
      break;
    case "add-row": {
      const emptyRow = Array.from({ length: colCount }, () => "");
      if (currentRowIndex <= 0) {
        // Insert right below header when on header/delimiter
        rows.splice(1, 0, emptyRow);
        targetRow = 1;
      } else {
        const insertAt = mutation.above ? currentRowIndex : currentRowIndex + 1;
        rows.splice(insertAt, 0, emptyRow);
        targetRow = insertAt;
      }
      break;
    }
    case "delete-row": {
      if (rows.length <= 1 || currentRowIndex <= 0) {
        // Keep header row intact
        return null;
      }
      rows.splice(currentRowIndex, 1);
      targetRow = Math.min(currentRowIndex, rows.length - 1);
      break;
    }
    case "add-col": {
      const insertCol = mutation.left ? currentColIndex : currentColIndex + 1;
      alignments.splice(insertCol, 0, "left");
      rows.forEach((r, idx) => {
        r.splice(insertCol, 0, idx === 0 ? t("table.colPrefix", { idx: insertCol + 1 }) : "");
      });
      targetCol = insertCol;
      break;
    }
    case "delete-col": {
      if (colCount <= 1) return null;
      alignments.splice(currentColIndex, 1);
      rows.forEach((r) => {
        r.splice(currentColIndex, 1);
      });
      targetCol = Math.min(currentColIndex, alignments.length - 1);
      break;
    }
    case "delete-table": {
      const nextLines = [
        ...lines.slice(0, table.startLine),
        ...lines.slice(table.endLine + 1),
      ];
      return {
        nextText: nextLines.join("\n"),
        tableText: "",
        startLine: table.startLine,
        endLine: table.endLine,
        targetLineZeroBased: Math.min(table.startLine, Math.max(0, nextLines.length - 1)),
        targetRowIndex: 0,
        targetColIndex: 0,
      };
    }
    case "sort-col": {
      if (rows.length <= 2) return null;
      const header = rows[0];
      const dataRows = rows.slice(1);
      const colIdx = currentColIndex;
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      const stripCellForSort = (raw: string) =>
        splitCellAlignmentWrapper(raw).inner.replace(/<[^>]+>/g, "").trim();
      dataRows.sort((a, b) => {
        const av = stripCellForSort(a[colIdx] ?? "");
        const bv = stripCellForSort(b[colIdx] ?? "");
        const cmp = collator.compare(av, bv);
        return mutation.dir === "asc" ? cmp : -cmp;
      });
      rows = [header, ...dataRows];
      break;
    }
    case "align": {
      alignments[currentColIndex] = mutation.align;
      break;
    }
    case "set-alignments": {
      alignments = alignments.map((prev, idx) => mutation.alignments[idx] ?? prev);
      break;
    }
    case "align-row": {
      if (currentRowIndex >= 0 && currentRowIndex < rows.length) {
        rows[currentRowIndex] = rows[currentRowIndex].map((cell) =>
          setCellInlineAlignment(cell, mutation.align)
        );
      }
      break;
    }
    case "align-cell": {
      if (
        currentRowIndex >= 0 &&
        currentRowIndex < rows.length &&
        currentColIndex >= 0 &&
        currentColIndex < colCount
      ) {
        rows[currentRowIndex][currentColIndex] = setCellInlineAlignment(
          rows[currentRowIndex][currentColIndex],
          mutation.align
        );
      }
      break;
    }
  }

  const formatted = formatTableLines(rows, alignments);
  const tableText = formatted.join("\n");
  const newLines = [
    ...lines.slice(0, table.startLine),
    ...formatted,
    ...lines.slice(table.endLine + 1),
  ];

  const targetLineZeroBased =
    targetRow === 0 ? table.startLine : table.startLine + 1 + targetRow;

  return {
    nextText: newLines.join("\n"),
    tableText,
    startLine: table.startLine,
    endLine: table.endLine,
    targetLineZeroBased: Math.min(targetLineZeroBased, newLines.length - 1),
    targetRowIndex: targetRow,
    targetColIndex: Math.min(targetCol, alignments.length - 1),
  };
}

export function insertTableCommand(view: EditorView, rows = 3, cols = 3): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const tableText = buildEmptyTable(rows, cols);
  const prefix = from > 0 && state.doc.sliceString(from - 1, from) !== "\n" ? "\n\n" : "";
  const full = `${prefix}${tableText}`;
  view.dispatch({
    changes: { from, to, insert: full },
    selection: EditorSelection.cursor(from + prefix.length + 2),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function runTableMutation(
  view: EditorView,
  mutation: TableMutation
): { startLine: number; targetRowIndex: number; targetColIndex: number } | null {
  const { state } = view;
  if (state.readOnly) return null;
  const pos = state.selection.main.from;
  const line = state.doc.lineAt(pos);
  const res = applyTableMutationToText(
    state.doc.toString(),
    line.number - 1,
    pos - line.from,
    mutation
  );
  if (!res) {
    return null;
  }
  const startFrom = state.doc.line(res.startLine + 1).from;
  const endTo = state.doc.line(res.endLine + 1).to;
  if (mutation.type === "delete-table") {
    const deleteTo = endTo < state.doc.length ? endTo + 1 : endTo;
    const deleteFrom =
      endTo < state.doc.length ? startFrom : startFrom > 0 ? startFrom - 1 : startFrom;
    view.dispatch({
      changes: { from: deleteFrom, to: deleteTo, insert: "" },
      selection: EditorSelection.cursor(Math.min(deleteFrom, state.doc.length - (deleteTo - deleteFrom))),
      userEvent: "delete",
    });
    view.focus();
    return {
      startLine: res.startLine,
      targetRowIndex: 0,
      targetColIndex: 0,
    };
  }
  view.dispatch({
    changes: { from: startFrom, to: endTo, insert: res.tableText },
    userEvent: "input",
  });
  const targetOffset = findTableCellDocOffset(
    view.state.doc.toString(),
    res.startLine,
    res.targetRowIndex,
    res.targetColIndex
  );
  view.dispatch({
    selection: EditorSelection.cursor(targetOffset),
  });
  view.focus();
  return {
    startLine: res.startLine,
    targetRowIndex: res.targetRowIndex,
    targetColIndex: res.targetColIndex,
  };
}
