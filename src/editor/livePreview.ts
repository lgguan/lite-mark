import {
  ensureSyntaxTree,
  foldEffect,
  foldable,
  foldedRanges,
  syntaxTree,
  unfoldEffect,
} from "@codemirror/language";
import {
  EditorSelection,
  Extension,
  Range,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import katex from "katex";
import emojiDefs from "markdown-it-emoji/lib/data/full.mjs";
import { t } from "../i18n";
import {
  ExtractedTocHeading,
  extractTocHeadings,
  renderMarkdownToSafeHtml,
} from "../preview/markdownEngine";
import {
  observeLazyMermaidRender,
  renderMermaidCached,
  resolveMarkdownImageSrc,
  rewriteDomImageSources,
} from "../preview/previewRenderer";
import { parseTableAtLine } from "./tableCommands";
import { INLINE_TAG_REGEX, isValidInlineTagName } from "./fenceUtils";
import { parseInlineHtmlImgTag } from "./imageResize";
import {
  TableEditWidget,
  flushActiveTableCell,
  focusTableCell,
  getActiveTableCellInput,
  rangesOverlap,
  rawSourceTablePosField,
  selectionOverlapsLines,
  selectionOverlapsRange,
  toggleTableRawSourceEffect,
} from "./tableWidget";

export {
  flushActiveTableCell,
  focusTableCell,
  getActiveTableCellInput,
  rangesOverlap,
  selectionOverlapsLines,
  selectionOverlapsRange,
};

export interface LivePreviewDeps {
  getDocPath: () => string | null;
  getTheme: () => "light" | "dark";
  onToggleTaskAtLine: (lineZeroBased: number, checked: boolean) => void;
  onOpenLink: (href: string) => void;
  onOpenImageLightbox: (src: string) => void;
  onOpenMermaidLightbox?: (svgMarkup: string) => void;
  onExecuteCommand?: (cmdId: string) => void;
  onCopyTable?: (tableMarkdown: string) => Promise<boolean> | boolean | void;
}

export interface MultiLineBlockCandidate {
  from: number;
  to: number;
  kind: "frontmatter" | "mermaid" | "math" | "table" | "alert" | "code" | "details" | "toc";
  raw: string;
}

export interface InlineExtMatch {
  from: number;
  to: number;
  markLen: number;
  kind: "highlight" | "sup" | "sub" | "math" | "footnoteRef" | "emoji" | "wikiLink" | "tag" | "htmlImg";
  inner: string;
}

export const refreshLivePreviewEffect = StateEffect.define<void>();

function strictRangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom < bTo && bFrom < aTo;
}

function addProtectedSpan(
  spans: Array<{ from: number; to: number }>,
  from: number,
  to: number
): void {
  spans.push({ from, to });
}

function isInsideSpans(
  spans: Array<{ from: number; to: number }>,
  from: number,
  to: number
): boolean {
  return spans.some((s) => from >= s.from && to <= s.to);
}

/** Locate multi-line blocks that render as block replacement widgets when cursor is outside. */
export function findMultiLineBlocks(state: EditorView["state"]): MultiLineBlockCandidate[] {
  const doc = state.doc;
  const text = doc.toString();
  const candidates: MultiLineBlockCandidate[] = [];
  const occupied: Array<{ from: number; to: number }> = [];

  const pushCandidate = (c: MultiLineBlockCandidate) => {
    if (c.to <= c.from) return;
    if (occupied.some((o) => rangesOverlap(o.from, o.to, c.from, c.to))) return;
    occupied.push({ from: c.from, to: c.to });
    candidates.push(c);
  };

  // 1. YAML Front Matter at document start
  const fmMatch = text.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/);
  if (fmMatch) {
    pushCandidate({
      from: 0,
      to: fmMatch[0].length,
      kind: "frontmatter",
      raw: fmMatch[0],
    });
  }

  // 2. Syntax tree blocks FIRST: FencedCode (mermaid / math / code), Table, GitHub Alerts
  // Scanning FencedCode before $$...$$ prevents math regex from matching inside code fences.
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (isInsideSpans(occupied, node.from, node.to)) return false;

      if (node.name === "FencedCode") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const info = startLine.text.replace(/^[ \t]*[`~]{3,}/, "").trim();
        const lang = info.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (lang === "mermaid" || lang === "math" || lang === "katex") {
          const innerLines: string[] = [];
          for (let ln = startLine.number + 1; ln < endLine.number; ln++) {
            innerLines.push(doc.line(ln).text);
          }
          // If closing fence is missing on last line, include last line
          if (!/^[ \t]*[`~]{3,}[ \t]*$/.test(endLine.text) && endLine.number > startLine.number) {
            innerLines.push(endLine.text);
          }
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: lang === "mermaid" ? "mermaid" : "math",
            raw: innerLines.join("\n"),
          });
        } else {
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: "code",
            raw: doc.sliceString(startLine.from, endLine.to),
          });
        }
        return false;
      }

      if (node.name === "Table") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const raw = doc.sliceString(startLine.from, endLine.to);
        // Skip blockquoted or malformed tables that TableEditWidget cannot parse (prevents blank 1x1 wipeout)
        if (parseTableAtLine(raw.split("\n"), 0, 0) !== null) {
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: "table",
            raw,
          });
        }
        return false;
      }

      if (node.name === "Blockquote") {
        const startLine = doc.lineAt(node.from);
        if (/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(startLine.text.trim())) {
          const endLine = doc.lineAt(node.to);
          pushCandidate({
            from: startLine.from,
            to: endLine.to,
            kind: "alert",
            raw: doc.sliceString(startLine.from, endLine.to),
          });
          return false;
        }
      }

      return true;
    },
  });

  // Build a same-length masked string with occupied blocks (frontmatter / fenced code / tables)
  // blanked out so unpaired `$$` or `<details>` inside code fences cannot corrupt later blocks.
  let maskedText = text;
  if (occupied.length > 0) {
    const sortedOcc = [...occupied].sort((a, b) => a.from - b.from);
    const parts: string[] = [];
    let cursor = 0;
    for (const span of sortedOcc) {
      const sFrom = Math.max(cursor, span.from);
      const sTo = Math.max(sFrom, Math.min(text.length, span.to));
      if (sFrom > cursor) parts.push(text.slice(cursor, sFrom));
      if (sTo > sFrom) parts.push(text.slice(sFrom, sTo).replace(/[^\r\n]/g, " "));
      cursor = sTo;
    }
    if (cursor < text.length) parts.push(text.slice(cursor));
    maskedText = parts.join("");
  }

  // 3. Display math blocks $$...$$ (scanned on maskedText so code fences are respected)
  const mathRegex = /^[ \t]*\$\$[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\$\$[ \t]*(?=\r?\n|$)/gm;
  let m: RegExpExecArray | null;
  while ((m = mathRegex.exec(maskedText)) !== null) {
    const matchFrom = m.index;
    const matchTo = m.index + m[0].length;
    const innerStart = text.indexOf("\n", matchFrom);
    const innerEnd = text.lastIndexOf("\n", matchTo - 1);
    const rawMath =
      innerStart >= 0 && innerEnd > innerStart
        ? text.slice(innerStart + 1, innerEnd).replace(/\r$/, "")
        : m[1];
    pushCandidate({
      from: matchFrom,
      to: matchTo,
      kind: "math",
      raw: rawMath,
    });
  }

  // 4. <details>...</details> collapsible HTML blocks (outside code/frontmatter)
  const detailsRegex = /^[ \t]*<details(?:\s[^>]*)?>[\s\S]*?<\/details>[ \t]*(?=\r?\n|$)/gm;
  while ((m = detailsRegex.exec(maskedText)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "details",
      raw: text.slice(m.index, m.index + m[0].length),
    });
  }

  // 5. Dynamic [TOC] markers
  const tocRegex = /^[ \t]*\[\[?toc\]\]?[ \t]*$/gim;
  while ((m = tocRegex.exec(maskedText)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "toc",
      raw: text.slice(m.index, m.index + m[0].length),
    });
  }

  candidates.sort((a, b) => a.from - b.from);
  return candidates;
}

