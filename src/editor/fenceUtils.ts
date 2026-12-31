export interface FenceState {
  char: "`" | "~";
  len: number;
}

/** Match an opening Markdown fenced code block (``` or ~~~). */
export function matchFenceOpen(line: string): FenceState | null {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
  if (!m) return null;
  const ch = m[1][0] as "`" | "~";
  // CommonMark: backtick fence info string cannot contain backticks
  if (ch === "`" && line.slice(m[0].length).includes("`")) return null;
  return { char: ch, len: m[1].length };
}

/** Check whether `line` closes `fence`. */
export function isFenceClose(line: string, fence: FenceState): boolean {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

/**
 * If `lines` starts with a properly closed YAML frontmatter block (`---` ... `---` or `...`),
 * returns the 0-based index of the first line AFTER the closing delimiter; otherwise returns `0`.
 */
export function findFrontmatterEndIndex(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "---" || t === "...") {
      return i + 1;
    }
  }
  return 0;
}

/** Strip inline backtick code spans (handling multi-backtick runs like ``code``) replacing them with spaces of equal length. */
export function maskInlineCodeSpans(line: string): string {
  if (!line.includes("`")) return line;
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let run = 1;
      while (i + run < line.length && line[i + run] === "`") run++;
      const closeTick = "`".repeat(run);
      // Find matching closing run of exact length `run`
      let j = i + run;
      let foundClose = -1;
      while (j < line.length) {
        if (line[j] === "`") {
          let closeRun = 1;
          while (j + closeRun < line.length && line[j + closeRun] === "`") closeRun++;
          if (closeRun === run) {
            foundClose = j + closeRun;
            break;
          }
          j += closeRun;
        } else {
          j++;
        }
      }
      if (foundClose !== -1) {
        out += " ".repeat(foundClose - i);
        i = foundClose;
        continue;
      }
      out += closeTick;
      i += run;
    } else {
      out += line[i];
      i++;
    }
  }
  return out;
}

/**
 * Unified `#tag` regex matching Rust `is_tag_char` (`alphanumeric | '_' | '-' | '/'`)
 * so Preview, WYSIWYG, and Workspace Tags panel agree 100% and never swallow `**` or `.`.
 */
export const INLINE_TAG_REGEX =
  /(^|[\s([（【,，、;；])#([\p{L}\p{N}_/-]+)/gu;

export function isValidInlineTagName(raw: string): string | null {
  const cleaned = raw.replace(/[/-]+$/, "");
  if (!cleaned || !/[\p{L}]/u.test(cleaned)) return null;
  if (/^[0-9a-f]{3}$|^[0-9a-f]{4}$|^[0-9a-f]{6}$|^[0-9a-f]{8}$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}
