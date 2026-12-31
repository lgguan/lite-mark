import { FenceState, findFrontmatterEndIndex, isFenceClose, matchFenceOpen } from "./fenceUtils";
import { formatTableLines, parseTableAtLine } from "./tableCommands";

function trimTrailingPreservingHardBreak(line: string): string {
  if (/^[ \t]*$/.test(line)) return "";
  // Preserve intentional Markdown hard line break (exactly two trailing spaces on non-empty line)
  if (/[^ \t]  $/.test(line)) return line;
  return line.replace(/[ \t]+$/, "");
}

function normalizeHeadingLine(line: string): string {
  // Normalize `##   Title` -> `## Title`, and `##Title` (level 2..6) -> `## Title`
  // Deliberately leave `#tag` (single `#` without space) untouched so inline tags are never corrupted.
  const spaced = line.match(/^([ \t]{0,3})(#{1,6})[ \t]{2,}(.*)$/);
  if (spaced) {
    return `${spaced[1]}${spaced[2]} ${spaced[3]}`;
  }
  const missingSpace = line.match(/^([ \t]{0,3})(#{2,6})([^\s#].*)$/);
  if (missingSpace) {
    return `${missingSpace[1]}${missingSpace[2]} ${missingSpace[3]}`;
  }
  return line;
}

/**
 * Lightweight, zero-dependency Markdown formatter:
 * - Preserves YAML frontmatter, fenced code blocks, EOL style, and Markdown hard line breaks (2 trailing spaces).
 * - Aligns all GFM tables via existing `formatTableLines`.
 * - Normalizes ATX heading spacing, trims trailing whitespace, and collapses 3+ blank lines to 1.
 */
export function formatMarkdownDocument(source: string): string {
  if (!source) return source;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = source.endsWith("\n");
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  if (hadTrailingNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const out: string[] = [];
  let i = 0;

  // 1. Preserve leading YAML frontmatter verbatim
  const fmEnd = findFrontmatterEndIndex(rawLines);
  for (let j = 0; j < fmEnd; j++) {
    out.push(rawLines[j]);
  }
  i = fmEnd;

  let activeFence: FenceState | null = null;
  let consecutiveBlanks = 0;
  // Track active ordered list counters keyed by indentation length
  const olCounters = new Map<number, number>();

  while (i < rawLines.length) {
    const line = rawLines[i];

    if (activeFence) {
      out.push(line);
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      consecutiveBlanks = 0;
      i++;
      continue;
    }

    const opened = matchFenceOpen(line);
    if (opened) {
      activeFence = opened;
      olCounters.clear();
      out.push(line.replace(/[ \t]+$/, ""));
      consecutiveBlanks = 0;
      i++;
      continue;
    }

    // Check if a GFM table starts at line i
    if (line.includes("|") && !/^[ \t]*>/.test(line)) {
      const parsed = parseTableAtLine(rawLines, i, 0);
      if (parsed && parsed.startLine === i) {
        olCounters.clear();
        const formatted = formatTableLines(parsed.rows, parsed.alignments);
        for (const rowLine of formatted) {
          out.push(rowLine);
        }
        consecutiveBlanks = 0;
        i = parsed.endLine + 1;
        continue;
      }
    }

    let cleaned = normalizeHeadingLine(trimTrailingPreservingHardBreak(line));
    if (cleaned === "") {
      olCounters.clear();
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1 && out.length > 0) {
        out.push("");
      }
    } else {
      const olMatch = cleaned.match(/^([ \t]*)(\d+)\.([ \t]+)(.*)$/);
      if (olMatch) {
        const indentLen = olMatch[1].length;
        // Clear deeper nested list counters when returning to shallower level
        for (const key of Array.from(olCounters.keys())) {
          if (key > indentLen) olCounters.delete(key);
        }
        const prev = olCounters.get(indentLen);
        const nextNum = prev === undefined ? parseInt(olMatch[2], 10) : prev + 1;
        olCounters.set(indentLen, nextNum);
        cleaned = `${olMatch[1]}${nextNum}.${olMatch[3]}${olMatch[4]}`;
      } else {
        const leadSpaces = cleaned.match(/^([ \t]*)/)?.[1].length ?? 0;
        for (const key of Array.from(olCounters.keys())) {
          if (key >= leadSpaces) olCounters.delete(key);
        }
      }
      consecutiveBlanks = 0;
      out.push(cleaned);
    }
    i++;
  }

  // Trim trailing blank lines at EOF
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }

  const joined = out.join(eol);
  return hadTrailingNewline || joined.length > 0 ? `${joined}${eol}` : "";
}
