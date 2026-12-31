import { FenceState, findFrontmatterEndIndex, isFenceClose, matchFenceOpen } from "./fenceUtils";

interface HeadingInfo {
  lineIndex: number; // 0-based
  level: number;
}

interface SectionBounds {
  headingLine: number; // 0-based inclusive
  endLine: number; // 0-based inclusive (last non-blank line in section, or headingLine)
  level: number;
}

function scanAtxHeadings(lines: string[]): HeadingInfo[] {
  const headings: HeadingInfo[] = [];
  let activeFence: FenceState | null = null;
  const startIdx = findFrontmatterEndIndex(lines);

  for (let i = startIdx; i < lines.length; i++) {
    const text = lines[i];
    if (activeFence) {
      if (isFenceClose(text, activeFence)) activeFence = null;
      continue;
    }
    const opened = matchFenceOpen(text);
    if (opened) {
      activeFence = opened;
      continue;
    }
    const m = text.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/);
    if (m) {
      headings.push({ lineIndex: i, level: m[1].length });
    }
  }
  return headings;
}

function computeSectionBounds(lines: string[], headings: HeadingInfo[], idx: number): SectionBounds {
  const h = headings[idx];
  let endLine = lines.length - 1;
  for (let j = idx + 1; j < headings.length; j++) {
    if (headings[j].level <= h.level) {
      endLine = headings[j].lineIndex - 1;
      break;
    }
  }
  while (endLine > h.lineIndex && lines[endLine].trim() === "") {
    endLine--;
  }
  return { headingLine: h.lineIndex, endLine, level: h.level };
}

function computeLineOffsets(docText: string): {
  lines: string[];
  starts: number[];
  ends: number[];
  eol: string;
} {
  const eol = docText.includes("\r\n") ? "\r\n" : "\n";
  const rawParts = docText.split("\n");
  const lines: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let pos = 0;

  for (let i = 0; i < rawParts.length; i++) {
    const raw = rawParts[i];
    const hasCr = raw.endsWith("\r");
    const clean = hasCr ? raw.slice(0, -1) : raw;
    lines.push(clean);
    starts.push(pos);
    ends.push(pos + clean.length);
    pos += raw.length + (i < rawParts.length - 1 ? 1 : 0);
  }
  return { lines, starts, ends, eol };
}

/**
 * Compute an atomic edit that swaps the ATX heading section containing `cursorOffset`
 * with its previous or next sibling section of the same level (without crossing a parent heading).
 */
export function computeMoveSectionChange(
  docText: string,
  cursorOffset: number,
  direction: "up" | "down"
): { from: number; to: number; insert: string; nextCursor: number } | null {
  const { lines, starts, ends, eol } = computeLineOffsets(docText);
  const headings = scanAtxHeadings(lines);
  if (headings.length < 2) return null;

  // Locate 0-based line index for cursorOffset
  let cursorLine = 0;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] <= cursorOffset) {
      cursorLine = i;
    } else {
      break;
    }
  }

  // Find the nearest heading at or above cursorLine
  let currentIdx = -1;
  for (let i = headings.length - 1; i >= 0; i--) {
    if (headings[i].lineIndex <= cursorLine) {
      currentIdx = i;
      break;
    }
  }
  if (currentIdx === -1) return null;

  const currentLevel = headings[currentIdx].level;
  let siblingIdx = -1;

  if (direction === "up") {
    for (let i = currentIdx - 1; i >= 0; i--) {
      if (headings[i].level < currentLevel) break; // parent boundary
      if (headings[i].level === currentLevel) {
        siblingIdx = i;
        break;
      }
    }
  } else {
    for (let i = currentIdx + 1; i < headings.length; i++) {
      if (headings[i].level < currentLevel) break; // parent boundary
      if (headings[i].level === currentLevel) {
        siblingIdx = i;
        break;
      }
    }
  }

  if (siblingIdx === -1) return null;

  const firstIdx = Math.min(currentIdx, siblingIdx);
  const secondIdx = Math.max(currentIdx, siblingIdx);
  const firstBounds = computeSectionBounds(lines, headings, firstIdx);
  const secondBounds = computeSectionBounds(lines, headings, secondIdx);

  const firstFrom = starts[firstBounds.headingLine];
  const firstTo = ends[firstBounds.endLine];
  const secondFrom = starts[secondBounds.headingLine];
  const secondTo = ends[secondBounds.endLine];

  const firstText = docText.slice(firstFrom, firstTo);
  const betweenText = docText.slice(firstTo, secondFrom) || `${eol}${eol}`;
  const secondText = docText.slice(secondFrom, secondTo);

  const swapped = `${secondText}${betweenText}${firstText}`;

  let nextCursor: number;
  if (direction === "up") {
    // Current was second, now moves to firstFrom
    const rel = Math.max(0, Math.min(secondText.length, cursorOffset - secondFrom));
    nextCursor = firstFrom + rel;
  } else {
    // Current was first, now moves after secondText + betweenText
    const rel = Math.max(0, Math.min(firstText.length, cursorOffset - firstFrom));
    nextCursor = firstFrom + secondText.length + betweenText.length + rel;
  }

  return {
    from: firstFrom,
    to: secondTo,
    insert: swapped,
    nextCursor,
  };
}