/** Find LiteMark extension inline syntax inside a single line fragment (outside code spans). */
export function findInlineExtMatches(
  lineText: string,
  lineFrom: number,
  skipRanges: Array<{ from: number; to: number }>
): InlineExtMatch[] {
  const matches: InlineExtMatch[] = [];
  const used: Array<{ from: number; to: number }> = [...skipRanges];

  const tryMatch = (
    regex: RegExp,
    markLen: number,
    kind: InlineExtMatch["kind"]
  ) => {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(lineText)) !== null) {
      const from = lineFrom + m.index;
      const to = from + m[0].length;
      if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
      used.push({ from, to });
      matches.push({ from, to, markLen, kind, inner: m[1] });
    }
  };

  // Parse inline <img ...> tags first so URL/attribute characters aren't treated as tags/formatting
  const htmlImgRegex = /<img\b[^>]*\/?>/gi;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = htmlImgRegex.exec(lineText)) !== null) {
    if (!parseInlineHtmlImgTag(imgMatch[0])) continue;
    const from = lineFrom + imgMatch.index;
    const to = from + imgMatch[0].length;
    if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
    used.push({ from, to });
    matches.push({ from, to, markLen: 0, kind: "htmlImg", inner: imgMatch[0] });
  }

  // Parse [[wiki]] links first so internal symbols like # or ^ don't collide with sub/sup/footnote
  const wikiRegex = /\[\[([^\]\n]+)\]\]/g;
  let wikiMatch: RegExpExecArray | null;
  while ((wikiMatch = wikiRegex.exec(lineText)) !== null) {
    const inner = wikiMatch[1];
    if (!inner.trim() || inner.trim().toLowerCase() === "toc" || inner.includes("[")) continue;
    const from = lineFrom + wikiMatch.index;
    const to = from + wikiMatch[0].length;
    if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
    used.push({ from, to });
    matches.push({ from, to, markLen: 2, kind: "wikiLink", inner });
  }

  tryMatch(/==([^=\n]+)==/g, 2, "highlight");
  tryMatch(/(?<!\$)\$([^$\n]+?)\$(?!\$)/g, 1, "math");
  tryMatch(/\[\^([^\s\]\n]+)\](?!:)/g, 2, "footnoteRef");
  tryMatch(/\^([^^\s\n]+)\^/g, 1, "sup");
  tryMatch(/(?<!~)~([^~\s\n]+)~(?!~)/g, 1, "sub");

  const emojiRegex = /:([a-zA-Z0-9_+-]+):/g;
  let emMatch: RegExpExecArray | null;
  while ((emMatch = emojiRegex.exec(lineText)) !== null) {
    const key = emMatch[1];
    if (!Object.prototype.hasOwnProperty.call(emojiDefs, key)) continue;
    const from = lineFrom + emMatch.index;
    const to = from + emMatch[0].length;
    if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
    used.push({ from, to });
    matches.push({ from, to, markLen: 1, kind: "emoji", inner: emojiDefs[key] });
  }

  // Inline #tag pills (consistent with Preview .lm-inline-tag and Workspace Tags panel)
  const tagRegex = new RegExp(INLINE_TAG_REGEX.source, INLINE_TAG_REGEX.flags);
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(lineText)) !== null) {
    const lead = tagMatch[1];
    if (lead === "(" && tagMatch.index > 0 && lineText[tagMatch.index - 1] === "]") continue;
    const raw = isValidInlineTagName(tagMatch[2]);
    if (!raw) continue;
    const hashOffset = tagMatch.index + lead.length;
    const from = lineFrom + hashOffset;
    const to = from + 1 + raw.length;
    if (used.some((u) => strictRangesOverlap(u.from, u.to, from, to))) continue;
    used.push({ from, to });
    matches.push({ from, to, markLen: 0, kind: "tag", inner: raw });
  }

  return matches.sort((a, b) => a.from - b.from);
}

