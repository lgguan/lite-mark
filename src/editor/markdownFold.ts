import { foldService, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { FenceState, isFenceClose, matchFenceOpen } from "./fenceUtils";

function matchAtxHeadingLevel(lineText: string): number {
  const m = lineText.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/);
  return m ? m[1].length : 0;
}

/** Check whether 1-based line lies inside leading YAML frontmatter (`---` ... `---`). */
function isLineInFrontmatter(state: EditorState, lineNo: number): boolean {
  const doc = state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return false;
  for (let ln = 2; ln <= doc.lines; ln++) {
    const t = doc.line(ln).text.trim();
    if (t === "---" || t === "...") {
      return lineNo <= ln;
    }
    if (ln > 200) return false;
  }
  return false;
}

/**
 * O(log N) check via CodeMirror's Lezer syntax tree when available,
 * falling back to linear scan only when the tree hasn't parsed up to `lineStart`.
 */
function isLineInsideFence(state: EditorState, lineNo: number, lineStart: number): boolean {
  if (lineNo <= 1) return false;
  const tree = syntaxTree(state);
  if (tree.length > lineStart) {
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(lineStart, 1);
    while (node) {
      if (node.name === "FencedCode") {
        // Opening fence line itself is not "inside" an outer fence
        return state.doc.lineAt(node.from).number < lineNo;
      }
      node = node.parent;
    }
    return false;
  }
  let activeFence: FenceState | null = null;
  for (let ln = 1; ln < lineNo; ln++) {
    const text = state.doc.line(ln).text;
    if (activeFence) {
      if (isFenceClose(text, activeFence)) activeFence = null;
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

  if (isLineInFrontmatter(state, startLine.number)) return null;

  // 1. Fenced code block folding (fast fallback even outside Lezer viewport)
  const fence = matchFenceOpen(startText);
  if (fence && !isLineInsideFence(state, startLine.number, startLine.from)) {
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
  if (isLineInsideFence(state, startLine.number, startLine.from)) return null;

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