/**
 * Compute an atomic edit that moves an entire ATX heading section (identified by 1-based `sourceLineOneBased`)
 * immediately before or after another heading section (`targetLineOneBased`).
 * Refuses to move a section onto itself or inside one of its own descendant headings.
 */
export function computeDragSectionChange(
  docText: string,
  sourceLineOneBased: number,
  targetLineOneBased: number,
  position: "before" | "after"
): { from: number; to: number; insert: string; nextCursor: number } | null {
  const { lines, starts, ends, eol } = computeLineOffsets(docText);
  const headings = scanAtxHeadings(lines);
  const srcIdx = headings.findIndex((h) => h.lineIndex === sourceLineOneBased - 1);
  const tgtIdx = headings.findIndex((h) => h.lineIndex === targetLineOneBased - 1);
  if (srcIdx === -1 || tgtIdx === -1 || srcIdx === tgtIdx) return null;

  const srcBounds = computeSectionBounds(lines, headings, srcIdx);
  const tgtBounds = computeSectionBounds(lines, headings, tgtIdx);

  // Prevent dropping a parent section inside its own subtree
  if (tgtBounds.headingLine >= srcBounds.headingLine && tgtBounds.headingLine <= srcBounds.endLine) {
    return null;
  }

  const srcStart = starts[srcBounds.headingLine];
  const srcEnd = ends[srcBounds.endLine];
  const srcText = docText.slice(srcStart, srcEnd);

  // Expand removal slice to consume surrounding blank lines cleanly without eating trailing hard line breaks
  let removeFrom = srcStart;
  let removeTo = srcEnd;
  let afterSrc = srcEnd;
  while (afterSrc < docText.length && /[ \t\r\n]/.test(docText[afterSrc])) {
    afterSrc++;
  }
  const srcAtEof = afterSrc >= docText.length;
  if (!srcAtEof && afterSrc > srcEnd) {
    // Advance to the start of the next non-blank line
    const nextLineStart = docText.lastIndexOf("\n", afterSrc - 1);
    removeTo = nextLineStart >= srcEnd ? nextLineStart + 1 : afterSrc;
  } else {
    // Source is at EOF: strip only whole blank lines / line breaks before srcStart (preserve trailing spaces on prev line)
    removeFrom = docText.slice(0, srcStart).replace(/(?:\r?\n[ \t]*)+$/, "").length;
    removeTo = docText.length;
  }

  // Compute raw insertion offset in the original document
  const rawInsertPos =
    position === "before" ? starts[tgtBounds.headingLine] : ends[tgtBounds.endLine];

  // No-op check: already immediately adjacent in the desired position
  if (
    (position === "before" && removeTo === rawInsertPos) ||
    (position === "after" && removeFrom === rawInsertPos)
  ) {
    return null;
  }

  const withoutSrc = `${docText.slice(0, removeFrom)}${docText.slice(removeTo)}`;
  const removedLen = removeTo - removeFrom;
  const adjustedPos = rawInsertPos > removeFrom ? Math.max(removeFrom, rawInsertPos - removedLen) : rawInsertPos;

  const before = withoutSrc.slice(0, adjustedPos);
  const after = withoutSrc.slice(adjustedPos);

  const sep = `${eol}${eol}`;
  let nextDoc: string;
  let nextCursor: number;

  if (position === "before") {
    const leadSep = before.length === 0 ? "" : before.endsWith(sep) ? "" : before.endsWith(eol) ? eol : sep;
    const trailSep = after.length === 0 ? "" : after.startsWith(sep) ? "" : after.startsWith(eol) ? eol : sep;
    const endNewline = docText.endsWith("\n") && !`${after}`.endsWith("\n") ? eol : "";
    nextCursor = before.length + leadSep.length;
    nextDoc = `${before}${leadSep}${srcText}${trailSep}${after}${endNewline}`;
  } else {
    const leadSep = before.length === 0 ? "" : before.endsWith(sep) ? "" : before.endsWith(eol) ? eol : sep;
    const cleanAfter = after.replace(/^(?:[ \t]*\r?\n)+/, "");
    const trailSep = cleanAfter.length > 0 ? sep : docText.endsWith("\n") ? eol : "";
    nextCursor = before.length + leadSep.length;
    nextDoc = `${before}${leadSep}${srcText}${trailSep}${cleanAfter}`;
  }

  if (nextDoc === docText) return null;
  return {
    from: 0,
    to: docText.length,
    insert: nextDoc,
    nextCursor,
  };
}
