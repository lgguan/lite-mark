import {
  copyLineDown,
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  HighlightStyle,
  bracketMatching,
  defaultHighlightStyle,
  foldAll,
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
  syntaxTree,
  toggleFold,
  unfoldAll,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
  selectNextOccurrence,
} from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Extension, Prec } from "@codemirror/state";
import {
  EditorView,
  KeyBinding,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { t } from "../i18n";
import { toCodeMirrorKey } from "../state/settingsStore";
import { CommandItem, getSlashCommands } from "../ui/commandPalette";
import {
  DiffLineKind,
  createDiffHighlightExtension,
  setDiffLinesEffect,
} from "./diffHighlight";
import { convertClipboardHtmlToMarkdown } from "./htmlToMarkdown";
import {
  createLivePreviewExtension,
  refreshLivePreviewEffect,
} from "./livePreview";
import { createSublimeSearchPanel } from "./searchPanel";
import {
  handleSmartEnter,
  insertCodeBlockCommand,
  insertLinkCommand,
  setHeadingLevel,
  toggleInlineWrap,
  toggleLinePrefixMode,
} from "./markdownCommands";
import { markdownFoldService } from "./markdownFold";
import { parseTableAtLine } from "./tableCommands";

const lightEditorTheme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" },
    ".cm-gutters": {
      backgroundColor: "var(--bg-elevated)",
      color: "var(--text-muted)",
      borderRight: "1px solid var(--border-light)",
    },
    ".cm-activeLine": { backgroundColor: "rgba(148, 163, 184, 0.12)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)" },
    ".cm-cursor": { borderLeftColor: "var(--text-primary)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(2, 132, 199, 0.28) !important",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(234, 179, 8, 0.18)",
      outline: "1px solid rgba(202, 138, 4, 0.35)",
    },
  },
  { dark: false }
);

const darkEditorTheme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--bg-surface)", color: "var(--text-primary)" },
    ".cm-gutters": {
      backgroundColor: "var(--bg-elevated)",
      color: "var(--text-muted)",
      borderRight: "1px solid var(--border)",
    },
    ".cm-activeLine": { backgroundColor: "rgba(255, 255, 255, 0.04)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--bg-hover)" },
    ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(56, 139, 253, 0.48) !important",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(210, 153, 34, 0.16)",
      outline: "1px solid rgba(210, 153, 34, 0.35)",
    },
  },
  { dark: true }
);

const darkHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, color: "var(--accent-hover)", fontWeight: "bold" },
  { tag: tags.strong, fontWeight: "bold", color: "#ffa657" },
  { tag: tags.emphasis, fontStyle: "italic", color: "#d2a8ff" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--accent-hover)" },
  { tag: tags.monospace, color: "#a5d6ff" },
  { tag: tags.quote, color: "var(--text-secondary)", fontStyle: "italic" },
  { tag: tags.keyword, color: "#ff7b72" },
  { tag: tags.string, color: "#a5d6ff" },
  { tag: tags.comment, color: "var(--text-muted)" },
]);

export interface FloatingSelectionInfo {
  left: number;
  top: number;
  bottom: number;
  hasSelection: boolean;
  inTable: boolean;
}

export interface WikiCompletionCandidate {
  label: string;
  detail?: string;
  insertText: string;
}

export interface EditorManagerCallbacks {
  onDocChanged: (state: EditorState, text: string) => void;
  onCursorChanged: (line: number, col: number, selChars?: number, selLines?: number) => void;
  onPasteImage: (fileName: string, dataUrl: string) => void;
  onFloatingToolbarRequest: (info: FloatingSelectionInfo | null) => void;
  onOpenLink?: (href: string) => void;
  onOpenImageLightbox?: (src: string) => void;
  onOpenMermaidLightbox?: (svgMarkup: string) => void;
  onExecuteCommand?: (cmdId: string) => void;
  onCopyTable?: (tableMd: string) => Promise<boolean> | boolean | void;
  getWikiLinkCandidates?: (query: string) => WikiCompletionCandidate[];
}

export function matchLineStartSlash(
  lineText: string,
  cursorInLine: number
): { slashStart: number; query: string } | null {
  if (cursorInLine !== lineText.length) return null;
  const m = lineText.match(/^(\s*)\/([^\s/]*)$/);
  if (!m) return null;
  return { slashStart: m[1].length, query: m[2] };
}

