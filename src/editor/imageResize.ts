import { formatMarkdownImageSnippet } from "../preview/previewRenderer";
import { FenceState, isFenceClose, maskInlineCodeSpans, matchFenceOpen } from "./fenceUtils";

export interface ParsedHtmlImgTag {
  src: string;
  alt: string;
  width: string | null;
}

function decodeBasicHtmlEntities(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function readHtmlAttr(tag: string, name: string): string | null {
  const inner = tag.replace(/^<img\b/i, "").replace(/\/?>$/, "");
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g;
  const target = name.toLowerCase();
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(inner)) !== null) {
    if (m[1].toLowerCase() === target) {
      return decodeBasicHtmlEntities(m[2] ?? m[3] ?? m[4] ?? "");
    }
  }
  return null;
}

/** Parse a single-line HTML `<img ...>` tag into src/alt/width. */
export function parseInlineHtmlImgTag(raw: string): ParsedHtmlImgTag | null {
  if (!/^<img\b[^>]*\/?>$/i.test(raw.trim())) return null;
  const src = readHtmlAttr(raw, "src");
  if (!src) return null;
  const alt = readHtmlAttr(raw, "alt") ?? "";
  let width = readHtmlAttr(raw, "width");
  if (!width) {
    const style = readHtmlAttr(raw, "style");
    const widthMatch = style?.match(/\bwidth\s*:\s*([0-9]+(?:\.[0-9]+)?(?:%|px))/i);
    if (widthMatch) width = widthMatch[1];
  }
  return { src, alt, width };
}

/** Format an image as `<img ... width="X%" />` or restore clean Markdown `![alt](src)` at 100%. */
export function formatImageWithWidth(
  src: string,
  alt: string,
  widthPercent: number | null
): string {
  const cleanSrc = src.trim();
  const cleanAlt = alt.replace(/\r?\n/g, " ");
  if (widthPercent === null || widthPercent === 100) {
    return formatMarkdownImageSnippet(cleanAlt, cleanSrc);
  }
  const altAttr = cleanAlt ? ` alt="${escapeHtmlAttr(cleanAlt)}"` : "";
  return `<img src="${escapeHtmlAttr(cleanSrc)}"${altAttr} width="${widthPercent}%" />`;
}

function normalizeImageSrcKey(raw: string): string {
  const trimmed = raw.trim();
  const unwrapped =
    trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
  try {
    return decodeURIComponent(unwrapped).replace(/\\/g, "/");
  } catch {
    return unwrapped.replace(/\\/g, "/");
  }
}

interface ImageOccurrence {
  from: number;
  to: number;
  src: string;
  alt: string;
}

function findImageOccurrencesOutsideFences(docText: string): ImageOccurrence[] {
  const occurrences: ImageOccurrence[] = [];
  const lines = docText.split("\n");
  let offset = 0;
  let activeFence: FenceState | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineText = line.endsWith("\r") ? line.slice(0, -1) : line;

    if (activeFence) {
      if (isFenceClose(lineText, activeFence)) {
        activeFence = null;
      }
      offset += line.length + 1;
      continue;
    }

    const openFence = matchFenceOpen(lineText);
    if (openFence) {
      activeFence = openFence;
      offset += line.length + 1;
      continue;
    }

    const scanText = maskInlineCodeSpans(lineText);

    // Markdown inline image: match on masked text to ignore inline code, then extract alt/src from original lineText
    const mdImgRe = /!\[([^\]]*)\]\((?:<([^>\n]+)>|((?:[^\s()]+|\([^\s()]*\))+))(?:\s+"[^"]*")?\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdImgRe.exec(scanText)) !== null) {
      const origSlice = lineText.slice(m.index, m.index + m[0].length);
      const origMatch = origSlice.match(
        /^!\[([^\]]*)\]\((?:<([^>\n]+)>|((?:[^\s()]+|\([^\s()]*\))+))(?:\s+"[^"]*")?\)$/
      );
      occurrences.push({
        from: offset + m.index,
        to: offset + m.index + m[0].length,
        alt: origMatch ? origMatch[1] ?? "" : m[1] ?? "",
        src: origMatch ? origMatch[2] ?? origMatch[3] ?? "" : m[2] ?? m[3] ?? "",
      });
    }

    // HTML inline <img> tag
    const htmlImgRe = /<img\b[^>]*\/?>/gi;
    while ((m = htmlImgRe.exec(scanText)) !== null) {
      const origSlice = lineText.slice(m.index, m.index + m[0].length);
      const parsed = parseInlineHtmlImgTag(origSlice);
      if (parsed) {
        occurrences.push({
          from: offset + m.index,
          to: offset + m.index + m[0].length,
          alt: parsed.alt,
          src: parsed.src,
        });
      }
    }

    offset += line.length + 1;
  }

  return occurrences;
}

/**
 * Locate an image in `docText` (preferring exact `hintOffset` when available, otherwise matching `rawSrc`)
 * and return the CodeMirror replacement range to update its display width.
 */
export function rewriteImageWidthInDoc(
  docText: string,
  rawSrc: string,
  widthPercent: number | null,
  hintOffset?: number
): { from: number; to: number; insert: string } | null {
  const occurrences = findImageOccurrencesOutsideFences(docText);
  if (occurrences.length === 0) return null;

  let target: ImageOccurrence | undefined;
  if (typeof hintOffset === "number" && Number.isFinite(hintOffset)) {
    target = occurrences.find((o) => o.from === hintOffset || (hintOffset >= o.from && hintOffset <= o.to));
  }
  if (!target && rawSrc) {
    const wantKey = normalizeImageSrcKey(rawSrc);
    target = occurrences.find((o) => normalizeImageSrcKey(o.src) === wantKey);
  }
  if (!target) return null;

  return {
    from: target.from,
    to: target.to,
    insert: formatImageWithWidth(target.src, target.alt, widthPercent),
  };
}
