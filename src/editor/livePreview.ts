import { syntaxTree } from "@codemirror/language";
import { EditorSelection, Extension, Range, StateEffect, StateField } from "@codemirror/state";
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
import { renderMarkdownToSafeHtml } from "../preview/markdownEngine";
import { renderMermaidCached, resolveMarkdownImageSrc } from "../preview/previewRenderer";

export interface LivePreviewDeps {
  getDocPath: () => string | null;
  getTheme: () => "light" | "dark";
  onToggleTaskAtLine: (lineZeroBased: number, checked: boolean) => void;
  onOpenLink: (href: string) => void;
  onOpenImageLightbox: (src: string) => void;
}

export interface MultiLineBlockCandidate {
  from: number;
  to: number;
  kind: "frontmatter" | "mermaid" | "math" | "table" | "alert" | "code";
  raw: string;
}

export interface InlineExtMatch {
  from: number;
  to: number;
  markLen: number;
  kind: "highlight" | "sup" | "sub" | "math" | "footnoteRef" | "emoji";
  inner: string;
}

export const refreshLivePreviewEffect = StateEffect.define<void>();

/** Inclusive overlap test so placing the cursor on a delimiter edge reveals source marks. */
export function rangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom <= bTo && bFrom <= aTo;
}

function strictRangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom < bTo && bFrom < aTo;
}

export function selectionOverlapsRange(
  selection: EditorSelection,
  from: number,
  to: number
): boolean {
  for (const r of selection.ranges) {
    if (rangesOverlap(r.from, r.to, from, to)) return true;
  }
  return false;
}