class EmojiWidget extends WidgetType {
  constructor(
    private glyph: string,
    private shortcode: string
  ) {
    super();
  }

  eq(other: EmojiWidget): boolean {
    return other.glyph === this.glyph && other.shortcode === this.shortcode;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-emoji";
    span.textContent = this.glyph;
    span.title = this.shortcode;
    span.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(span), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.textContent = "•";
    return span;
  }
}

function findFoldRangeOnLine(
  state: EditorView["state"],
  lineFrom: number,
  lineTo: number
): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  foldedRanges(state).between(lineFrom, lineTo, (from, to) => {
    if (!found && from >= lineFrom && from <= lineTo) {
      found = { from, to };
    }
  });
  return found;
}

class HeadingFoldWidget extends WidgetType {
  constructor(
    private lineFrom: number,
    private folded: boolean
  ) {
    super();
  }

  eq(other: HeadingFoldWidget): boolean {
    return other.lineFrom === this.lineFrom && other.folded === this.folded;
  }

  toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `cm-lp-fold-btn${this.folded ? " is-folded" : ""}`;
    btn.textContent = this.folded ? "▸" : "▾";
    btn.setAttribute("aria-label", this.folded ? "Unfold section" : "Fold section");
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const doc = view.state.doc;
      if (this.lineFrom > doc.length) return;
      const line = doc.lineAt(this.lineFrom);
      const existing = findFoldRangeOnLine(view.state, line.from, line.to);
      if (existing) {
        view.dispatch({ effects: unfoldEffect.of(existing) });
        return;
      }
      const range = foldable(view.state, line.from, line.to);
      if (range) {
        view.dispatch({ effects: foldEffect.of(range) });
      }
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HrWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-hr-line";
    return span;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    private checked: boolean,
    private lineZeroBased: number,
    private readOnly: boolean,
    private onToggle: (lineZeroBased: number, checked: boolean) => void
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return (
      other.checked === this.checked &&
      other.lineZeroBased === this.lineZeroBased &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-lp-task-checkbox";
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      if (view.state.readOnly || this.readOnly) {
        input.checked = this.checked;
        return;
      }
      this.onToggle(this.lineZeroBased, input.checked);
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function jumpToFootnoteTarget(view: EditorView, id: string, toDefinition: boolean): void {
  const doc = view.state.doc;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = toDefinition
    ? new RegExp(`^\\[\\^${escaped}\\]:`)
    : new RegExp(`\\[\\^${escaped}\\](?!:)`);

  for (let ln = 1; ln <= doc.lines; ln++) {
    const line = doc.line(ln);
    const m = pattern.exec(line.text);
    if (m) {
      const targetPos = line.from + m.index;
      view.dispatch({
        selection: EditorSelection.cursor(targetPos),
        effects: EditorView.scrollIntoView(targetPos, { y: "center" }),
      });
      view.focus();
      return;
    }
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: FootnoteRefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement("sup");
    sup.className = "cm-lp-footnote-ref";
    sup.textContent = `[${this.id}]`;
    sup.title = `[^${this.id}]`;
    sup.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      jumpToFootnoteTarget(view, this.id, true);
    });
    return sup;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteDefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: FootnoteDefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-footnote-def-badge";
    span.textContent = `[^${this.id}] ↩`;
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      jumpToFootnoteTarget(view, this.id, false);
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  constructor(
    private latex: string,
    private displayMode: boolean
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return other.latex === this.latex && other.displayMode === this.displayMode;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? "div" : "span");
    el.className = this.displayMode ? "cm-lp-widget cm-lp-math-block" : "cm-lp-math-inline";
    const target = this.displayMode ? document.createElement("div") : el;
    if (this.displayMode) {
      target.className = "cm-lp-card cm-lp-math-card";
      el.appendChild(target);
    }
    try {
      target.innerHTML = katex.renderToString(this.latex, {
        displayMode: this.displayMode,
        throwOnError: false,
        strict: false,
      });
    } catch {
      target.textContent = this.latex;
    }
    el.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(el), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HtmlBlockWidget extends WidgetType {
  constructor(
    private markdownRaw: string,
    private className: string,
    private deps: LivePreviewDeps
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return other.markdownRaw === this.markdownRaw && other.className === this.className;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = `cm-lp-widget markdown-body ${this.className}`;
    wrapper.innerHTML = renderMarkdownToSafeHtml(this.markdownRaw);
    rewriteDomImageSources(wrapper, this.deps.getDocPath());
    wrapper.querySelectorAll("details.lm-frontmatter").forEach((el) => {
      el.addEventListener("toggle", () => {
        if (wrapper.isConnected) view.requestMeasure();
      });
    });
    // Intercept link clicks so read-only / Ctrl+Click routes safely and never navigates the WebView.
    wrapper.addEventListener("click", (e) => {
      const targetEl = e.target as HTMLElement | null;
      const link = targetEl?.closest("a") as HTMLAnchorElement | null;
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      if (view.state.readOnly || e.ctrlKey || e.metaKey) {
        const wikiTarget = link.getAttribute("data-wiki-target");
        if (wikiTarget) {
          this.deps.onOpenLink(`[[${wikiTarget}]]`);
          return;
        }
        const href = link.getAttribute("href");
        if (href) {
          this.deps.onOpenLink(href);
        }
      }
    });
    wrapper.addEventListener("mousedown", (e) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest("summary")) return;
      const link = targetEl?.closest("a");
      if (link && (view.state.readOnly || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const copyBtn = targetEl?.closest(".lm-copy-btn") as HTMLButtonElement | null;
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();
        const codeEl = copyBtn.closest(".lm-code-wrapper")?.querySelector("pre code");
        if (codeEl) {
          void navigator.clipboard?.writeText(codeEl.textContent ?? "");
          const orig = copyBtn.textContent;
          copyBtn.textContent = t("preview.copied");
          window.setTimeout(() => {
            copyBtn.textContent = orig || t("preview.copy");
          }, 1200);
        }
        return;
      }
      if (view.state.readOnly) return;
      e.preventDefault();
      let pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      if (this.className === "cm-lp-code-block") {
        const baseLine = view.state.doc.lineAt(pos).number;
        const targetLineNum = Math.min(view.state.doc.lines, baseLine + 1);
        pos = view.state.doc.line(targetLineNum).from;
      }
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return wrapper;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "mouseup" || event.type === "click";
  }
}

class MermaidBlockWidget extends WidgetType {
  private cleanups = new WeakMap<HTMLElement, () => void>();

  constructor(
    private code: string,
    private theme: "light" | "dark",
    private onOpenLightbox?: (svgMarkup: string) => void
  ) {
    super();
  }

  eq(other: MermaidBlockWidget): boolean {
    return other.code === this.code && other.theme === this.theme;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-lp-widget cm-lp-mermaid-block";
    const card = document.createElement("div");
    card.className = "cm-lp-card cm-lp-mermaid-card";
    card.textContent = "Mermaid...";
    wrapper.appendChild(card);

    const attachZoomButton = () => {
      if (!this.onOpenLightbox || !card.querySelector("svg")) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-lp-mermaid-zoom-btn";
      btn.textContent = "⤢";
      btn.title = t("preview.mermaidZoom");
      btn.setAttribute("aria-label", t("preview.mermaidZoom"));
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const svg = card.querySelector("svg");
        if (svg) this.onOpenLightbox?.(svg.outerHTML);
      });
      card.appendChild(btn);
    };

    let cancelled = false;
    const stopObserve = observeLazyMermaidRender(wrapper, () => {
      if (cancelled || !wrapper.isConnected) return;
      void renderMermaidCached(this.code, this.theme).then((html) => {
        if (!cancelled && wrapper.isConnected) {
          card.innerHTML = html;
          attachZoomButton();
          view.requestMeasure();
        }
      });
    });
    this.cleanups.set(wrapper, () => {
      cancelled = true;
      stopObserve();
    });

    wrapper.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement | null)?.closest(".cm-lp-mermaid-zoom-btn")) return;
      if (view.state.readOnly) return;
      e.preventDefault();
      cancelled = true;
      stopObserve();
      const pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return wrapper;
  }

  destroy(dom: HTMLElement): void {
    this.cleanups.get(dom)?.();
    this.cleanups.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    private rawSrc: string,
    private alt: string,
    private resolvedSrc: string,
    private onOpenLightbox: (src: string) => void,
    private width: string | null = null,
    private sourceFrom: number | null = null
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.rawSrc === this.rawSrc &&
      other.alt === this.alt &&
      other.resolvedSrc === this.resolvedSrc &&
      other.width === this.width &&
      other.sourceFrom === this.sourceFrom
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-lp-image-wrap";
    if (this.width) {
      wrap.style.width = /^\d+$/.test(this.width) ? `${this.width}px` : this.width;
    }
    const img = document.createElement("img");
    img.className = "cm-lp-image";
    img.src = this.resolvedSrc;
    img.alt = this.alt;
    img.title = this.alt || this.rawSrc;
    img.dataset.rawSrc = this.rawSrc;
    if (this.sourceFrom !== null) {
      img.dataset.imgFrom = String(this.sourceFrom);
    }
    if (this.width) {
      img.style.width = "100%";
    }
    img.addEventListener("load", () => {
      if (wrap.isConnected) {
        view.requestMeasure();
      }
    });
    img.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenLightbox(img.src);
    });
    const editBadge = document.createElement("button");
    editBadge.type = "button";
    editBadge.className = "cm-lp-image-edit";
    editBadge.textContent = "</>";
    editBadge.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(wrap);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    wrap.appendChild(img);
    wrap.appendChild(editBadge);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class EmbeddedImageDefWidget extends WidgetType {
  constructor(private id: string) {
    super();
  }

  eq(other: EmbeddedImageDefWidget): boolean {
    return other.id === this.id;
  }

  toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-lp-img-def";
    chip.textContent = t("lp.embeddedImageDef", { id: this.id });
    chip.addEventListener("mousedown", (e) => {
      if (view.state.readOnly) return;
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(chip), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return chip;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown";
  }
}

class TocBlockWidget extends WidgetType {
  private signature: string;

  constructor(private headings: ExtractedTocHeading[]) {
    super();
    this.signature = headings.map((h) => `${h.level}:${h.id}:${h.line}:${h.text}`).join("|");
  }

  eq(other: TocBlockWidget): boolean {
    return other.signature === this.signature;
  }

  toDOM(view: EditorView): HTMLElement {
    const nav = document.createElement("nav");
    nav.className = "cm-lp-widget lm-toc cm-lp-toc-block";

    const title = document.createElement("div");
    title.className = "lm-toc-title";
    title.textContent = t("toc.blockTitle");
    nav.appendChild(title);

    if (this.headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "lm-toc-empty";
      empty.textContent = t("toc.blockEmpty");
      nav.appendChild(empty);
    } else {
      const ul = document.createElement("ul");
      const minLevel = Math.min(...this.headings.map((h) => h.level));
      for (const h of this.headings) {
        const li = document.createElement("li");
        li.style.marginLeft = `${(h.level - minLevel) * 16}px`;
        const a = document.createElement("a");
        a.href = `#${h.id}`;
        a.textContent = h.text;
        a.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const lineNum = Math.max(1, Math.min(h.line, view.state.doc.lines));
          const lineObj = view.state.doc.line(lineNum);
          view.dispatch({
            selection: EditorSelection.cursor(lineObj.from),
            effects: EditorView.scrollIntoView(lineObj.from, { y: "start", yMargin: 40 }),
          });
          view.focus();
        });
        li.appendChild(a);
        ul.appendChild(li);
      }
      nav.appendChild(ul);
    }

    nav.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement | null)?.closest("a")) return;
      if (view.state.readOnly) return;
      e.preventDefault();
      const pos = Math.min(view.posAtDOM(nav), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return nav;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

interface BlockCacheState {
  blocks: MultiLineBlockCandidate[];
  refImages: Map<string, string>;
  mask: string;
  decorations: DecorationSet;
}

function extractRefImageDefinitions(doc: EditorView["state"]["doc"]): Map<string, string> {
  const map = new Map<string, string>();
  let fence: { ch: string; len: number } | null = null;
  for (let ln = 1; ln <= doc.lines; ln++) {
    const text = doc.line(ln).text;
    const trimmed = text.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) fence = { ch, len };
      else if (fence.ch === ch && len >= fence.len) fence = null;
      continue;
    }
    if (fence) continue;
    const defMatch = text.match(/^\[([^\]]+)\]:\s*(?:<([^>\s]+)>|(\S+))/);
    if (defMatch) {
      const id = defMatch[1].trim().toLowerCase();
      const url = defMatch[2] ?? defMatch[3] ?? "";
      if (id && url) map.set(id, url);
    }
  }
  return map;
}

