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

  const flushHunk = (delStart: number, delCount: number, addStart: number, addCount: number) => {
    const paired = Math.min(delCount, addCount);
    for (let k = 0; k < delCount; k++) {
      leftLines.set(prefix + delStart + k + 1, k < paired ? "mod" : "del");
    }
    for (let k = 0; k < addCount; k++) {
      rightLines.set(prefix + addStart + k + 1, k < paired ? "mod" : "add");
    }
  };

  // Myers O((M + N) * D) diff — handles 5,000+ line documents without quadratic DP explosion.
  const maxD = Math.min(m + n, 2500);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    // Store only the active [-d..+d] band instead of copying the entire 2*maxD+1 array
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < m && y < n && left[prefix + x] === right[prefix + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= m && y >= n) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) {
    for (let i = 0; i < m; i++) leftLines.set(prefix + i + 1, "mod");
    for (let j = 0; j < n; j++) rightLines.set(prefix + j + 1, "mod");
    return { leftLines, rightLines, truncated: true };
  }

  // Backtrack Myers trace into edit ops (0 = equal, 1 = del from left, 2 = add from right)
  type Op = { kind: 0 | 1 | 2; li: number; ri: number };
  const ops: Op[] = [];
  let x = m;
  let y = n;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prev[d + k - 1] < prev[d + k + 1]) ? k + 1 : k - 1;
    const prevX = prev[d + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: 0, li: x - 1, ri: y - 1 });
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push({ kind: 2, li: x, ri: y - 1 });
      y--;
    } else {
      ops.push({ kind: 1, li: x - 1, ri: y });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push({ kind: 0, li: x - 1, ri: y - 1 });
    x--;
    y--;
  }
  ops.reverse();

  let delStart = -1;
  let delCount = 0;
  let addStart = -1;
  let addCount = 0;

  for (const op of ops) {
    if (op.kind === 0) {
      if (delCount > 0 || addCount > 0) {
        flushHunk(delStart, delCount, addStart, addCount);
        delStart = -1;
        delCount = 0;
        addStart = -1;
        addCount = 0;
      }
    } else if (op.kind === 1) {
      if (delStart === -1) delStart = op.li;
      delCount++;
    } else {
      if (addStart === -1) addStart = op.ri;
      addCount++;
    }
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