export function selectionOverlapsLines(
  selection: EditorSelection,
  doc: EditorView["state"]["doc"],
  from: number,
  to: number
): boolean {
  const startLine = doc.lineAt(Math.max(0, from)).number;
  const endLine = doc.lineAt(Math.min(doc.length, Math.max(from, to))).number;
  for (const r of selection.ranges) {
    const selStartLine = doc.lineAt(r.from).number;
    const selEndLine = doc.lineAt(r.to).number;
    if (selStartLine <= endLine && selEndLine >= startLine) {
      return true;
    }
  }
  return false;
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

  // 2. Display math blocks $$...$$
  const mathRegex = /^[ \t]*\$\$[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\$\$[ \t]*(?=\r?\n|$)/gm;
  let m: RegExpExecArray | null;
  while ((m = mathRegex.exec(text)) !== null) {
    pushCandidate({
      from: m.index,
      to: m.index + m[0].length,
      kind: "math",
      raw: m[1],
    });
  }

  // 3. Syntax tree blocks: FencedCode (mermaid / math), Table, GitHub Alerts
  const tree = syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (isInsideSpans(occupied, node.from, node.to)) return false;

      if (node.name === "FencedCode") {
        const startLine = doc.lineAt(node.from);
        const endLine = doc.lineAt(node.to);
        const info = startLine.text.replace(/^[ \t]*[`~]{3,}/, "").trim();
        const lang = info.split(/\s+/)[0]?.toLowerCase() ?? "";
        if (lang === "mermaid" || lang === "math" || lang === "katex") {
          const innerFrom = Math.min(startLine.to + 1, endLine.from);
          const innerTo = Math.max(innerFrom, endLine.from - (endLine.text.match(/^[ \t]*[`~]{3,}/) ? 1 : 0));
          const innerLines: string[] = [];
          for (let ln = startLine.number + 1; ln < endLine.number; ln++) {
            innerLines.push(doc.line(ln).text);
          }
          // If closing fence is missing on last line, include last line
          if (!/^[ \t]*[`~]{3,}[ \t]*$/.test(endLine.text) && endLine.number > startLine.number) {
            innerLines.push(endLine.text);
          }
          void innerFrom;
          void innerTo;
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
        pushCandidate({
          from: startLine.from,
          to: endLine.to,
          kind: "table",
          raw: doc.sliceString(startLine.from, endLine.to),
        });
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
    private onToggle: (lineZeroBased: number, checked: boolean) => void
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.lineZeroBased === this.lineZeroBased;
  }

  toDOM(): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-lp-task-checkbox";
    input.checked = this.checked;
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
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
    private expandFrontMatter = false
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return (
      other.markdownRaw === this.markdownRaw &&
      other.className === this.className &&
      other.expandFrontMatter === this.expandFrontMatter
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = `cm-lp-widget markdown-body ${this.className}`;
    wrapper.innerHTML = renderMarkdownToSafeHtml(this.markdownRaw);
    if (this.expandFrontMatter) {
      wrapper.querySelectorAll("details.lm-frontmatter").forEach((el) => {
        el.setAttribute("open", "");
      });
    }
    wrapper.querySelectorAll("details.lm-frontmatter").forEach((el) => {
      el.addEventListener("toggle", () => {
        if (wrapper.isConnected) view.requestMeasure();
      });
    });
    wrapper.addEventListener("mousedown", (e) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest("summary")) return;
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
      e.preventDefault();
      let pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      const clickedTr = targetEl?.closest("tr");
      if (clickedTr && this.className === "cm-lp-table-block") {
        const allRows = Array.from(wrapper.querySelectorAll("tr"));
        const rowIndex = allRows.indexOf(clickedTr);
        if (rowIndex > 0) {
          const baseLine = view.state.doc.lineAt(pos).number;
          // Skip markdown separator line (index 1 in raw source) for tbody rows
          const targetLineNum = Math.min(view.state.doc.lines, baseLine + rowIndex + 1);
          pos = view.state.doc.line(targetLineNum).from;
        }
      } else if (this.className === "cm-lp-code-block") {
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
  constructor(
    private code: string,
    private theme: "light" | "dark"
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

    let cancelled = false;
    void renderMermaidCached(this.code, this.theme).then((html) => {
      if (!cancelled && wrapper.isConnected) {
        card.innerHTML = html;
        view.requestMeasure();
      }
    });
    wrapper.addEventListener("mousedown", (e) => {
      e.preventDefault();
      cancelled = true;
      const pos = Math.min(view.posAtDOM(wrapper), view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    });
    return wrapper;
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
    private onOpenLightbox: (src: string) => void
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.rawSrc === this.rawSrc &&
      other.alt === this.alt &&
      other.resolvedSrc === this.resolvedSrc
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-lp-image-wrap";
    const img = document.createElement("img");
    img.className = "cm-lp-image";
    img.src = this.resolvedSrc;
    img.alt = this.alt;
    img.title = this.alt || this.rawSrc;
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

function buildBlockDecorations(
  state: EditorView["state"],
  deps: LivePreviewDeps
): DecorationSet {
  const blocks = findMultiLineBlocks(state);
  const decos: Range<Decoration>[] = [];
  const theme = deps.getTheme();

  for (const blk of blocks) {
    if (selectionOverlapsLines(state.selection, state.doc, blk.from, blk.to)) {
      continue;
    }

    let widget: WidgetType;
    if (blk.kind === "mermaid") {
      widget = new MermaidBlockWidget(blk.raw, theme);
    } else if (blk.kind === "math") {
      widget = new MathWidget(blk.raw, true);
    } else if (blk.kind === "frontmatter") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-frontmatter-block", false);
    } else if (blk.kind === "table") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-table-block");
    } else if (blk.kind === "code") {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-code-block");
    } else {
      widget = new HtmlBlockWidget(blk.raw, "cm-lp-alert-block");
    }

    decos.push(Decoration.replace({ widget, block: true }).range(blk.from, blk.to));
  }

  return Decoration.set(decos, true);
}

function buildViewportInlineDecorations(
  view: EditorView,
  blockDecos: DecorationSet,
  deps: LivePreviewDeps
): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const sel = state.selection;
  const docPath = deps.getDocPath();
  const decos: Range<Decoration>[] = [];
  const replacedRanges: Array<{ from: number; to: number }> = [];
  const codeSpans: Array<{ from: number; to: number }> = [];

  // Record block replacement ranges so inline logic skips already-replaced blocks
  blockDecos.between(0, doc.length, (from, to) => {
    replacedRanges.push({ from, to });
  });

  const addReplace = (from: number, to: number, deco: Decoration) => {
    if (from >= to) return;
    if (replacedRanges.some((r) => strictRangesOverlap(r.from, r.to, from, to))) return;
    replacedRanges.push({ from, to });
    decos.push(deco.range(from, to));
  };

  const tree = syntaxTree(state);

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
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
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
          }
        } else if (node.name === "HeaderMark") {
          const line = doc.lineAt(node.from);
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
            const hideTo = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            addReplace(node.from, hideTo, Decoration.replace({}));
          }
        } else if (node.name === "StrongEmphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-strong" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            addReplace(node.from, node.from + 2, Decoration.replace({}));
            addReplace(node.to - 2, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Emphasis") {
          decos.push(Decoration.mark({ class: "cm-lp-em" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            addReplace(node.from, node.from + 1, Decoration.replace({}));
            addReplace(node.to - 1, node.to, Decoration.replace({}));
          }
        } else if (node.name === "Strikethrough") {
          decos.push(Decoration.mark({ class: "cm-lp-strike" }).range(node.from, node.to));
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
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
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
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
            if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
              addReplace(node.from, node.to + 1, Decoration.replace({}));
            }
          } else if (isBullet && !selectionOverlapsLines(sel, doc, line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          }
        } else if (node.name === "TaskMarker") {
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            const markerText = doc.sliceString(node.from, node.to);
            const checked = /\[[xX]\]/.test(markerText);
            const lineZero = doc.lineAt(node.from).number - 1;
            addReplace(
              node.from,
              node.to,
              Decoration.replace({
                widget: new TaskCheckboxWidget(checked, lineZero, deps.onToggleTaskAtLine),
              })
            );
          }
        } else if (node.name === "HorizontalRule") {
          const line = doc.lineAt(node.from);
          if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
            addReplace(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
          }
        } else if (node.name === "Link") {
          const raw = doc.sliceString(node.from, node.to);
          const m = !raw.includes("\n") ? raw.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/) : null;
          if (m) {
            decos.push(Decoration.mark({ class: "cm-lp-link" }).range(node.from, node.to));
            addProtectedSpan(codeSpans, node.from + 1 + m[1].length, node.to);
            if (!selectionOverlapsRange(sel, node.from, node.to)) {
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
          if (!selectionOverlapsRange(sel, node.from, node.to)) {
            const raw = doc.sliceString(node.from, node.to);
            const m = !raw.includes("\n") ? raw.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/) : null;
            if (m) {
              const resolved = resolveMarkdownImageSrc(m[2], docPath);
              addReplace(
                node.from,
                node.to,
                Decoration.replace({
                  widget: new ImageWidget(m[2], m[1], resolved, deps.onOpenImageLightbox),
                })
              );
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
        if (!selectionOverlapsLines(sel, doc, line.from, line.to)) {
          addReplace(
            line.from,
            line.from + fnDefMatch[1].length,
            Decoration.replace({ widget: new FootnoteDefWidget(fnDefMatch[2]) })
          );
        }
      }

      const lineCodeSpans = codeSpans.filter((s) => rangesOverlap(s.from, s.to, line.from, line.to));
      const extMatches = findInlineExtMatches(line.text, line.from, lineCodeSpans);

      for (const em of extMatches) {
        if (em.kind === "math") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new MathWidget(em.inner, false) })
            );
          }
          continue;
        }

        if (em.kind === "footnoteRef") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
            addReplace(
              em.from,
              em.to,
              Decoration.replace({ widget: new FootnoteRefWidget(em.inner) })
            );
          }
          continue;
        }

        if (em.kind === "emoji") {
          if (!selectionOverlapsRange(sel, em.from, em.to)) {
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

        const cls =
          em.kind === "highlight"
            ? "cm-lp-highlight"
            : em.kind === "sup"
              ? "cm-lp-sup"
              : "cm-lp-sub";
        decos.push(Decoration.mark({ class: cls }).range(em.from, em.to));
        if (!selectionOverlapsRange(sel, em.from, em.to)) {
          addReplace(em.from, em.from + em.markLen, Decoration.replace({}));
          addReplace(em.to - em.markLen, em.to, Decoration.replace({}));
        }
      }
    }
  }

  return Decoration.set(decos, true);
}

/**
 * Create the CodeMirror 6 Live Preview extension bundle for LiteMark's WYSIWYG mode.
 */
export function createLivePreviewExtension(deps: LivePreviewDeps): Extension {
  const blockField = StateField.define<DecorationSet>({
    create(state) {
      return buildBlockDecorations(state, deps);
    },
    update(prev, tr) {
      if (tr.isUserEvent("input.type.compose")) {
        return prev.map(tr.changes);
      }
      if (
        tr.docChanged ||
        tr.selection ||
        tr.effects.some((e) => e.is(refreshLivePreviewEffect))
      ) {
        return buildBlockDecorations(tr.state, deps);
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private wasComposing = false;
      constructor(view: EditorView) {
        this.decorations = buildViewportInlineDecorations(view, view.state.field(blockField), deps);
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
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(refreshLivePreviewEffect))
          )
        ) {
          this.wasComposing = false;
          this.decorations = buildViewportInlineDecorations(
            update.view,
            update.state.field(blockField),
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
          const linkRegex = /\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
          let m: RegExpExecArray | null;
          while ((m = linkRegex.exec(line.text)) !== null) {
            const from = line.from + m.index;
            const to = from + m[0].length;
            if (pos >= from && pos <= to) {
              event.preventDefault();
              deps.onOpenLink(m[1]);
              return true;
            }
          }
          return false;
        },
      },
    }
  );

  return [blockField, inlinePlugin];
}
