interface HeadingInfo {
  lineIndex: number; // 0-based
  level: number;
}

interface SectionBounds {
  headingLine: number; // 0-based inclusive
  endLine: number; // 0-based inclusive (last non-blank line in section, or headingLine)
  level: number;
}

function matchFenceOpen(line: string): { char: "`" | "~"; len: number } | null {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  const ch = m[1][0] as "`" | "~";
  if (ch === "`" && line.slice(m[0].length).includes("`")) return null;
  return { char: ch, len: m[1].length };
}

function isFenceClose(line: string, fence: { char: "`" | "~"; len: number }): boolean {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

function scanAtxHeadings(lines: string[]): HeadingInfo[] {
  const headings: HeadingInfo[] = [];
  let activeFence: { char: "`" | "~"; len: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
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
