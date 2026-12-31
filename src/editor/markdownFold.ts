import { foldService } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

interface FenceState {
  char: "`" | "~";
  len: number;
}

function matchFenceOpen(lineText: string): FenceState | null {
  const m = lineText.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  const ch = m[1][0] as "`" | "~";
  // CommonMark: backtick fence info string cannot contain backticks
  if (ch === "`" && lineText.slice(m[0].length).includes("`")) return null;
  return { char: ch, len: m[1].length };
}

function isFenceClose(lineText: string, fence: FenceState): boolean {
  const m = lineText.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

function matchAtxHeadingLevel(lineText: string): number {
  const m = lineText.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/);
  return m ? m[1].length : 0;
}

/** Check whether the 1-based line number is inside an open fenced code block before it. */
function isLineInsideFence(state: EditorState, targetLineNo: number): boolean {
  let activeFence: FenceState | null = null;
  for (let ln = 1; ln < targetLineNo; ln++) {
    const text = state.doc.line(ln).text;
    if (activeFence) {
      if (isFenceClose(text, activeFence)) {
        activeFence = null;
      }
    } else {
      const opened = matchFenceOpen(text);
      if (opened) activeFence = opened;
    }
  }
  return activeFence !== null;
}

/**
 * Pure CodeMirror fold range calculator for Markdown ATX headings (#..######)
 * and fenced code blocks (``` / ~~~).
 */
export function computeMarkdownFoldRange(
  state: EditorState,
  lineStart: number,
  lineEnd: number
): { from: number; to: number } | null {
  const doc = state.doc;
  const startLine = doc.lineAt(lineStart);
  const startText = startLine.text;

  // 1. Fenced code block folding (fast fallback even outside Lezer viewport)
  const fence = matchFenceOpen(startText);
  if (fence && !isLineInsideFence(state, startLine.number)) {
    for (let ln = startLine.number + 1; ln <= doc.lines; ln++) {
      const line = doc.line(ln);
      if (isFenceClose(line.text, fence)) {
        return line.to > lineEnd ? { from: lineEnd, to: line.to } : null;
      }
    }
    const lastLine = doc.line(doc.lines);
    return lastLine.to > lineEnd ? { from: lineEnd, to: lastLine.to } : null;
  }

  // 2. ATX heading section folding (# ~ ######)
  const level = matchAtxHeadingLevel(startText);
  if (level === 0) return null;
  if (isLineInsideFence(state, startLine.number)) return null;

  let endLineNo = doc.lines;
  let activeFence: FenceState | null = null;
  for (let ln = startLine.number + 1; ln <= doc.lines; ln++) {
    const text = doc.line(ln).text;
    if (activeFence) {
      if (isFenceClose(text, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const opened = matchFenceOpen(text);
    if (opened) {
      activeFence = opened;
      continue;
    }
    const nextLevel = matchAtxHeadingLevel(text);
    if (nextLevel > 0 && nextLevel <= level) {
      endLineNo = ln - 1;
      break;
    }
  }

  // Trim trailing blank lines so folding keeps clean visual spacing before the next heading
  while (endLineNo > startLine.number && doc.line(endLineNo).text.trim() === "") {
    endLineNo--;
  }

  if (endLineNo <= startLine.number) return null;
  const targetEnd = doc.line(endLineNo).to;
  return targetEnd > lineEnd ? { from: lineEnd, to: targetEnd } : null;
}

export const markdownFoldService = foldService.of(computeMarkdownFoldRange);