function computeBlockMask(
  state: EditorView["state"],
  blocks: MultiLineBlockCandidate[],
  rawTableRange: { from: number; to: number } | null
): string {
  const isReadOnly = state.readOnly;
  return blocks
    .map((blk) => {
      if (blk.kind === "table") {
        const showRaw =
          !isReadOnly &&
          rawTableRange !== null &&
          rangesOverlap(rawTableRange.from, rawTableRange.to, blk.from, blk.to) &&
          selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
        return `T:${blk.from}:${blk.to}:${showRaw ? 1 : 0}`;
      }
      const hidden =
        !isReadOnly && selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
      return `${blk.kind[0]}:${blk.from}:${blk.to}:${hidden ? 1 : 0}`;
    })
    .join(",");
}

function buildBlockDecorationsFromBlocks(
  state: EditorView["state"],
  blocks: MultiLineBlockCandidate[],
  deps: LivePreviewDeps,
  rawTableRange: { from: number; to: number } | null
): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const theme = deps.getTheme();
  const isReadOnly = state.readOnly;
  let cachedHeadings: ExtractedTocHeading[] | null = null;

  for (const blk of blocks) {
    if (blk.kind === "table") {
      const showRaw =
        !isReadOnly &&
        rawTableRange !== null &&
        rangesOverlap(rawTableRange.from, rawTableRange.to, blk.from, blk.to) &&
        selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to);
      if (showRaw) continue;
      const startLineZero = state.doc.lineAt(blk.from).number - 1;
      decos.push(
        Decoration.replace({
          widget: new TableEditWidget(blk.raw, startLineZero, deps),
          block: true,
        }).range(blk.from, blk.to)
      );
      continue;
    }

    if (!isReadOnly && selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to)) {
      continue;
    }

    let widget: WidgetType;
    if (blk.kind === "mermaid") {
      widget = new MermaidBlockWidget(blk.raw, theme, deps.onOpenMermaidLightbox);
    } else if (blk.kind === "math") {
      widget = new MathWidget(blk.raw, true);
    } else if (blk.kind === "frontmatter") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-frontmatter-block", deps);
    } else if (blk.kind === "code") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-code-block", deps);
    } else if (blk.kind === "details") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-details-block", deps);
    } else if (blk.kind === "toc") {
      cachedHeadings ??= extractTocHeadings(state.doc.toString());
      widget = new TocBlockWidget(cachedHeadings);
    } else {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-alert-block", deps);
    }

    decos.push(Decoration.replace({ widget, block: true }).range(blk.from, blk.to));
  }

  return Decoration.set(decos, true);
}

