import { Extension, Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";

export type DiffLineKind = "add" | "del" | "mod";

export interface CompareDiffResult {
  /** 1-based line numbers on the left document marked as deleted or modified. */
  leftLines: Map<number, DiffLineKind>;
  /** 1-based line numbers on the right document marked as added or modified. */
  rightLines: Map<number, DiffLineKind>;
  truncated: boolean;
}

export const setDiffLinesEffect = StateEffect.define<Map<number, DiffLineKind>>();

/**
 * Compute 1-based line-level diff markings between two texts using prefix/suffix trimming + LCS.
 */
export function computeLineDiff(leftText: string, rightText: string): CompareDiffResult {
  const left = leftText.split(/\r?\n/);
  const right = rightText.split(/\r?\n/);
  const leftLines = new Map<number, DiffLineKind>();
  const rightLines = new Map<number, DiffLineKind>();

  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix++;
  }

  let lEnd = left.length - 1;
  let rEnd = right.length - 1;
  while (lEnd >= prefix && rEnd >= prefix && left[lEnd] === right[rEnd]) {
    lEnd--;
    rEnd--;
  }

  const m = lEnd - prefix + 1;
  const n = rEnd - prefix + 1;
  if (m <= 0 && n <= 0) {
    return { leftLines, rightLines, truncated: false };
  }
  if (m <= 0) {
    for (let j = 0; j < n; j++) rightLines.set(prefix + j + 1, "add");
    return { leftLines, rightLines, truncated: false };
  }
  if (n <= 0) {
    for (let i = 0; i < m; i++) leftLines.set(prefix + i + 1, "del");
    return { leftLines, rightLines, truncated: false };
  }

  // Guard against quadratic DP explosion on huge diverging middle hunks
  if (m * n > 2_500_000) {
    for (let i = 0; i < m; i++) leftLines.set(prefix + i + 1, "mod");
    for (let j = 0; j < n; j++) rightLines.set(prefix + j + 1, "mod");
    return { leftLines, rightLines, truncated: true };
  }

  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    const a = left[prefix + i];
    const rowOff = i * cols;
    const nextRowOff = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j--) {
      if (a === right[prefix + j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const rightVal = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= rightVal ? down : rightVal;
      }
    }
  }

  const flushHunk = (delStart: number, delCount: number, addStart: number, addCount: number) => {
    const paired = Math.min(delCount, addCount);
    for (let k = 0; k < delCount; k++) {
      leftLines.set(prefix + delStart + k + 1, k < paired ? "mod" : "del");
    }
    for (let k = 0; k < addCount; k++) {
      rightLines.set(prefix + addStart + k + 1, k < paired ? "mod" : "add");
    }
  };

  let i = 0;
  let j = 0;
  let delStart = -1;
  let delCount = 0;
  let addStart = -1;
  let addCount = 0;

  while (i < m && j < n) {
    if (left[prefix + i] === right[prefix + j]) {
      if (delCount > 0 || addCount > 0) {
        flushHunk(delStart, delCount, addStart, addCount);
        delStart = -1;
        delCount = 0;
        addStart = -1;
        addCount = 0;
      }
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      if (delStart === -1) delStart = i;
      delCount++;
      i++;
    } else {
      if (addStart === -1) addStart = j;
      addCount++;
      j++;
    }
  }
  while (i < m) {
    if (delStart === -1) delStart = i;
    delCount++;
    i++;
  }
  while (j < n) {
    if (addStart === -1) addStart = j;
    addCount++;
    j++;
  }
  if (delCount > 0 || addCount > 0) {
    flushHunk(delStart, delCount, addStart, addCount);
  }

  return { leftLines, rightLines, truncated: false };
}

const DIFF_LINE_DECO: Record<DiffLineKind, Decoration> = {
  add: Decoration.line({ class: "cm-diff-line-add" }),
  del: Decoration.line({ class: "cm-diff-line-del" }),
  mod: Decoration.line({ class: "cm-diff-line-mod" }),
};

const diffHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(prev, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiffLinesEffect)) {
        const ranges: Range<Decoration>[] = [];
        const entries = Array.from(effect.value.entries()).sort((a, b) => a[0] - b[0]);
        for (const [lineNum, kind] of entries) {
          if (lineNum >= 1 && lineNum <= tr.state.doc.lines) {
            const from = tr.state.doc.line(lineNum).from;
            ranges.push(DIFF_LINE_DECO[kind].range(from));
          }
        }
        return Decoration.set(ranges, true);
      }
    }
    return tr.docChanged ? prev.map(tr.changes) : prev;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function createDiffHighlightExtension(): Extension {
  return diffHighlightField;
}