export function matchInlineWikiTrigger(
  lineText: string,
  cursorInLine: number
): { wikiStart: number; query: string } | null {
  const before = lineText.slice(0, cursorInLine);
  const openIdx = before.lastIndexOf("[[");
  if (openIdx === -1) return null;
  const afterOpen = before.slice(openIdx + 2);
  if (afterOpen.includes("]") || afterOpen.includes("[") || afterOpen.includes("\n")) {
    return null;
  }
  return { wikiStart: openIdx, query: afterOpen };
}

const PAIR_WRAP_MAP: Record<string, string> = {
  "*": "*",
  _: "_",
  "`": "`",
  "~": "~",
  "=": "=",
  "(": ")",
  "[": "]",
};

export function tryWrapSelectionText(selected: string, keyChar: string): string | null {
  const closeChar = PAIR_WRAP_MAP[keyChar];
  if (!closeChar) return null;
  return `${keyChar}${selected}${closeChar}`;
}

/**
 * If the user has non-empty single-line text selected (not already a URL/link)
 * and pastes a clean http(s) URL, wrap the selection into `[selected](url)`.
 */
export function formatSmartUrlPaste(selected: string, clipboardText: string): string | null {
  if (!selected || selected.includes("\n") || selected.includes("\r")) return null;
  const trimmedSel = selected.trim();
  if (!trimmedSel) return null;
  if (/^https?:\/\//i.test(trimmedSel) || /^\[[^\]]+\]\([^)]+\)$/.test(trimmedSel)) return null;

  const url = clipboardText.trim();
  if (!/^https?:\/\/[^\s<>]+$/i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  } catch {
    return null;
  }

  const dest = /[()]/.test(url) ? `<${url}>` : url;
  const escapedLabel = selected.replace(/([[\]])/g, "\\$1");
  return `[${escapedLabel}](${dest})`;
}

export interface EditorAppearance {
  theme: "light" | "dark";
  fontSize: number;
  lineWrapping: boolean;
  shortcuts: Record<string, string>;
  livePreview?: boolean;
  docPath?: string | null;
  readOnly?: boolean;
  typewriterMode?: boolean;
}

export class EditorManager {
  public readonly view: EditorView;
  private themeCompartment = new Compartment();
  private syntaxCompartment = new Compartment();
  private keymapCompartment = new Compartment();
  private fontCompartment = new Compartment();
  private wrapCompartment = new Compartment();
  private livePreviewCompartment = new Compartment();
  private readOnlyCompartment = new Compartment();
  private currentTheme: "light" | "dark";
  private currentDocPath: string | null = null;
  private typewriterMode = false;
  private callbacks: EditorManagerCallbacks;
  private lastPointerPos: { x: number; y: number } | null = null;
  private suppressSelectionPopup = false;
  private slashMenuEl: HTMLDivElement | null = null;
  private slashMatch: { kind: "slash" | "wiki"; from: number; to: number; query: string } | null = null;
  private slashItems: Array<
    | { kind: "command"; item: CommandItem }
    | { kind: "wiki"; candidate: WikiCompletionCandidate }
  > = [];
  private slashIndex = 0;

  constructor(
    container: HTMLElement,
    initialContent: string,
    appearance: EditorAppearance,
    callbacks: EditorManagerCallbacks
  ) {
    this.callbacks = callbacks;
    this.currentTheme = appearance.theme;
    this.currentDocPath = appearance.docPath ?? null;
    this.typewriterMode = Boolean(appearance.typewriterMode);
    const state = this.createState(initialContent, appearance);
    this.view = new EditorView({
      state,
      parent: container,
    });
  }

  private buildLivePreviewExt(): Extension {
    return createLivePreviewExtension({
      getDocPath: () => this.currentDocPath,
      getTheme: () => this.currentTheme,
      onToggleTaskAtLine: (lineZeroBased, checked) =>
        this.toggleTaskAtLine(lineZeroBased, checked),
      onOpenLink: (href) => this.callbacks.onOpenLink?.(href),
      onOpenImageLightbox: (src) => this.callbacks.onOpenImageLightbox?.(src),
      onOpenMermaidLightbox: (svg) => this.callbacks.onOpenMermaidLightbox?.(svg),
      onExecuteCommand: (cmdId) => this.callbacks.onExecuteCommand?.(cmdId),
      onCopyTable: (md) => this.callbacks.onCopyTable?.(md),
    });
  }

  private buildMarkdownKeymap(shortcuts: Record<string, string>): KeyBinding[] {
    const bind = (id: string, fallback: string, run: (v: EditorView) => boolean): KeyBinding[] => {
      const raw = shortcuts[id] ?? fallback;
      if (!raw) return [];
      return [{ key: toCodeMirrorKey(raw), run }];
    };
    return [
      ...bind("fmt:bold", "Ctrl+B", (v) => toggleInlineWrap(v, "**")),
      ...bind("fmt:italic", "Ctrl+I", (v) => toggleInlineWrap(v, "*")),
      ...bind("fmt:highlight", "Ctrl+Shift+H", (v) => toggleInlineWrap(v, "==")),
      ...bind("fmt:strike", "Alt+Shift+S", (v) => toggleInlineWrap(v, "~~")),
      ...bind("fmt:code", "Ctrl+E", (v) => toggleInlineWrap(v, "`")),
      ...bind("fmt:link", "Ctrl+K", (v) => insertLinkCommand(v)),
      ...bind("fmt:task", "Ctrl+Shift+L", (v) => toggleLinePrefixMode(v, "task")),
      ...bind("fmt:codeblock", "Ctrl+Shift+C", (v) => insertCodeBlockCommand(v)),
      ...bind("fmt:h1", "Ctrl+1", (v) => setHeadingLevel(v, 1)),
      ...bind("fmt:h2", "Ctrl+2", (v) => setHeadingLevel(v, 2)),
      ...bind("fmt:h3", "Ctrl+3", (v) => setHeadingLevel(v, 3)),
      ...bind("fmt:h4", "Ctrl+4", (v) => setHeadingLevel(v, 4)),
      ...bind("fmt:h5", "Ctrl+5", (v) => setHeadingLevel(v, 5)),
      ...bind("fmt:h6", "Ctrl+6", (v) => setHeadingLevel(v, 6)),
      { key: "Enter", run: (v) => handleSmartEnter(v) },
    ];
  }

  private buildFontTheme(fontSize: number, livePreview = false): Extension {
    const bodyFont = livePreview
      ? '"Segoe UI", "Microsoft YaHei UI", "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", -apple-system, BlinkMacSystemFont, sans-serif'
      : '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", "Segoe UI Emoji", monospace';
    return EditorView.theme({
      "&": { fontSize: `${fontSize}px`, fontFamily: bodyFont },
      ".cm-scroller": { fontFamily: bodyFont, lineHeight: livePreview ? "1.7" : "1.65" },
      ".cm-content": { fontFamily: bodyFont },
    });
  }

  private buildBaseExtensions(appearance: EditorAppearance): Extension[] {
    return [
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      markdownFoldService,
      foldGutter({ openText: "▾", closedText: "▸" }),
      EditorState.allowMultipleSelections.of(true),
      drawSelection(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      createDiffHighlightExtension(),
      search({ top: false, createPanel: createSublimeSearchPanel }),
      this.wrapCompartment.of(appearance.lineWrapping ? EditorView.lineWrapping : []),
      this.fontCompartment.of(
        this.buildFontTheme(appearance.fontSize, Boolean(appearance.livePreview))
      ),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      this.livePreviewCompartment.of(
        appearance.livePreview ? this.buildLivePreviewExt() : []
      ),
      this.readOnlyCompartment.of(EditorState.readOnly.of(Boolean(appearance.readOnly))),
      this.themeCompartment.of(
        appearance.theme === "dark" ? darkEditorTheme : lightEditorTheme
      ),
      this.syntaxCompartment.of(
        appearance.theme === "dark"
          ? syntaxHighlighting(darkHighlightStyle)
          : syntaxHighlighting(defaultHighlightStyle)
      ),
      this.keymapCompartment.of(keymap.of(this.buildMarkdownKeymap(appearance.shortcuts))),
      EditorView.inputHandler.of((view, from, to, text) => {
        if (view.state.readOnly || view.composing || from >= to || view.state.selection.ranges.length > 1) {
          return false;
        }
        const wrapped = tryWrapSelectionText(view.state.doc.sliceString(from, to), text);
        if (!wrapped) return false;
        view.dispatch({
          changes: { from, to, insert: wrapped },
          selection: EditorSelection.range(from + 1, to + 1),
          userEvent: "input",
        });
        return true;
      }),
      Prec.highest(
        keymap.of([
          {
            key: "ArrowDown",
            run: () => {
              if (!this.slashMatch || this.slashItems.length === 0) return false;
              this.slashIndex = (this.slashIndex + 1) % this.slashItems.length;
              this.renderSlashItems();
              return true;
            },
          },
          {
            key: "ArrowUp",
            run: () => {
              if (!this.slashMatch || this.slashItems.length === 0) return false;
              this.slashIndex =
                (this.slashIndex - 1 + this.slashItems.length) % this.slashItems.length;
              this.renderSlashItems();
              return true;
            },
          },
          {
            key: "Enter",
            run: () => {
              if (!this.slashMatch || this.slashItems.length === 0) return false;
              this.acceptSlashCommand(this.slashItems[this.slashIndex]);
              return true;
            },
          },
          {
            key: "Tab",
            run: () => {
              if (!this.slashMatch || this.slashItems.length === 0) return false;
              this.acceptSlashCommand(this.slashItems[this.slashIndex]);
              return true;
            },
          },
          {
            key: "Escape",
            run: () => {
              if (!this.slashMatch) return false;
              this.closeSlashMenu();
              return true;
            },
          },
        ])
      ),
      keymap.of([
        { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
        { key: "Alt-ArrowUp", run: moveLineUp },
        { key: "Alt-ArrowDown", run: moveLineDown },
        { key: "Mod-Shift-d", run: copyLineDown },
        ...searchKeymap.filter((b) => b.key !== "Mod-f" && b.key !== "Mod-g"),
        ...foldKeymap,
        ...historyKeymap,
        indentWithTab,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (this.suppressSelectionPopup) return;
        if (update.docChanged) {
          this.callbacks.onDocChanged(update.state, update.state.doc.toString());
        }
        if (update.selectionSet || update.docChanged) {
          const sel = update.state.selection.main;
          const line = update.state.doc.lineAt(sel.head);
          const selChars = sel.empty ? 0 : sel.to - sel.from;
          const selLines = sel.empty
            ? 0
            : update.state.doc.lineAt(sel.to).number -
              update.state.doc.lineAt(sel.from).number +
              1;
          this.callbacks.onCursorChanged(line.number, sel.head - line.from + 1, selChars, selLines);
          if (sel.empty || update.state.readOnly) {
            this.callbacks.onFloatingToolbarRequest(null);
          }
          this.updateSlashMenu(update.view);
          if (
            this.typewriterMode &&
            sel.empty &&
            (update.docChanged ||
              update.transactions.some((tr) => !tr.isUserEvent("select.pointer")))
          ) {
            window.requestAnimationFrame(() => {
              if (!this.view.dom.isConnected) return;
              const curHead = this.view.state.selection.main.head;
              this.view.dispatch({
                effects: EditorView.scrollIntoView(curHead, { y: "center" }),
              });
            });
          }
        }
      }),
      EditorView.domEventHandlers({
        blur: () => {
          window.setTimeout(() => {
            if (!this.view.hasFocus) this.closeSlashMenu();
          }, 0);
          return false;
        },
        mousedown: () => {
          this.callbacks.onFloatingToolbarRequest(null);
          return false;
        },
        mouseup: (event, view) => {
          this.lastPointerPos = { x: event.clientX, y: event.clientY };
          window.requestAnimationFrame(() => this.emitFloatingToolbarIfNeeded(view));
          return false;
        },
        keyup: (event, view) => {
          if (event.shiftKey && !view.state.selection.main.empty) {
            this.lastPointerPos = null;
            this.emitFloatingToolbarIfNeeded(view);
          } else if (event.key === "Escape") {
            this.callbacks.onFloatingToolbarRequest(null);
          }
          return false;
        },
        compositionend: (_event, view) => {
          const ext = this.livePreviewCompartment.get(view.state);
          const hasLive = Array.isArray(ext) ? ext.length > 0 : Boolean(ext);
          if (hasLive) {
            window.setTimeout(() => {
              if (!view.composing) {
                view.dispatch({ effects: refreshLivePreviewEffect.of(undefined) });
              }
            }, 0);
          }
          return false;
        },
        paste: (event, view) => {
          if (view.state.readOnly) {
            event.preventDefault();
            return true;
          }
          const ranges = view.state.selection.ranges;
          if (ranges.some((r) => !r.empty)) {
            const plain = event.clipboardData?.getData("text/plain") ?? "";
            const allSmart = ranges.every(
              (r) => !r.empty && formatSmartUrlPaste(view.state.doc.sliceString(r.from, r.to), plain) !== null
            );
            if (allSmart) {
              event.preventDefault();
              view.dispatch(
                view.state.changeByRange((range) => {
                  const smartLink = formatSmartUrlPaste(
                    view.state.doc.sliceString(range.from, range.to),
                    plain
                  )!;
                  return {
                    changes: { from: range.from, to: range.to, insert: smartLink },
                    range: EditorSelection.cursor(range.from + smartLink.length),
                  };
                }),
                { userEvent: "input.paste" }
              );
              return true;
            }
          }
          // Excel/Word copy both `text/html` (table/rich text) and a fallback `image/png`; prefer rich HTML when present,
          // except when the HTML is just a single standalone `<img>` wrapper (e.g. `<p><img src="file:///Temp/..."></p>`).
          const html = event.clipboardData?.getData("text/html");
          if (html && /<(table|tr|th|td|p|h[1-6]|ul|ol|li|pre|blockquote)\b/i.test(html)) {
            const md = convertClipboardHtmlToMarkdown(html);
            if (md !== null && !/^!\[[^\]]*\]\([^)]+\)$/.test(md.trim())) {
              event.preventDefault();
              view.dispatch(view.state.replaceSelection(md), { userEvent: "input.paste" });
              return true;
            }
          }

          const items = event.clipboardData?.items;
          if (items) {
            for (const item of Array.from(items)) {
              if (item.type.startsWith("image/")) {
                const file = item.getAsFile();
                if (file) {
                  event.preventDefault();
                  const ext = item.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
                  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
                  const fileName = `paste-${stamp}.${ext}`;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === "string") {
                      this.callbacks.onPasteImage(fileName, reader.result);
                    }
                  };
                  reader.readAsDataURL(file);
                  return true;
                }
              }
            }
          }

          if (html) {
            const md = convertClipboardHtmlToMarkdown(html);
            if (md !== null) {
              event.preventDefault();
              view.dispatch(view.state.replaceSelection(md), { userEvent: "input.paste" });
              return true;
            }
          }
          return false;
        },
      }),
    ];
  }

  private emitFloatingToolbarIfNeeded(view: EditorView): void {
    if (view.state.readOnly) {
      this.callbacks.onFloatingToolbarRequest(null);
      return;
    }
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    const inTable =
      line.text.includes("|") &&
      parseTableAtLine(
        view.state.doc.toString().split("\n"),
        line.number - 1,
        sel.head - line.from
      ) !== null;
    const hasSelection = !sel.empty;

    if (!hasSelection && !inTable) {
      this.callbacks.onFloatingToolbarRequest(null);
      return;
    }

    const anchorCoords = view.coordsAtPos(sel.from);
    const headCoords = view.coordsAtPos(sel.to);
    if (!anchorCoords && !headCoords && !this.lastPointerPos) return;

    const top = Math.min(
      anchorCoords?.top ?? this.lastPointerPos?.y ?? 100,
      headCoords?.top ?? this.lastPointerPos?.y ?? 100
    );
    const bottom = Math.max(
      anchorCoords?.bottom ?? this.lastPointerPos?.y ?? 120,
      headCoords?.bottom ?? this.lastPointerPos?.y ?? 120
    );
    const left =
      this.lastPointerPos?.x ??
      ((anchorCoords?.left ?? 100) + (headCoords?.right ?? anchorCoords?.left ?? 100)) / 2;

    this.callbacks.onFloatingToolbarRequest({
      left,
      top,
      bottom,
      hasSelection,
      inTable,
    });
  }

  public createState(content: string, appearance: EditorAppearance): EditorState {
    return EditorState.create({
      doc: content,
      extensions: this.buildBaseExtensions(appearance),
    });
  }

  public swapState(nextState: EditorState, appearance: EditorAppearance): void {
    this.closeSlashMenu();
    this.suppressSelectionPopup = true;
    try {
      this.view.setState(nextState);
      this.applyAppearance(appearance);
    } finally {
      this.suppressSelectionPopup = false;
    }
  }

  public applyAppearance(appearance: EditorAppearance): void {
    const nextLive = Boolean(appearance.livePreview);
    const nextPath = appearance.docPath ?? null;
    // Read live-preview compartment directly from current state so tab swaps always stay in sync
    const currentExt = this.livePreviewCompartment.get(this.view.state);
    const stateHasLive = Array.isArray(currentExt) ? currentExt.length > 0 : Boolean(currentExt);
    const liveChanged = nextLive !== stateHasLive;
    const themeChanged = this.currentTheme !== appearance.theme;
    const docPathChanged = this.currentDocPath !== nextPath;

    this.currentTheme = appearance.theme;
    this.currentDocPath = nextPath;
    this.typewriterMode = Boolean(appearance.typewriterMode);

    const effects = [
      this.themeCompartment.reconfigure(
        appearance.theme === "dark" ? darkEditorTheme : lightEditorTheme
      ),
      this.syntaxCompartment.reconfigure(
        appearance.theme === "dark"
          ? syntaxHighlighting(darkHighlightStyle)
          : syntaxHighlighting(defaultHighlightStyle)
      ),
      this.fontCompartment.reconfigure(
        this.buildFontTheme(appearance.fontSize, nextLive)
      ),
      this.wrapCompartment.reconfigure(appearance.lineWrapping ? EditorView.lineWrapping : []),
      this.keymapCompartment.reconfigure(
        keymap.of(this.buildMarkdownKeymap(appearance.shortcuts))
      ),
      this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(Boolean(appearance.readOnly))),
      ...(liveChanged
        ? [this.livePreviewCompartment.reconfigure(nextLive ? this.buildLivePreviewExt() : [])]
        : []),
      ...(nextLive && !liveChanged && (themeChanged || docPathChanged)
        ? [refreshLivePreviewEffect.of(undefined)]
        : []),
    ];

    this.view.dispatch({ effects });
  }

  public jumpToLine(lineOneBased: number): void {
    const doc = this.view.state.doc;
    const clamped = Math.max(1, Math.min(lineOneBased, doc.lines));
    const lineObj = doc.line(clamped);
    this.view.dispatch({
      selection: EditorSelection.cursor(lineObj.from),
      effects: EditorView.scrollIntoView(lineObj.from, { y: "start", yMargin: 40 }),
    });
    this.view.focus();
  }

  public replaceDocumentText(nextText: string): void {
    const current = this.view.state.doc.toString();
    if (current === nextText) return;
    this.view.dispatch({
      changes: { from: 0, to: current.length, insert: nextText },
    });
  }

  public insertPlainText(text: string): void {
    if (this.view.state.readOnly) return;
    this.view.dispatch(this.view.state.replaceSelection(text), {
      userEvent: "input.paste",
    });
  }

  public setDiffLineHighlights(lines: Map<number, DiffLineKind>): void {
    this.view.dispatch({
      effects: setDiffLinesEffect.of(lines),
    });
  }

  public toggleTaskAtLine(lineZeroBased: number, checked: boolean): void {
    if (this.view.state.readOnly) return;
    const doc = this.view.state.doc;
    const lineNum = lineZeroBased + 1;
    if (lineNum < 1 || lineNum > doc.lines) return;
    const line = doc.line(lineNum);
    const updated = checked
      ? line.text.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)[ ](\])/, "$1x$2")
      : line.text.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)[xX](\])/, "$1 $2");
    if (updated !== line.text) {
      this.view.dispatch({
        changes: { from: line.from, to: line.to, insert: updated },
        userEvent: "input",
      });
    }
  }

  private ensureSlashMenuEl(): HTMLDivElement {
    if (!this.slashMenuEl) {
      const el = document.createElement("div");
      el.className = "cm-slash-menu hidden";
      el.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      document.body.appendChild(el);
      this.slashMenuEl = el;
    }
    return this.slashMenuEl;
  }

  private closeSlashMenu(): void {
    this.slashMatch = null;
    this.slashItems = [];
    this.slashIndex = 0;
    this.slashMenuEl?.classList.add("hidden");
  }

  private updateSlashMenu(view: EditorView): void {
    if (view.state.readOnly) {
      this.closeSlashMenu();
      return;
    }
    const sel = view.state.selection.main;
    if (!sel.empty || view.composing) {
      this.closeSlashMenu();
      return;
    }
    const line = view.state.doc.lineAt(sel.head);
    const cursorInLine = sel.head - line.from;
    const slashMatched = this.callbacks.onExecuteCommand
      ? matchLineStartSlash(line.text, cursorInLine)
      : null;
    const wikiMatched =
      !slashMatched && this.callbacks.getWikiLinkCandidates
        ? matchInlineWikiTrigger(line.text, cursorInLine)
        : null;

    if (!slashMatched && !wikiMatched) {
      this.closeSlashMenu();
      return;
    }

    // Avoid triggering inside fenced code blocks or inline code
    let inCode = false;
    let node: { name: string; parent: { name: string; parent: unknown } | null } | null =
      syntaxTree(view.state).resolveInner(sel.head, -1);
    while (node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
        inCode = true;
        break;
      }
      node = node.parent as typeof node;
    }
    if (inCode) {
      this.closeSlashMenu();
      return;
    }

    if (slashMatched) {
      const items = getSlashCommands(slashMatched.query);
      if (items.length === 0) {
        this.closeSlashMenu();
        return;
      }
      this.slashMatch = {
        kind: "slash",
        from: line.from + slashMatched.slashStart,
        to: sel.head,
        query: slashMatched.query,
      };
      this.slashItems = items.map((item) => ({ kind: "command", item }));
    } else if (wikiMatched) {
      const candidates = this.callbacks.getWikiLinkCandidates?.(wikiMatched.query) ?? [];
      if (candidates.length === 0) {
        this.closeSlashMenu();
        return;
      }
      this.slashMatch = {
        kind: "wiki",
        from: line.from + wikiMatched.wikiStart,
        to: sel.head,
        query: wikiMatched.query,
      };
      this.slashItems = candidates.map((candidate) => ({ kind: "wiki", candidate }));
    }

    this.slashIndex = Math.min(this.slashIndex, this.slashItems.length - 1);
    this.renderSlashItems();

    const coords = view.coordsAtPos(sel.head);
    const menu = this.ensureSlashMenuEl();
    menu.classList.remove("hidden");
    const rect = menu.getBoundingClientRect();
    const menuW = rect.width || 240;
    const menuH = rect.height || 240;
    const left = Math.max(8, Math.min((coords?.left ?? 40), window.innerWidth - menuW - 12));
    const spaceBelow = window.innerHeight - (coords?.bottom ?? 80);
    const top =
      spaceBelow >= menuH + 12 || (coords?.top ?? 80) < menuH
        ? Math.min(window.innerHeight - menuH - 8, (coords?.bottom ?? 80) + 4)
        : Math.max(8, (coords?.top ?? 80) - menuH - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  private renderSlashItems(): void {
    const menu = this.ensureSlashMenuEl();
    menu.innerHTML = "";
    this.slashItems.forEach((entry, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-slash-item" + (idx === this.slashIndex ? " selected" : "");
      if (entry.kind === "command") {
        btn.textContent = t(entry.item.labelKey);
      } else {
        const labelSpan = document.createElement("span");
        labelSpan.textContent = entry.candidate.label;
        btn.appendChild(labelSpan);
        if (entry.candidate.detail) {
          const detailSpan = document.createElement("span");
          detailSpan.className = "cm-slash-item-detail";
          detailSpan.textContent = entry.candidate.detail;
          btn.appendChild(detailSpan);
        }
      }
      btn.addEventListener("click", () => {
        this.acceptSlashCommand(entry);
      });
      menu.appendChild(btn);
    });
    menu.querySelector(".cm-slash-item.selected")?.scrollIntoView({ block: "nearest" });
  }

  private acceptSlashCommand(
    entry:
      | { kind: "command"; item: CommandItem }
      | { kind: "wiki"; candidate: WikiCompletionCandidate }
  ): void {
    const match = this.slashMatch;
    this.closeSlashMenu();
    if (!match) return;
    if (entry.kind === "command") {
      this.view.dispatch({
        changes: { from: match.from, to: match.to, insert: "" },
        selection: EditorSelection.cursor(match.from),
        userEvent: "input",
      });
      this.view.focus();
      this.callbacks.onExecuteCommand?.(entry.item.id);
    } else {
      const hasClosing =
        this.view.state.doc.sliceString(match.to, match.to + 2) === "]]";
      const replaceTo = hasClosing ? match.to + 2 : match.to;
      const inserted = `[[${entry.candidate.insertText}]]`;
      this.view.dispatch({
        changes: { from: match.from, to: replaceTo, insert: inserted },
        selection: EditorSelection.cursor(match.from + inserted.length),
        userEvent: "input",
      });
      this.view.focus();
    }
  }

  public toggleFoldAtCursor(): void {
    toggleFold(this.view);
    this.view.focus();
  }

  public foldAllSections(): void {
    foldAll(this.view);
    this.view.focus();
  }

  public unfoldAllSections(): void {
    unfoldAll(this.view);
    this.view.focus();
  }
}