function buildBlockCache(state: EditorView["state"], deps: LivePreviewDeps): BlockCacheState {
  const blocks = findMultiLineBlocks(state);
  const refImages = extractRefImageDefinitions(state.doc);
  const rawTableRange = state.field(rawSourceTablePosField, false) ?? null;
  return {
    blocks,
    refImages,
    mask: computeBlockMask(state, blocks, rawTableRange),
    decorations: buildBlockDecorationsFromBlocks(state, blocks, deps, rawTableRange),
  };
}

function buildViewportInlineDecorations(
  view: EditorView,
  blockState: BlockCacheState,
  deps: LivePreviewDeps
): DecorationSet {
  const blockDecos = blockState.decorations;
  const refImages = blockState.refImages;
  const state = view.state;
  const doc = state.doc;
  const sel = state.selection;
  const isReadOnly = state.readOnly;
  const isRangeRevealed = (from: number, to: number) =>
    !isReadOnly && selectionOverlapsRange(sel, from, to);
  const isLinesRevealed = (from: number, to: number) =>
    !isReadOnly && selectionOverlapsLines(sel, doc, from, to);
  const docPath = deps.getDocPath();
  const decos: Range<Decoration>[] = [];
  const replacedRanges: Array<{ from: number; to: number }> = [];
  const codeSpans: Array<{ from: number; to: number }> = [];

  // Record block replacement ranges in the viewport only so inline logic scales with visible lines.
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    blockDecos.between(vFrom, vTo, (from, to) => {
      replacedRanges.push({ from, to });
    });
  }

  const addReplace = (from: number, to: number, deco: Decoration) => {
    if (from >= to) return;
    if (replacedRanges.some((r) => strictRangesOverlap(r.from, r.to, from, to))) return;
    replacedRanges.push({ from, to });
    decos.push(deco.range(from, to));
  };

  const maxVisibleEnd = view.visibleRanges.reduce((max, r) => Math.max(max, r.to), 0);
  const tree = ensureSyntaxTree(state, maxVisibleEnd, 50) ?? syntaxTree(state);

  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    // 1. Collect FencedCode line styling + Lezer syntax tree decorations
    tree.iterate({
      from: vFrom,
      to: vTo,
      enter(node) {
        if (replacedRanges.some((r) => r.from <= node.from && r.to >= node.to)) {
          return false;
        }

        if (node.name === "FencedCode") {
          const startLine = doc.lineAt(node.from);
          const endLine = doc.lineAt(node.to);
          addProtectedSpan(codeSpans, node.from, node.to);
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            const lineObj = doc.line(ln);
            const cls =
              ln === startLine.number
                ? "cm-lp-codeblock-line cm-lp-codeblock-start"
                : ln === endLine.number
                  ? "cm-lp-codeblock-line cm-lp-codeblock-end"
                  : "cm-lp-codeblock-line";
            decos.push(Decoration.line({ class: cls }).range(lineObj.from));
          }
          return false;
        }

        if (node.name === "InlineCode") {
          addProtectedSpan(codeSpans, node.from, node.to);
          decos.push(Decoration.mark({ class: "cm-lp-inline-code" }).range(node.from, node.to));
          if (!isRangeRevealed(node.from, node.to)) {
            const raw = doc.sliceString(node.from, node.to);
            const openLen = raw.match(/^`+/)?.[0].length ?? 0;
            const closeLen = raw.match(/`+$/)?.[0].length ?? 0;
            if (openLen > 0 && closeLen > 0 && node.from + openLen < node.to - closeLen) {
              addReplace(node.from, node.from + openLen, Decoration.replace({}));
              addReplace(node.to - closeLen, node.to, Decoration.replace({}));
            }
          }
          return false;
        }

        if (node.name.startsWith("ATXHeading")) {
          const level = parseInt(node.name.slice("ATXHeading".length), 10);
          if (level >= 1 && level <= 6) {
            const line = doc.lineAt(node.from);
            decos.push(Decoration.line({ class: `cm-lp-h cm-lp-h${level}` }).range(line.from));
            const existingFold = findFoldRangeOnLine(state, line.from, line.to);
            if (existingFold || foldable(state, line.from, line.to)) {
              decos.push(
                Decoration.widget({
                  widget: new HeadingFoldWidget(line.from, existingFold !== null),
                  side: -1,
                }).range(line.from)
              );
            }
          }
        } else if (node.name === "HeaderMark") {
          const line = doc.lineAt(node.from);
          if (!isLinesRevealed(line.from, line.to)) {
            const hideTo = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            addReplace(node.from, hideTo, Decoration.replace({}));
          }
        } else if (node.name === "StrongEmphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-strong" }).range(node.from, node.to));
          if (!isRangeRevealed(node.from, node.to)) {
            addReplace(node.from, node.from + 2, Decoration.replace({}));
            addReplace(node.to - 2, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Emphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-em" }).range(node.from, node.to));
          if (!isRangeRevealed(node.from, node.to)) {
            addReplace(node.from, node.from + 1, Decoration.replace({}));
            addReplace(node.to - 1, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Strikethrough") {
          decos.push(Decoration.mark({ class: "cm-lp-strike" }).range(node.from, node.to));
          if (!isRangeRevealed(node.from, node.to)) {
            addReplace(node.from, node.from + 2, Decoration.replace({}));
            addReplace(node.to - 2, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Blockquote") {
          const startLine = doc.lineAt(node.from);
          const endLine = doc.lineAt(node.to);
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            decos.push(Decoration.line({ class: "cm-lp-quote-line" }).range(doc.line(ln).from));
          }
        } else if (node.name === "QuoteMark") {
          const line = doc.lineAt(node.from);
          if (!isLinesRevealed(line.from, line.to)) {
            const hideTo = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            addReplace(node.from, hideTo, Decoration.replace({}));
          }
        } else if (node.name === "ListMark") {
          const line = doc.lineAt(node.from);
          const markText = doc.sliceString(node.from, node.to);
          const isBullet = markText === "-" || markText === "*" || markText === "+";
          const afterMark = doc.sliceString(node.to, Math.min(doc.length, node.to + 6));
          const isTaskLine = /^ \[[ xX]\](?: |$)/.test(afterMark);
          if (isBullet && isTaskLine) {
            if (!isLinesRevealed(line.from, line.to)) {
              addReplace(node.from, node.to + 1, Decoration.replace({}));
            }
          } else if (isBullet && !isLinesRevealed(line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          }
        } else if (node.name === "TaskMarker") {
          if (!isRangeRevealed(node.from, node.to)) {
            const markerText = doc.sliceString(node.from, node.to);
            const checked = /\[[xX]\]/.test(markerText);
            const lineZero = doc.lineAt(node.from).number - 1;
            addReplace(
              node.from,
              node.to,
              Decoration.replace({
                widget: new TaskCheckboxWidget(checked, lineZero, isReadOnly, deps.onToggleTaskAtLine),
              })
            );
          }
        } else if (node.name === "HorizontalRule") {
          const line = doc.lineAt(node.from);
          if (!isLinesRevealed(line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
          }
        } else if (node.name === "Link") {
          const raw = doc.sliceString(node.from, node.to);
          const m = !raw.includes("\n")
            ? raw.match(/^\[([^\]]+)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)$/)
            : null;
          if (m) {
            decos.push(Decoration.mark({ class: "cm-lp-link" }).range(node.from, node.to));
            addProtectedSpan(codeSpans, node.from + 1 + m[1].length, node.to);
            if (!isRangeRevealed(node.from, node.to)) {
              const labelLen = m[1].length;
              addReplace(node.from, node.from + 1, Decoration.replace({}));
              addReplace(node.from + 1 + labelLen, node.to, Decoration.replace({}));
            }
          }
          return false;
        } else if (node.name === "URL") {
          addProtectedSpan(codeSpans, node.from, node.to);
          return false;
        } else if (node.name === "Image") {
          if (!isRangeRevealed(node.from, node.to)) {
            const raw = doc.sliceString(node.from, node.to);
            const inlineMatch = !raw.includes("\n")
              ? raw.match(/^!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)$/)
              : null;
            if (inlineMatch) {
              const rawSrc = inlineMatch[2] ?? inlineMatch[3] ?? "";
              const resolved = resolveMarkdownImageSrc(rawSrc, docPath);
              addReplace(
                node.from,
                node.to,
                Decoration.replace({
                  widget: new ImageWidget(
                    rawSrc,
                    inlineMatch[1],
                    resolved,
                    deps.onOpenImageLightbox,
                    null,
                    node.from
                  ),
                })
              );
            } else {
              const refMatch = !raw.includes("\n")
                ? raw.match(/^!\[([^\]]*)\]\[([^\]]*)\]$/)
                : null;
              if (refMatch) {
                const refKey = (refMatch[2] || refMatch[1]).trim().toLowerCase();
                const refUrl = refImages.get(refKey);
                if (refUrl) {
                  const resolved = resolveMarkdownImageSrc(refUrl, docPath);
                  addReplace(
                    node.from,
                    node.to,
                    Decoration.replace({
                      widget: new ImageWidget(refUrl, refMatch[1], resolved, deps.onOpenImageLightbox),
                    })
                  );
                }
              }
            }
          }
          return false;
        }
        return true;
      },
    });

    // 2. Scan visible lines for LiteMark extensions (==mark==, ^sup^, ~sub~, $math$, [^fn])
    const startLn = doc.lineAt(vFrom).number;
    const endLn = doc.lineAt(vTo).number;
    for (let ln = startLn; ln <= endLn; ln++) {
      const line = doc.line(ln);
      if (isInsideSpans(replacedRanges, line.from, line.to)) continue;

      const fnDefMatch = line.text.match(/^(\[\^([^\s\]]+)\]):/);
      if (fnDefMatch) {
        decos.push(Decoration.line({ class: "cm-lp-footnote-def" }).range(line.from));
        if (!isLinesRevealed(line.from, line.to)) {
          addReplace(
            line.from,
            line.from + fnDefMatch[1].length,
            Decoration.replace({ widget: new FootnoteDefWidget(fnDefMatch[2]) })
          );
        }
      }

      const imgDefMatch = line.text.match(/^\[([^\]]+)\]:\s*data:image\//i);
      if (imgDefMatch && !isLinesRevealed(line.from, line.to)) {
        addReplace(
          line.from,
          line.to,
          Decoration.replace({ widget: new EmbeddedImageDefWidget(imgDefMatch[1]) })
        );
        continue;
      }

      const lineCodeSpans = codeSpans.filter((s) => rangesOverlap(s.from, s.to, line.from, line.to));
      const extMatches = findInlineExtMatches(line.text, line.from, lineCodeSpans);

      for (const em of extMatches) {
        if (em.kind === "htmlImg") {
          if (!isRangeRevealed(em.from, em.to)) {
            const parsed = parseInlineHtmlImgTag(em.inner);
            if (parsed) {
              const resolved = resolveMarkdownImageSrc(parsed.src, docPath);
              addReplace(
                em.from,
                em.to,
                Decoration.replace({
                  widget: new ImageWidget(
                    parsed.src,
                    parsed.alt,
                    resolved,
                    deps.onOpenImageLightbox,
                    parsed.width,
                    em.from
                  ),
                })
              );
            }
          }
          continue;
        }

        if (em.kind === "tag") {
          decos.push(Decoration.mark({ class: "cm-lp-tag" }).range(em.from, em.to));
          continue;
        }

        if (em.kind === "math") {
          if (!isRangeRevealed(em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new MathWidget(em.inner, false) })
            );
          }
          continue;
        }

        if (em.kind === "footnoteRef") {
          if (!isRangeRevealed(em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new FootnoteRefWidget(em.inner) })
            );
          }
          continue;
        }

        if (em.kind === "emoji") {
          if (!isRangeRevealed(em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({
                widget: new EmojiWidget(em.inner, doc.sliceString(em.from, em.to)),
              })
            );
          }
          continue;
        }

        if (em.kind === "wikiLink") {
          decos.push(Decoration.mark({ class: "cm-lp-link cm-lp-wiki-link" }).range(em.from, em.to));
          if (!isRangeRevealed(em.from, em.to)) {
            const pipeIdx = em.inner.indexOf("|");
            const prefixEnd = pipeIdx >= 0 ? em.from + 2 + pipeIdx + 1 : em.from + 2;
            if (prefixEnd < em.to - 2) {
              addReplace(em.from, prefixEnd, Decoration.replace({}));
              addReplace(em.to - 2, em.to, Decoration.replace({}));
            }
          }
          continue;
        }

        const cls =
          em.kind === "highlight"
            ? "cm-lp-highlight"
            : em.kind === "sup"
              ? "cm-lp-sup"
              : "cm-lp-sub";
        decos.push(Decoration.mark({ class: cls }).range(em.from, em.to));
        if (!isRangeRevealed(em.from, em.to)) {
          addReplace(em.from, em.from + em.markLen, Decoration.replace({}));
          addReplace(em.to - em.markLen, em.to, Decoration.replace({}));
        }
      }
    }
  }

  return Decoration.set(decos, true);
}

// Only trigger full multi-line block re-scan when an edited line looks like a block marker
// (fence, math, table pipe, blockquote/alert, details tag, TOC, ref-image def, or frontmatter/HR).
const BLOCK_TRIGGER_LINE_RE =
  /^\s*(?:`{3}|~{3}|\$\$|\||>|\[[^\]]+\]:|<\/?details|\[\[?toc\]\]?|---)|\|/i;

/**
 * Check whether an ordinary single-line edit stays outside all cached multi-line blocks
 * and cannot open/close a fence, table, math block, alert, details, TOC, or ref-image definition.
 */
export function canReuseBlockCacheOnChange(
  prev: BlockCacheState,
  tr: {
    startState: EditorView["state"];
    state: EditorView["state"];
    changes: Transaction["changes"];
  }
): boolean {
  const startDoc = tr.startState.doc;
  const nextDoc = tr.state.doc;
  const hasTocBlock = prev.blocks.some((b) => b.kind === "toc");
  let reusable = true;

  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    if (!reusable) return;
    if (inserted.lines > 1) {
      reusable = false;
      return;
    }
    const startLineA = startDoc.lineAt(fromA);
    const endLineA = startDoc.lineAt(toA);
    if (startLineA.number !== endLineA.number || startLineA.number <= 1) {
      reusable = false;
      return;
    }
    for (const blk of prev.blocks) {
      if (rangesOverlap(Math.max(0, startLineA.from - 1), startLineA.to + 1, blk.from, blk.to)) {
        reusable = false;
        return;
      }
    }
    const lineB = nextDoc.lineAt(fromB);
    if (lineB.number !== nextDoc.lineAt(toB).number) {
      reusable = false;
      return;
    }
    if (
      BLOCK_TRIGGER_LINE_RE.test(startLineA.text) ||
      BLOCK_TRIGGER_LINE_RE.test(lineB.text) ||
      (hasTocBlock && (startLineA.text.trimStart().startsWith("#") || lineB.text.trimStart().startsWith("#")))
    ) {
      reusable = false;
    }
  });

  return reusable;
}

function mapBlockCacheState(
  prev: BlockCacheState,
  state: EditorView["state"],
  changes: Transaction["changes"],
  deps: LivePreviewDeps
): BlockCacheState {
  const blocks = prev.blocks.map((b) => ({
    ...b,
    from: changes.mapPos(b.from, 1),
    to: changes.mapPos(b.to, -1),
  }));
  const rawTableRange = state.field(rawSourceTablePosField, false) ?? null;
  const nextMask = computeBlockMask(state, blocks, rawTableRange);
  const visibilityChanged =
    prev.blocks.length === blocks.length &&
    prev.mask
      .split(",")
      .map((s) => s.slice(-1))
      .join("") !==
      nextMask
        .split(",")
        .map((s) => s.slice(-1))
        .join("");
  return {
    blocks,
    refImages: prev.refImages,
    mask: nextMask,
    decorations: visibilityChanged
      ? buildBlockDecorationsFromBlocks(state, blocks, deps, rawTableRange)
      : prev.decorations.map(changes),
  };
}

/**
 * Create the CodeMirror 6 Live Preview extension bundle for LiteMark's WYSIWYG mode.
 */
export function createLivePreviewExtension(deps: LivePreviewDeps): Extension {
  const blockField = StateField.define<BlockCacheState>({
    create(state) {
      return buildBlockCache(state, deps);
    },
    update(prev, tr) {
      if (tr.isUserEvent("input.type.compose")) {
        return mapBlockCacheState(prev, tr.state, tr.changes, deps);
      }
      const hasRefresh = tr.effects.some((e) => e.is(refreshLivePreviewEffect));
      const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
      if (tr.docChanged) {
        if (!hasRefresh && canReuseBlockCacheOnChange(prev, tr)) {
          return mapBlockCacheState(prev, tr.state, tr.changes, deps);
        }
        return buildBlockCache(tr.state, deps);
      }
      if (hasRefresh || treeChanged) {
        return buildBlockCache(tr.state, deps);
      }
      const hasRawToggle = tr.effects.some((e) => e.is(toggleTableRawSourceEffect));
      const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
      if (tr.selection || hasRawToggle || readOnlyChanged) {
        const rawTableRange = tr.state.field(rawSourceTablePosField, false) ?? null;
        const nextMask = computeBlockMask(tr.state, prev.blocks, rawTableRange);
        if (nextMask === prev.mask && !readOnlyChanged) {
          return prev;
        }
        return {
          blocks: prev.blocks,
          refImages: prev.refImages,
          mask: nextMask,
          decorations: buildBlockDecorationsFromBlocks(tr.state, prev.blocks, deps, rawTableRange),
        };
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });

  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private wasComposing = false;
      constructor(view: EditorView) {
        this.decorations = buildViewportInlineDecorations(
          view,
          view.state.field(blockField),
          deps
        );
      }
      update(update: ViewUpdate) {
        if (update.view.composing) {
          this.wasComposing = true;
          if (update.docChanged) {
            this.decorations = this.decorations.map(update.changes);
          }
          return;
        }
        if (
          this.wasComposing ||
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.geometryChanged ||
          update.startState.readOnly !== update.state.readOnly ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.transactions.some((tr) =>
            tr.effects.some(
              (e) =>
                e.is(refreshLivePreviewEffect) ||
                e.is(foldEffect) ||
                e.is(unfoldEffect)
            )
          )
        ) {
          this.wasComposing = false;
          this.decorations = buildViewportInlineDecorations(
            update.view,
            update.view.state.field(blockField),
            deps
          );
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(event, view) {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(".cm-lp-link")) return false;
          if (!event.ctrlKey && !event.metaKey) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const linkRegex = /\[[^\]]+\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g;
          let m: RegExpExecArray | null;
          while ((m = linkRegex.exec(line.text)) !== null) {
            const from = line.from + m.index;
            const to = from + m[0].length;
            if (pos >= from && pos <= to) {
              event.preventDefault();
              deps.onOpenLink(m[1] ?? m[2] ?? "");
              return true;
            }
          }
          const wikiRegex = /\[\[([^\]\n]+)\]\]/g;
          while ((m = wikiRegex.exec(line.text)) !== null) {
            const from = line.from + m.index;
            const to = from + m[0].length;
            if (pos >= from && pos <= to) {
              const rawTarget = m[1].split("|")[0].trim();
              if (rawTarget) {
                event.preventDefault();
                deps.onOpenLink(`[[${rawTarget}]]`);
                return true;
              }
            }
          }
          return false;
        },
      },
    }
  );

  return [rawSourceTablePosField, blockField, inlinePlugin];
}
