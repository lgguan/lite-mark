import "katex/dist/katex.min.css";
import "./styles/app.css";
import "./styles/preview.css";

import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm, message, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

import { EditorAppearance, EditorManager, FloatingSelectionInfo } from "./editor/editorManager";
import { openSublimeSearch } from "./editor/searchPanel";
import {
  flushActiveTableCell,
  focusTableCell,
  getActiveTableCellInput,
} from "./editor/livePreview";
import { applyI18nToDom, getLocale, resolveLocale, setLocale, t } from "./i18n";
import {
  InputFormatAction,
  applyFormatToInputElement,
  clearInlineFormatting,
  insertAlertBlock,
  insertCodeBlockCommand,
  insertDetailsTemplate,
  insertFrontMatterTemplate,
  insertHorizontalRule,
  insertLinkCommand,
  insertMathBlock,
  insertMermaidTemplate,
  insertSnippetAtCursor,
  setHeadingLevel,
  toggleHtmlTagWrap,
  toggleInlineWrap,
  toggleLinePrefixMode,
} from "./editor/markdownCommands";
import { TableMutation, insertTableCommand, runTableMutation } from "./editor/tableCommands";
import { extractTocHeadings, generateStaticMarkdownToc } from "./preview/markdownEngine";
import {
  TocHeadingItem,
  PreviewRenderer,
  formatMarkdownImageSnippet,
  getThemeStylesCss,
} from "./preview/previewRenderer";
import { ScrollSynchronizer } from "./preview/scrollSync";
import {
  COLOR_SCHEMES,
  DOC_WIDTH_MAP,
  SHORTCUT_ACTIONS,
  ThemePreference,
  UserSettings,
  loadUserSettings,
  matchesKeyboardShortcut,
  resolveTheme,
  saveUserSettings,
} from "./state/settingsStore";
import { SessionController } from "./state/sessionController";
import {
  TabDoc,
  TabStore,
  ThemeMode,
  ViewMode,
  extractFileName,
  loadRecentFiles,
  pushRecentFile,
} from "./state/tabStore";
import { CommandPaletteController, QuickOpenEntry } from "./ui/commandPalette";
import { ContextMenuController, ContextMenuEntry } from "./ui/contextMenu";
import { CompareController } from "./ui/compareManager";
import { ExportModalsController } from "./ui/exportModals";
import { NoteNavigationController } from "./ui/noteNavigation";
import { SettingsModalController } from "./ui/settingsModal";
import { WorkspaceEntry, WorkspaceSidebarController } from "./ui/workspaceSidebar";

interface ImageCleanupResult {
  targetDir: string;
  files: string[];
  totalBytes: number;
  movedCount: number;
}

interface CliFileTarget {
  path: string;
  line: number | null;
  createIfMissing: boolean;
}

interface CliLaunchAction {
  files: CliFileTarget[];
  workspaceDir?: string | null;
  diffMode?: boolean;
  newTab: boolean;
  previewOnly: boolean;
  readStdin?: boolean;
  stdinContent?: string | null;
}

interface FileReadResult {
  path: string;
  content: string;
  encoding: string;
  lineEnding: string;
  exists: boolean;
}

interface ExternalFileChangeEvent {
  path: string;
  removed: boolean;
}

const SUN_ICON_SVG = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 2v1.2M8 12.8V14M2 8h1.2M12.8 8H14M3.75 3.75l.85.85M11.4 11.4l.85.85M12.25 3.75l-.85.85M4.6 11.4l-.85.85"/></svg>`;
const MOON_ICON_SVG = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8Z"/></svg>`;
const MAX_ICON_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="0.8"/></svg>`;
const RESTORE_ICON_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true"><path d="M4 3.5V2h6v6H8.5M2 4h6v6H2z"/></svg>`;
const TAB_CLOSE_ICON_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>`;

class LiteMarkApp {
  private settings: UserSettings = loadUserSettings();
  private activeTheme: ThemeMode = resolveTheme(this.settings.themePreference);
  private store = new TabStore();
  private mountedTabId: string | null = null;
  private isSwappingTab = false;
  private isClosing = false;
  private renamingTabId: string | null = null;
  private suppressNextTabClick = false;

  private editor!: EditorManager;
  private preview!: PreviewRenderer;
  private sync!: ScrollSynchronizer;
  private palette!: CommandPaletteController;
  private exportModals!: ExportModalsController;
  private settingsModal!: SettingsModalController;
  private session!: SessionController;
  private nav!: NoteNavigationController;

  // Dual-file compare mode state
  private compare!: CompareController;
  private compareEditor!: EditorManager;
  private comparePreview!: PreviewRenderer;
  private focusMode = false;

  private elApp = document.getElementById("app")!;
  private elFocusExitPill = document.getElementById("focus-exit-pill")!;

  private previewTimer: number | null = null;
  private wysiwygTocRaf: number | null = null;
  private i18nInitialized = false;
  private lightboxScale = 1;
  private lightboxBaseWidth = 680;
  private lightboxSvgMarkup = "";

  private currentHeadings: TocHeadingItem[] = [];
  private collapsedHeadingIndexes = new Set<number>();

  private contextMenu = new ContextMenuController();
  private ws!: WorkspaceSidebarController;

  private themeMdStyleEl!: HTMLStyleElement;
  private themeHljsStyleEl!: HTMLStyleElement;
  private cursorPos = { line: 1, col: 1 };
  private selectionStats = { chars: 0, lines: 0 };
  private tocFilterQuery = "";
  private autoSaveTimers = new Map<string, number>();
  private zoomSaveTimer: number | null = null;
  private zoomToastTimer: number | null = null;
  private elZoomToast = document.getElementById("zoom-toast")!;

  private elTabsContainer = document.getElementById("tabs-container")!;
  private elDragSpacer = document.getElementById("titlebar-drag-spacer")!;
  private elWorkspace = document.getElementById("workspace")!;
  private elPrimaryWrap = document.getElementById("primary-pane-wrap")!;
  private elEditorPane = document.getElementById("editor-pane")!;
  private elPreviewPane = document.getElementById("preview-pane")!;
  private elPreviewContent = document.getElementById("preview-content")!;
  private elResizer = document.getElementById("split-resizer")!;
  private elExternalBanner = document.getElementById("external-banner")!;
  private elExternalMsg = document.getElementById("external-banner-msg")!;

  private elCompareEditorHost = document.getElementById("compare-editor-host")!;
  private elComparePreviewContent = document.getElementById("compare-preview-content")!;
  private elWsResizer = document.getElementById("ws-resizer")!;
  private elBtnSidebarToggle = document.getElementById("btn-sidebar-toggle")!;

  private elTocSidebar = document.getElementById("toc-sidebar")!;
  private elTocFilter = document.getElementById("toc-filter") as HTMLInputElement;
  private elTocList = document.getElementById("toc-list")!;
  private elBtnTocToggle = document.getElementById("btn-toc-toggle")!;

  private elFloatingBar = document.getElementById("floating-toolbar")!;
  private elFloatingSelectionGroup = document.getElementById("floating-selection-group")!;
  private elFloatingTableGroup = document.getElementById("floating-table-group")!;

  private elBtnTheme = document.getElementById("btn-theme")!;
  private elBtnWinMax = document.getElementById("btn-win-max")!;
  private elStatusPath = document.getElementById("status-path")!;
  private elStatusCursor = document.getElementById("status-cursor")!;
  private elStatusStats = document.getElementById("status-stats")!;
  private elBtnReadonly = document.getElementById("btn-readonly")!;
  private elBtnEol = document.getElementById("btn-eol")!;
  private elBtnEncoding = document.getElementById("btn-encoding")!;

  private elRecentOverlay = document.getElementById("recent-overlay")!;
  private elRecentList = document.getElementById("recent-list")!;

  private elLightbox = document.getElementById("lightbox")!;
  private elLightboxImg = document.getElementById("lightbox-img") as HTMLImageElement;
  private elLightboxControls = document.getElementById("lightbox-controls")!;
  private elLightboxSvgStage = document.getElementById("lightbox-svg-stage")!;

  private getTabText(tab: TabDoc): string {
    return tab.id === this.mountedTabId || (this.compare?.active && this.compare.rightMode === "editor" && tab.id === this.compare.mountedTabId)
      ? (tab.id === this.mountedTabId
          ? this.editor.view.state.doc.toString()
          : this.compareEditor.view.state.doc.toString())
      : tab.editorState.doc.toString();
  }

  private cancelDraftTimer(tabId: string): void {
    this.session?.cancelDraftTimer(tabId);
  }

  private getEditorAppearance(override?: {
    viewMode?: ViewMode;
    docPath?: string | null;
    readOnly?: boolean;
  }): EditorAppearance {
    const active = this.store.getActiveTab();
    const resolvedMode = override?.viewMode ?? active?.viewMode ?? this.settings.defaultNewViewMode;
    const isWysiwyg = !this.compare?.active && resolvedMode === "wysiwyg";
    return {
      theme: this.activeTheme,
      fontSize: isWysiwyg ? this.settings.previewFontSize : this.settings.editorFontSize,
      lineWrapping: isWysiwyg ? true : this.settings.lineWrapping,
      shortcuts: this.settings.shortcuts,
      livePreview: isWysiwyg,
      docPath: override && "docPath" in override ? override.docPath ?? null : active?.filePath ?? null,
      readOnly: override && "readOnly" in override ? Boolean(override.readOnly) : Boolean(active?.readOnly),
    };
  }

  public async init(): Promise<void> {
    this.injectThemeStyles();

    this.editor = new EditorManager(this.elEditorPane, "", this.getEditorAppearance(), {
      onDocChanged: (state, text) => {
        if (this.isSwappingTab || !this.mountedTabId) return;
        const tab = this.store.tabs.find((t) => t.id === this.mountedTabId);
        if (!tab) return;
        tab.editorState = state;
        const dirty = tab.filePath ? text !== tab.savedContent : text.length > 0;
        if (tab.isDirty !== dirty) {
          tab.isDirty = dirty;
          this.renderTabBar();
          this.updateWindowTitle();
        }
        this.updateStats(text);
        this.schedulePreviewRender();
        this.scheduleDraftSave(tab);
        this.scheduleAutoSave(tab);
        if (
          this.compare.active &&
          this.compare.rightTabId === tab.id &&
          this.compare.rightMode === "preview"
        ) {
          void this.comparePreview.render(text, tab.filePath, this.activeTheme);
        }
        if (this.compare.active) {
          this.compare.scheduleDiffUpdate();
        }
      },
      onCursorChanged: (line, col, selChars = 0, selLines = 0) => {
        if (this.isSwappingTab) return;
        this.cursorPos = { line, col };
        this.elStatusCursor.textContent = t("status.cursor", { line, col });
        if (this.selectionStats.chars !== selChars || this.selectionStats.lines !== selLines) {
          this.selectionStats = { chars: selChars, lines: selLines };
          this.updateStats(this.editor.view.state.doc.toString());
        }
        if (!this.compare.active && this.store.getActiveTab()?.viewMode === "wysiwyg") {
          this.updateActiveTocItem();
        }
      },
      onPasteImage: (fileName, dataUrl) => {
        void this.handlePastedImage(fileName, dataUrl);
      },
      onFloatingToolbarRequest: (info) => {
        this.positionFloatingToolbar(info);
      },
      onOpenLink: (href) => {
        void this.nav.handleOpenLink(href);
      },
      onOpenImageLightbox: (src) => {
        this.openImageLightbox(src);
      },
      onOpenMermaidLightbox: (svg) => {
        this.openMermaidLightbox(svg);
      },
      onExecuteCommand: (cmdId) => {
        void this.executeCommand(cmdId);
      },
      onCopyTable: async (tableMd) => {
        try {
          await this.writeRichTextToClipboard(tableMd);
          return true;
        } catch (err) {
          await message(`${t("export.failTitle")}: ${String(err)}`, {
            title: "LiteMark",
            kind: "error",
          });
          return false;
        }
      },
      getWikiLinkCandidates: (query) => this.nav.getWikiLinkCandidates(query),
    });

    this.preview = new PreviewRenderer(this.elPreviewContent, {
      onToggleTaskLine: (lineZeroBased, checked) => {
        this.editor.toggleTaskAtLine(lineZeroBased, checked);
      },
      onOpenImageLightbox: (src) => {
        this.openImageLightbox(src);
      },
      onOpenMermaidLightbox: (svg) => {
        this.openMermaidLightbox(svg);
      },
      onOpenLink: (href) => {
        void this.nav.handleOpenLink(href);
      },
      onProgrammaticScroll: () => {
        this.sync.suppressBriefly(500);
      },
      onHeadingsUpdated: (headings) => {
        this.currentHeadings = headings;
        this.collapsedHeadingIndexes.clear();
        this.renderTocOutline();
      },
    });

    this.compareEditor = new EditorManager(
      this.elCompareEditorHost,
      "",
      this.getEditorAppearance({ viewMode: "editor", docPath: null }),
      {
        onDocChanged: (state, text) => {
          if (this.compare.isSwapping || !this.compare.mountedTabId) return;
          const rTab = this.store.tabs.find((t) => t.id === this.compare.mountedTabId);
          if (!rTab) return;
          rTab.editorState = state;
          const dirty = rTab.filePath ? text !== rTab.savedContent : text.length > 0;
          if (rTab.isDirty !== dirty) {
            rTab.isDirty = dirty;
            this.renderTabBar();
          }
          this.scheduleDraftSave(rTab);
          if (this.compare.active) {
            this.compare.scheduleDiffUpdate();
          }
        },
        onCursorChanged: () => {},
        onPasteImage: () => {},
        onFloatingToolbarRequest: () => {},
      }
    );

    this.comparePreview = new PreviewRenderer(this.elComparePreviewContent, {
      onToggleTaskLine: () => {},
      onOpenImageLightbox: (src) => {
        this.elLightboxImg.src = src;
        this.elLightbox.classList.remove("hidden");
      },
    });

    this.sync = new ScrollSynchronizer(
      this.editor.view,
      this.elPreviewPane,
      this.elPreviewContent
    );

    this.palette = new CommandPaletteController({
      getShortcuts: () => this.settings.shortcuts,
      onExecute: (cmdId) => void this.executeCommand(cmdId),
      onCloseFocus: () => this.editor.view.focus(),
      getQuickOpenItems: async () => {
        const seen = new Set<string>();
        const out: QuickOpenEntry[] = [];
        const pushItem = (label: string, path: string, detail?: string) => {
          const key = path.toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);
          out.push({ label, path, detail });
        };
        for (const tab of this.store.tabs) {
          if (tab.filePath) {
            pushItem(tab.title, tab.filePath, tab.isDirty ? "●" : undefined);
          }
        }
        if (this.ws.dir) {
          try {
            const files = await invoke<WorkspaceEntry[]>("list_workspace_files_recursive", {
              rootPath: this.ws.dir,
              maxFiles: 2000,
            });
            for (const f of files) pushItem(f.name, f.path);
          } catch {
            // Ignore workspace scan error
          }
        }
        for (const p of loadRecentFiles()) {
          pushItem(extractFileName(p), p, p);
        }
        return out;
      },
      searchWorkspaceText: async (query, caseSensitive) => {
        if (this.ws.dir) {
          try {
            const hits = await invoke<
              { path: string; relPath: string; line: number; snippet: string }[]
            >("search_workspace_text", {
              rootPath: this.ws.dir,
              query,
              maxResults: 200,
              caseSensitive,
            });
            return hits.map((h) => ({
              label: h.snippet || h.relPath,
              path: h.path,
              line: h.line,
              detail: `${h.relPath}:${h.line}`,
            }));
          } catch {
            return [];
          }
        }
        const trimmed = query.trim();
        const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
        const tabHits: QuickOpenEntry[] = [];
        for (const tab of this.store.tabs) {
          const lines = this.getTabText(tab).split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const lineText = caseSensitive ? lines[i] : lines[i].toLowerCase();
            if (lineText.includes(needle)) {
              tabHits.push({
                label: lines[i].trim().slice(0, 120) || tab.title,
                path: tab.filePath ?? `tab:${tab.id}`,
                line: i + 1,
                detail: `${tab.title}:${i + 1}`,
              });
              if (tabHits.length >= 200) return tabHits;
            }
          }
        }
        return tabHits;
      },
      onReplaceWorkspaceText: (query, replacement, caseSensitive) =>
        this.nav.replaceWorkspaceText(query, replacement, caseSensitive),
      onOpenFileTarget: (path, line) => {
        this.nav.recordCurrentPosition();
        if (path.startsWith("tab:")) {
          this.activateTab(path.slice(4));
          if (line) this.editor.jumpToLine(line);
          this.nav.recordCurrentPosition();
        } else {
          void this.openFilePath(path, { line }).then(() => this.nav.recordCurrentPosition());
        }
      },
      onGotoLine: (line) => {
        this.nav.recordCurrentPosition();
        this.jumpToLineInActive(line);
        this.nav.recordCurrentPosition();
      },
    });

    this.exportModals = new ExportModalsController({
      getEditorView: () => this.editor.view,
      getActiveTheme: () => this.activeTheme,
      getColorScheme: () => this.settings.colorScheme,
      getActiveDocument: () => {
        const active = this.store.getActiveTab();
        if (!active) return null;
        return {
          title: active.title,
          filePath: active.filePath,
          source: this.getTabText(active),
        };
      },
      renderForExport: (source, filePath, theme) =>
        this.preview.renderForExport(source, filePath, theme, true),
    });

    this.settingsModal = new SettingsModalController({
      getSettings: () => this.settings,
      onSettingsUpdated: () => this.applySettingsToRuntime(),
    });

    this.compare = new CompareController({
      store: this.store,
      getLeftEditor: () => this.editor,
      getRightEditor: () => this.compareEditor,
      getRightPreview: () => this.comparePreview,
      getTabText: (tab) => this.getTabText(tab),
      getAppearance: (override) => this.getEditorAppearance(override),
      getMountedLeftTabId: () => this.mountedTabId,
      getTheme: () => this.activeTheme,
      getDefaultViewMode: () => this.settings.defaultNewViewMode,
      applyViewMode: (mode) => this.applyViewMode(mode),
      applyTocVisibility: () => this.applyTocVisibility(),
      activateTab: (tabId) => this.activateTab(tabId),
      openFilePath: (path, opts) => this.openFilePath(path, opts),
    });

    this.ws = new WorkspaceSidebarController({
      contextMenu: this.contextMenu,
      getDefaults: () => ({
        encoding: this.settings.defaultEncoding,
        lineEnding: this.settings.defaultLineEnding,
      }),
      getActiveFilePath: () => this.store.getActiveTab()?.filePath ?? null,
      openFilePath: (path, opts) => this.openFilePath(path, opts),
      openInCompareRight: async (filePath) => {
        const opened = await this.openFilePath(filePath, { skipActivate: true });
        if (opened) {
          this.compare.rightTabId = opened.id;
          if (!this.compare.active) this.compare.toggle(true);
          else {
            this.compare.populateSelects();
            this.compare.renderRightPane();
          }
        }
      },
      renameFileOnDisk: (oldPath, rawNewName, oldName) =>
        this.renameFileOnDisk(oldPath, rawNewName, oldName),
      revealInExplorer: (path) => this.revealInExplorer(path),
      trashPathAndCloseTabs: (targetPath, isDir) =>
        this.trashPathAndCloseTabs(targetPath, isDir),
      onRequestOpenFolder: () => this.executeCommand("file:open-folder"),
    });

    this.session = new SessionController({
      store: this.store,
      getSettings: () => this.settings,
      getEditor: () => this.editor,
      getMountedTabId: () => this.mountedTabId,
      getPreviewScrollTop: () => this.elPreviewPane.scrollTop,
      getTabText: (tab) => this.getTabText(tab),
      getEditorAppearance: (override) => this.getEditorAppearance(override),
      openFilePath: (path, opts) => this.openFilePath(path, opts),
      createTab: (opts) => this.createTab(opts),
      activateTab: (tabId) => this.activateTab(tabId),
    });

    this.nav = new NoteNavigationController({
      store: this.store,
      getEditor: () => this.editor,
      getPreview: () => this.preview,
      getMountedTabId: () => this.mountedTabId,
      getWorkspaceDir: () => this.ws.dir,
      getCurrentCursorLine: () => this.cursorPos.line,
      getCurrentHeadings: () => this.currentHeadings,
      getTabText: (tab) => this.getTabText(tab),
      getDefaults: () => ({
        encoding: this.settings.defaultEncoding,
        lineEnding: this.settings.defaultLineEnding,
      }),
      isTocVisible: () => !this.elTocSidebar.classList.contains("hidden"),
      openFilePath: (path, opts) => this.openFilePath(path, opts),
      activateTab: (tabId) => this.activateTab(tabId),
      refreshWorkspacePath: (path) => this.ws.refreshForPath(path),
      scheduleDraftSave: (tab) => this.scheduleDraftSave(tab),
      onTabsDirtyChanged: () => {
        this.renderTabBar();
        this.updateWindowTitle();
      },
    });

    this.applySettingsToRuntime();
    this.ws.applyVisibility();
    if (this.ws.open && this.ws.dir) {
      void this.ws.openFolder(this.ws.dir, true);
    } else {
      this.ws.render();
    }
    if (this.ws.dir) {
      void this.nav.refreshWorkspaceFileIndex(false);
    }
    this.bindUiEvents();
    this.nav.bindEvents();
    await this.bindTauriListeners();
    await this.restoreSessionAndLaunchArgs();
    await this.updateMaximizeButtonIcon();
  }

  private injectThemeStyles(): void {
    this.themeMdStyleEl = document.createElement("style");
    this.themeMdStyleEl.id = "theme-markdown-css";
    this.themeHljsStyleEl = document.createElement("style");
    this.themeHljsStyleEl.id = "theme-hljs-css";
    document.head.appendChild(this.themeMdStyleEl);
    document.head.appendChild(this.themeHljsStyleEl);
  }

  private applySettingsToRuntime(): void {
    const prevLocale = getLocale();
    const nextLocale = resolveLocale(this.settings.language);
    const localeChanged = !this.i18nInitialized || prevLocale !== nextLocale;
    setLocale(nextLocale);
    if (localeChanged) {
      this.i18nInitialized = true;
      applyI18nToDom();
      this.ws?.render();
    }

    this.activeTheme = resolveTheme(this.settings.themePreference);
    document.documentElement.setAttribute("data-theme", this.activeTheme);
    document.documentElement.setAttribute("data-scheme", this.settings.colorScheme);
    document.documentElement.style.setProperty(
      "--doc-max-width",
      DOC_WIDTH_MAP[this.settings.docWidth] ?? "920px"
    );
    const { markdownCss, hljsCss } = getThemeStylesCss(this.activeTheme);
    this.themeMdStyleEl.textContent = markdownCss;
    this.themeHljsStyleEl.textContent = hljsCss;

    this.elPreviewContent.style.fontSize = `${this.settings.previewFontSize}px`;
    this.elComparePreviewContent.style.fontSize = `${this.settings.previewFontSize}px`;
    this.elBtnTheme.innerHTML = this.activeTheme === "dark" ? MOON_ICON_SVG : SUN_ICON_SVG;
    this.elBtnTheme.removeAttribute("title");
    this.elBtnTheme.dataset.tooltip =
      this.activeTheme === "dark" ? t("titlebar.themeDark") : t("titlebar.themeLight");

    this.sync.setEnabled(this.settings.syncScroll);
    this.applyTocVisibility();
    this.applySplitPercent(this.settings.splitPercent);
    if (!this.settings.autoSave) {
      for (const timer of this.autoSaveTimers.values()) {
        window.clearTimeout(timer);
      }
      this.autoSaveTimers.clear();
    }
    this.editor.applyAppearance(this.getEditorAppearance());
    this.compareEditor.applyAppearance(
      this.getEditorAppearance({ viewMode: "editor", docPath: null })
    );

    const active = this.store.getActiveTab();
    if (active) {
      void this.preview
        .render(this.getTabText(active), active.filePath, this.activeTheme)
        .then(() => this.sync.invalidateAnchors());
      if (localeChanged) {
        this.updateStatusBar(active);
        this.updateStats(this.getTabText(active));
        this.elStatusCursor.textContent = t("status.cursor", this.cursorPos);
        this.updateExternalBanner(active);
        this.renderTabBar();
        this.renderTocOutline();
      }
    } else if (localeChanged) {
      this.elStatusCursor.textContent = t("status.cursor", this.cursorPos);
      this.updateStats("");
    }
    if (localeChanged) {
      this.settingsModal?.refreshLabels();
    }
    if (this.compare?.active) {
      this.compare.renderRightPane();
    }
  }

  private applyTocVisibility(): void {
    const active = this.store.getActiveTab();
    const canShow =
      !this.compare?.active &&
      this.settings.showTocOutline &&
      (!active || active.viewMode !== "editor");
    this.elTocSidebar.classList.toggle("hidden", !canShow);
    this.elBtnTocToggle.classList.toggle("active", this.settings.showTocOutline);
    if (canShow) {
      this.nav?.scheduleBacklinksRefresh(false);
    }
  }

  private applySplitPercent(percent: number): void {
    this.settings.splitPercent = Math.max(20, Math.min(80, percent));
    if (this.compare?.active) {
      this.elEditorPane.style.flex = "";
      this.elPreviewPane.style.flex = "";
      return;
    }
    const active = this.store.getActiveTab();
    if (!active || active.viewMode === "split") {
      this.elEditorPane.style.flex = `0 0 ${this.settings.splitPercent}%`;
      this.elPreviewPane.style.flex = "1 1 0%";
    }
  }

  private applyViewMode(mode: ViewMode): void {
    if (!this.compare?.active) {
      const active = this.store.getActiveTab();
      if (active) {
        active.viewMode = mode;
      }
    }
    this.elWorkspace.classList.remove(
      "view-wysiwyg",
      "view-editor",
      "view-split",
      "view-preview"
    );
    this.elWorkspace.classList.add(`view-${mode}`);
    document.querySelectorAll<HTMLButtonElement>(".seg-icon-btn[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === mode);
    });
    if (mode === "split" && !this.compare?.active) {
      this.applySplitPercent(this.settings.splitPercent);
    } else {
      this.elEditorPane.style.flex = "";
      this.elPreviewPane.style.flex = "";
    }
    this.editor.applyAppearance(this.getEditorAppearance());
    window.requestAnimationFrame(() => this.editor.view.requestMeasure());
    if (mode === "wysiwyg" && !this.compare?.active) {
      this.currentHeadings = extractTocHeadings(this.editor.view.state.doc.toString());
      this.collapsedHeadingIndexes.clear();
      this.renderTocOutline();
    } else if ((mode === "split" || mode === "preview") && !this.compare?.active) {
      this.schedulePreviewRender();
    }
    this.applyTocVisibility();
    this.positionFloatingToolbar(null);
    this.persistSession();
  }

  private toggleFocusMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.focusMode;
    this.focusMode = next;
    this.elApp.classList.toggle("is-focus-mode", next);
    this.elFocusExitPill.classList.toggle("hidden", !next);
    this.refreshLayout();
  }

  private persistSession(): void {
    this.session?.persistSession();
  }

  private async flushAllDrafts(): Promise<void> {
    await this.session?.flushAllDrafts();
  }

  private createTab(opts: {
    id?: string;
    title?: string;
    filePath?: string | null;
    content?: string;
    savedContent?: string;
    encoding?: string;
    lineEnding?: string;
    viewMode?: ViewMode;
    isDirty?: boolean;
    scrollTop?: number;
  }): TabDoc {
    const id = opts.id ?? `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const content = opts.content ?? "";
    const defaultView = opts.filePath
      ? this.settings.defaultOpenViewMode
      : this.settings.defaultNewViewMode;
    const resolvedViewMode = opts.viewMode ?? defaultView;
    const tab: TabDoc = {
      id,
      title:
        opts.title ??
        (opts.filePath ? extractFileName(opts.filePath) : this.store.nextUntitledTitle()),
      filePath: opts.filePath ?? null,
      savedContent: opts.savedContent ?? content,
      isDirty: opts.isDirty ?? false,
      encoding: opts.encoding ?? this.settings.defaultEncoding,
      lineEnding: opts.lineEnding ?? this.settings.defaultLineEnding,
      viewMode: resolvedViewMode,
      editorState: this.editor.createState(
        content,
        this.getEditorAppearance({ viewMode: resolvedViewMode, docPath: opts.filePath ?? null })
      ),
      externalModified: false,
      scrollTop: opts.scrollTop ?? 0,
    };
    this.store.addTab(tab, false);
    if (this.compare.active) this.compare.populateSelects();
    return tab;
  }

  private activateTab(tabId: string): void {
    flushActiveTableCell(this.editor.view);
    if (this.mountedTabId && this.mountedTabId !== tabId) {
      const prevMounted = this.store.tabs.find((t) => t.id === this.mountedTabId);
      if (prevMounted) {
        prevMounted.editorState = this.editor.view.state;
        prevMounted.scrollTop = this.elPreviewPane.scrollTop;
      }
    }

    const next = this.store.tabs.find((t) => t.id === tabId);
    if (!next) return;

    if (this.compare.active && next.id === this.compare.mountedTabId) {
      this.compare.flushMountedEditor();
      this.compare.rightMode = "preview";
    }

    this.positionFloatingToolbar(null);
    this.selectionStats = { chars: 0, lines: 0 };
    this.isSwappingTab = true;
    try {
      this.mountedTabId = next.id;
      this.store.activeTabId = next.id;
      this.editor.swapState(next.editorState, this.getEditorAppearance());
    } finally {
      this.isSwappingTab = false;
    }

    if (this.compare.active) {
      this.compare.populateSelects();
      this.applyViewMode(this.compare.leftMode);
      this.compare.renderRightPane();
      this.compare.scheduleDiffUpdate(true);
    } else {
      this.applyViewMode(next.viewMode);
    }

    this.renderTabBar();
    this.ws.render();
    this.updateStatusBar(next);
    this.updateWindowTitle();
    this.updateExternalBanner(next);

    const text = next.editorState.doc.toString();
    this.updateStats(text);
    if (this.compare.active || (next.viewMode !== "wysiwyg" && next.viewMode !== "editor")) {
      void this.preview.render(text, next.filePath, this.activeTheme).then(() => {
        this.sync.invalidateAnchors();
        if (this.store.activeTabId === next.id) {
          this.sync.suppressBriefly(300);
          this.elPreviewPane.scrollTop = next.scrollTop;
          this.updateActiveTocItem();
        }
      });
    }
    if (next.viewMode !== "preview" && !this.renamingTabId) {
      this.editor.view.focus();
    }
    this.nav?.scheduleBacklinksRefresh(false);
    this.persistSession();
  }

  private async openFilePath(
    filePath: string,
    options?: {
      line?: number | null;
      previewOnly?: boolean;
      explicitViewMode?: ViewMode;
      scrollTop?: number;
      skipActivate?: boolean;
    }
  ): Promise<TabDoc | null> {
    const existing = this.store.findByPath(filePath);
    if (existing) {
      if (options?.previewOnly) {
        existing.viewMode = "preview";
      } else if (options?.explicitViewMode) {
        existing.viewMode = options.explicitViewMode;
      }
      if (!options?.skipActivate) {
        this.activateTab(existing.id);
        if (options?.line) {
          this.editor.jumpToLine(options.line);
        }
      }
      return existing;
    }

    try {
      const res = await invoke<FileReadResult>("read_markdown_file", { path: filePath });
      const targetView = options?.previewOnly
        ? "preview"
        : options?.explicitViewMode ?? this.settings.defaultOpenViewMode;

      const tab = this.createTab({
        title: extractFileName(res.path),
        filePath: res.path,
        content: res.content,
        savedContent: res.content,
        encoding: res.encoding,
        lineEnding: res.lineEnding,
        viewMode: targetView,
        isDirty: !res.exists,
        scrollTop: options?.scrollTop ?? 0,
      });

      // Replace single pristine empty untitled tab when opening first file interactively
      if (!options?.skipActivate && this.store.tabs.length === 2) {
        const first = this.store.tabs[0];
        const firstText = this.getTabText(first);
        if (!first.filePath && !first.isDirty && firstText.length === 0) {
          if (this.mountedTabId === first.id) {
            this.mountedTabId = null;
          }
          this.store.removeTab(first.id);
        }
      }

      if (res.exists) {
        pushRecentFile(res.path);
      }
      if (!options?.skipActivate) {
        this.activateTab(tab.id);
        if (options?.line) {
          this.editor.jumpToLine(options.line);
        }
      } else {
        this.persistSession();
      }
      return tab;
    } catch (err) {
      if (!options?.skipActivate) {
        await message(t("dialog.openFail", { err: String(err) }), {
          title: "LiteMark",
          kind: "error",
        });
      }
      return null;
    }
  }

  private async saveTab(tab: TabDoc, saveAs = false): Promise<boolean> {
    if (tab.id === this.mountedTabId) {
      flushActiveTableCell(this.editor.view);
    }
    let targetPath = tab.filePath;
    if (!targetPath || saveAs) {
      const picked = await saveDialog({
        title: t("dialog.saveTitle"),
        defaultPath: targetPath ?? `${tab.title}.md`,
        filters: [
          { name: t("dialog.openFilterMd"), extensions: ["md", "markdown", "mdown"] },
          { name: t("dialog.openFilterAll"), extensions: ["*"] },
        ],
      });
      if (!picked) return false;
      targetPath = picked;
    }

    const content = this.getTabText(tab);
    this.cancelDraftTimer(tab.id);

    try {
      await invoke("write_markdown_file", {
        path: targetPath,
        content,
        encoding: tab.encoding,
        lineEnding: tab.lineEnding,
      });
      tab.filePath = targetPath;
      tab.title = extractFileName(targetPath);
      tab.savedContent = content;
      tab.isDirty = false;
      tab.externalModified = false;
      this.cancelAutoSaveTimer(tab.id);
      pushRecentFile(targetPath);
      void invoke("clear_draft", { tabId: tab.id });
      this.renderTabBar();
      this.updateStatusBar(tab);
      this.updateWindowTitle();
      this.updateExternalBanner(tab);
      if (this.compare.active) this.compare.populateSelects();
      this.ws.refreshForPath(targetPath);
      this.nav?.scheduleBacklinksRefresh(false);
      this.persistSession();
      return true;
    } catch (err) {
      await message(t("dialog.saveFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
      return false;
    }
  }

  private async closeTab(tabId: string, skipDirtyConfirm = false): Promise<void> {
    const tab = this.store.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    if (tab.isDirty && !skipDirtyConfirm) {
      const text = this.getTabText(tab);
      if (tab.filePath || text.trim().length > 0) {
        const shouldSave = await confirm(t("dialog.closeConfirm", { title: tab.title }), {
          title: "LiteMark",
          kind: "warning",
          okLabel: t("dialog.saveAndClose"),
          cancelLabel: t("dialog.discard"),
        });
        if (shouldSave) {
          const ok = await this.saveTab(tab, false);
          if (!ok) return;
        }
      }
    }

    this.cancelDraftTimer(tab.id);
    this.cancelAutoSaveTimer(tab.id);
    if (tab.filePath) {
      void invoke("unwatch_markdown_file", { path: tab.filePath });
    }
    void invoke("clear_draft", { tabId: tab.id });

    if (this.mountedTabId === tab.id) {
      this.mountedTabId = null;
    }
    if (this.compare.mountedTabId === tab.id) {
      this.compare.mountedTabId = null;
    }

    const { nextActiveId } = this.store.removeTab(tabId);
    if (this.compare.rightTabId === tabId) {
      this.compare.rightTabId = nextActiveId;
    }
    if (this.compare.active) {
      this.compare.populateSelects();
      this.compare.renderRightPane();
    }

    if (nextActiveId) {
      if (nextActiveId === this.mountedTabId) {
        this.renderTabBar();
        this.persistSession();
      } else {
        this.activateTab(nextActiveId);
      }
    } else {
      const fresh = this.createTab({});
      this.activateTab(fresh.id);
    }
  }

  private reopenLastClosedTab(): void {
    const snap = this.store.closedHistory.pop();
    if (!snap) return;
    if (snap.filePath) {
      void this.openFilePath(snap.filePath, { explicitViewMode: snap.viewMode });
      return;
    }
    const tab = this.createTab({
      title: snap.title,
      content: snap.content,
      savedContent: "",
      encoding: snap.encoding,
      lineEnding: snap.lineEnding,
      viewMode: snap.viewMode,
      isDirty: snap.content.length > 0,
    });
    this.activateTab(tab.id);
  }

  private startTabRename(tabId: string): void {
    this.renamingTabId = tabId;
    this.renderTabBar();
  }

  private async closeMultipleTabs(tabIds: string[], skipDirtyConfirm = false): Promise<void> {
    for (const id of [...tabIds]) {
      await this.closeTab(id, skipDirtyConfirm);
    }
  }

  private async commitTabRename(tabId: string, rawName: string): Promise<void> {
    this.renamingTabId = null;
    const tab = this.store.tabs.find((t) => t.id === tabId);
    if (!tab) {
      this.renderTabBar();
      return;
    }
    const cleaned = rawName.trim().replace(/[<>:"/\\|?*]/g, "");
    if (!cleaned || cleaned === tab.title) {
      this.renderTabBar();
      return;
    }

    if (!tab.filePath) {
      tab.title = cleaned;
      this.renderTabBar();
      if (tab.id === this.store.activeTabId) {
        this.updateStatusBar(tab);
        this.updateWindowTitle();
      }
      this.scheduleDraftSave(tab);
      return;
    }

    await this.renameFileOnDisk(tab.filePath, cleaned, tab.title);
  }

  private async renameFileOnDisk(
    oldPath: string,
    rawName: string,
    fallbackSourceTitle?: string
  ): Promise<string | null> {
    const cleaned = rawName.trim().replace(/[<>:"/\\|?*]/g, "");
    const oldTitle = fallbackSourceTitle ?? extractFileName(oldPath);
    if (!cleaned || cleaned === oldTitle) {
      this.renderTabBar();
      return null;
    }

    const sepIdx = Math.max(oldPath.lastIndexOf("\\"), oldPath.lastIndexOf("/"));
    const dir = sepIdx >= 0 ? oldPath.slice(0, sepIdx + 1) : "";
    let finalName = cleaned;
    if (!finalName.includes(".")) {
      const dotIdx = oldTitle.lastIndexOf(".");
      if (dotIdx > 0) finalName += oldTitle.slice(dotIdx);
    }
    const newPath = `${dir}${finalName}`;
    if (newPath.toLowerCase() === oldPath.toLowerCase()) {
      this.renderTabBar();
      return null;
    }

    try {
      const actualPath = await invoke<string>("rename_markdown_file", { oldPath, newPath });
      const normOld = oldPath.replace(/\\/g, "/").toLowerCase();
      for (const tab of this.store.tabs) {
        if (tab.filePath && tab.filePath.replace(/\\/g, "/").toLowerCase() === normOld) {
          tab.filePath = actualPath;
          tab.title = extractFileName(actualPath);
        }
      }
      pushRecentFile(actualPath);
      this.renderTabBar();
      const active = this.store.getActiveTab();
      if (active) {
        this.updateStatusBar(active);
        this.updateWindowTitle();
      }
      if (this.compare.active) {
        this.compare.populateSelects();
      }
      this.ws.refreshForPath(oldPath);
      this.ws.refreshForPath(actualPath);
      this.persistSession();
      return actualPath;
    } catch (err) {
      this.renderTabBar();
      await message(t("dialog.renameFail", { err: String(err) }), {
        title: t("dialog.renameTitle"),
        kind: "error",
      });
      return null;
    }
  }

  private cancelAutoSaveTimer(tabId: string): void {
    const existing = this.autoSaveTimers.get(tabId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.autoSaveTimers.delete(tabId);
    }
  }

  private scheduleAutoSave(tab: TabDoc): void {
    this.cancelAutoSaveTimer(tab.id);
    if (!this.settings.autoSave || !tab.filePath || tab.externalModified || tab.readOnly || !tab.isDirty) {
      return;
    }
    const tabId = tab.id;
    const timer = window.setTimeout(() => {
      this.autoSaveTimers.delete(tabId);
      const current = this.store.tabs.find((t) => t.id === tabId);
      if (
        this.settings.autoSave &&
        current &&
        current.isDirty &&
        current.filePath &&
        !current.externalModified &&
        !current.readOnly
      ) {
        void this.saveTab(current, false);
      }
    }, 1500);
    this.autoSaveTimers.set(tabId, timer);
  }

  private adjustFontZoom(delta: number | "reset"): void {
    const prevEditor = this.settings.editorFontSize;
    const prevPreview = this.settings.previewFontSize;
    if (delta === "reset") {
      this.settings.editorFontSize = 14;
      this.settings.previewFontSize = 15;
    } else {
      this.settings.editorFontSize = Math.max(11, Math.min(28, this.settings.editorFontSize + delta));
      this.settings.previewFontSize = Math.max(11, Math.min(28, this.settings.previewFontSize + delta));
    }

    if (
      this.settings.editorFontSize !== prevEditor ||
      this.settings.previewFontSize !== prevPreview ||
      delta === "reset"
    ) {
      // Fast font-size-only runtime update keeps Ctrl+Wheel butter-smooth at 60fps
      this.elPreviewContent.style.fontSize = `${this.settings.previewFontSize}px`;
      this.elComparePreviewContent.style.fontSize = `${this.settings.previewFontSize}px`;
      this.editor.applyAppearance(this.getEditorAppearance());
      this.compareEditor.applyAppearance(
        this.getEditorAppearance({ viewMode: "editor", docPath: null })
      );

      if (this.zoomSaveTimer !== null) window.clearTimeout(this.zoomSaveTimer);
      this.zoomSaveTimer = window.setTimeout(() => {
        this.zoomSaveTimer = null;
        saveUserSettings(this.settings);
      }, 200);
    }

    const active = this.store.getActiveTab();
    const shownSize =
      !this.compare?.active && (active?.viewMode === "wysiwyg" || active?.viewMode === "preview")
        ? this.settings.previewFontSize
        : this.settings.editorFontSize;
    this.elZoomToast.textContent = t("zoom.toast", { size: shownSize });
    this.elZoomToast.classList.remove("hidden");
    if (this.zoomToastTimer !== null) window.clearTimeout(this.zoomToastTimer);
    this.zoomToastTimer = window.setTimeout(() => {
      this.zoomToastTimer = null;
      this.elZoomToast.classList.add("hidden");
    }, 900);
  }

  private async revealInExplorer(path: string): Promise<void> {
    try {
      await invoke("reveal_in_explorer", { path });
    } catch (err) {
      await message(t("ctx.explorerFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private async trashPathAndCloseTabs(targetPath: string, isDir: boolean): Promise<void> {
    const normTarget = targetPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const affectedTabs = this.store.tabs.filter((tab) => {
      if (!tab.filePath) return false;
      const normTab = tab.filePath.replace(/\\/g, "/").toLowerCase();
      return isDir ? normTab.startsWith(`${normTarget}/`) : normTab === normTarget;
    });
    const hasDirty = affectedTabs.some((tab) => tab.isDirty);
    const prompt =
      t("ctx.trashConfirm", { name: extractFileName(targetPath) }) +
      (hasDirty ? t("ctx.trashDirtyWarn") : "");

    const ok = await confirm(prompt, {
      title: t("ctx.moveToTrash"),
      kind: "warning",
    });
    if (!ok) return;

    try {
      await invoke("move_to_trash", { path: targetPath });
      if (affectedTabs.length > 0) {
        await this.closeMultipleTabs(
          affectedTabs.map((tab) => tab.id),
          true
        );
      }
      if (isDir) {
        this.ws.handleDirRemoved(targetPath);
      }
      this.ws.refreshForPath(targetPath);
    } catch (err) {
      await message(t("ctx.trashFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private openTabContextMenu(e: MouseEvent, tab: TabDoc): void {
    e.preventDefault();
    e.stopPropagation();
    const idx = this.store.tabs.findIndex((item) => item.id === tab.id);
    const otherIds = this.store.tabs.filter((item) => item.id !== tab.id).map((item) => item.id);
    const rightIds = idx >= 0 ? this.store.tabs.slice(idx + 1).map((item) => item.id) : [];

    const entries: ContextMenuEntry[] = [
      {
        label: t("ctx.closeTab"),
        onSelect: () => this.closeTab(tab.id),
      },
      {
        label: t("ctx.closeOthers"),
        disabled: otherIds.length === 0,
        onSelect: () => this.closeMultipleTabs(otherIds),
      },
      {
        label: t("ctx.closeRight"),
        disabled: rightIds.length === 0,
        onSelect: () => this.closeMultipleTabs(rightIds),
      },
      { separator: true },
      {
        label: t("ctx.rename"),
        onSelect: () => this.startTabRename(tab.id),
      },
    ];

    if (tab.filePath) {
      const targetPath = tab.filePath;
      entries.push(
        {
          label: t("ctx.revealExplorer"),
          onSelect: () => this.revealInExplorer(targetPath),
        },
        {
          label: t("ctx.copyPath"),
          onSelect: () => navigator.clipboard?.writeText(targetPath),
        },
        { separator: true },
        {
          label: t("ctx.moveToTrash"),
          danger: true,
          onSelect: () => this.trashPathAndCloseTabs(targetPath, false),
        }
      );
    }

    this.contextMenu.show(e.clientX, e.clientY, entries);
  }

  private openEditorContextMenu(e: MouseEvent): void {
    const active = this.store.getActiveTab();
    const isReadOnly = Boolean(active?.readOnly);
    const activeCell = getActiveTableCellInput(this.editor.view);
    const sel = this.editor.view.state.selection.main;
    const selectedText = activeCell
      ? activeCell.value.slice(activeCell.selectionStart ?? 0, activeCell.selectionEnd ?? 0)
      : this.editor.view.state.sliceDoc(sel.from, sel.to);
    const hasSelection = selectedText.length > 0;

    const entries: ContextMenuEntry[] = [
      {
        label: t("ctx.cut"),
        disabled: isReadOnly || !hasSelection,
        onSelect: () => {
          void navigator.clipboard?.writeText(selectedText);
          if (activeCell) {
            const start = activeCell.selectionStart ?? 0;
            const end = activeCell.selectionEnd ?? start;
            activeCell.setRangeText("", start, end, "end");
            activeCell.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            this.editor.view.dispatch({
              changes: { from: sel.from, to: sel.to, insert: "" },
              userEvent: "delete.cut",
            });
          }
        },
      },
      {
        label: t("ctx.copy"),
        disabled: !hasSelection,
        onSelect: () => navigator.clipboard?.writeText(selectedText),
      },
      {
        label: t("ctx.paste"),
        disabled: isReadOnly,
        onSelect: async () => {
          try {
            const text = await navigator.clipboard.readText();
            if (!text) return;
            if (activeCell) {
              const start = activeCell.selectionStart ?? activeCell.value.length;
              const end = activeCell.selectionEnd ?? activeCell.value.length;
              activeCell.setRangeText(text, start, end, "end");
              activeCell.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              this.editor.insertPlainText(text);
            }
          } catch {
            // Clipboard permission denied
          }
        },
      },
      {
        label: t("ctx.pastePlain"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("edit:paste-plain"),
      },
      {
        label: t("toolbar.copyRichText"),
        onSelect: () => this.executeCommand("edit:copy-rich-text"),
      },
      {
        label: t("ctx.selectAll"),
        onSelect: () => {
          if (activeCell) {
            activeCell.select();
          } else {
            this.editor.view.dispatch({
              selection: { anchor: 0, head: this.editor.view.state.doc.length },
            });
            this.editor.view.focus();
          }
        },
      },
      { separator: true },
      {
        label: t("ctx.formatBold"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:bold"),
      },
      {
        label: t("ctx.formatItalic"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:italic"),
      },
      {
        label: t("ctx.formatHighlight"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:highlight"),
      },
      {
        label: t("ctx.formatCode"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:code"),
      },
      {
        label: t("ctx.formatLink"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:link"),
      },
      { separator: true },
      {
        label: t("ctx.findReplace"),
        onSelect: () => this.executeCommand("edit:find"),
      },
      {
        label: t("ctx.insertTable"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("table:insert"),
      },
      {
        label: t("ctx.insertCodeBlock"),
        disabled: isReadOnly,
        onSelect: () => this.executeCommand("fmt:codeblock"),
      },
    ];

    this.contextMenu.show(e.clientX, e.clientY, entries);
  }

  private openPreviewContextMenu(e: MouseEvent): void {
    const active = this.store.getActiveTab();
    const selectedText = window.getSelection()?.toString() ?? "";
    const entries: ContextMenuEntry[] = [
      {
        label: t("ctx.copy"),
        disabled: selectedText.length === 0,
        onSelect: () => navigator.clipboard?.writeText(selectedText),
      },
      {
        label: t("toolbar.copyRichText"),
        onSelect: () => this.executeCommand("edit:copy-rich-text"),
      },
      {
        label: t("ctx.selectAll"),
        onSelect: () => {
          const range = document.createRange();
          range.selectNodeContents(this.elPreviewContent);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        },
      },
      { separator: true },
    ];

    if (active?.viewMode === "preview") {
      entries.push({
        label: t("ctx.switchToEdit"),
        onSelect: () => this.executeCommand("view:wysiwyg"),
      });
    }
    entries.push({
      label: t("toolbar.exportPdf"),
      onSelect: () => this.executeCommand("export:pdf"),
    });

    this.contextMenu.show(e.clientX, e.clientY, entries);
  }

  private async handlePastedImage(fileName: string, dataUrl: string): Promise<void> {
    const active = this.store.getActiveTab();
    if (!active || active.readOnly) return;
    try {
      const relOrPath = await invoke<string>("save_image_asset", {
        docPath: active.filePath,
        suggestedName: fileName,
        base64Data: dataUrl,
        assetsDir: this.settings.imageAssetsDir,
      });
      insertSnippetAtCursor(this.editor.view, formatMarkdownImageSnippet("image", relOrPath));
    } catch (err) {
      await message(t("dialog.pasteImgFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private async handleDroppedImage(sourcePath: string): Promise<void> {
    const active = this.store.getActiveTab();
    if (!active) return;
    try {
      const relOrPath = await invoke<string>("save_image_from_path", {
        docPath: active.filePath,
        sourcePath,
        assetsDir: this.settings.imageAssetsDir,
      });
      const alt = extractFileName(sourcePath).replace(/\.[^.]+$/, "") || "image";
      insertSnippetAtCursor(this.editor.view, formatMarkdownImageSnippet(alt, relOrPath));
    } catch (err) {
      await message(t("dialog.pasteImgFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private schedulePreviewRender(): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
    }
    const active = this.store.getActiveTab();
    if (!active) return;
    const len = this.editor.view.state.doc.length;
    const delay = len > 40000 ? 180 : len > 10000 ? 80 : 25;

    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = null;
      const cur = this.store.getActiveTab();
      if (!cur || cur.id !== this.mountedTabId) return;
      const text = this.editor.view.state.doc.toString();
      if (!this.compare.active && cur.viewMode === "wysiwyg") {
        this.currentHeadings = extractTocHeadings(text);
        this.renderTocOutline();
        return;
      }
      if (!this.compare.active && cur.viewMode === "editor") {
        return;
      }
      void this.preview
        .render(text, cur.filePath, this.activeTheme)
        .then(() => this.sync.invalidateAnchors());
    }, delay);
  }

  private scheduleDraftSave(tab: TabDoc): void {
    this.session?.scheduleDraftSave(tab);
  }

  private async restoreSessionAndLaunchArgs(): Promise<void> {
    this.session.isRestoring = true;
    let preferredTabId: string | null = null;
    try {
      preferredTabId = await this.session.restoreSavedTabsAndDrafts();

      const launch = await invoke<CliLaunchAction | null>("get_initial_launch_action");
      if (
        launch &&
        (launch.files.length > 0 ||
          launch.newTab ||
          launch.workspaceDir ||
          launch.stdinContent != null)
      ) {
        this.session.isRestoring = false;
        await this.applyCliLaunchAction(launch);
        this.session.pruneStaleDrafts();
        return;
      }
    } finally {
      this.session.isRestoring = false;
    }

    this.session.pruneStaleDrafts();

    if (this.store.tabs.length === 0) {
      const fresh = this.createTab({});
      this.activateTab(fresh.id);
    } else {
      this.activateTab(preferredTabId ?? this.store.tabs[0].id);
    }
  }

  private async applyCliLaunchAction(action: CliLaunchAction): Promise<void> {
    if (action.workspaceDir) {
      await this.ws.openFolder(action.workspaceDir);
      void this.nav.refreshWorkspaceFileIndex(true);
      this.nav.scheduleBacklinksRefresh(true);
    }
    if (this.compare.active && action.files.length > 0 && !action.diffMode) {
      this.compare.toggle(false);
    }
    const opened: TabDoc[] = [];
    for (const target of action.files) {
      const tab = await this.openFilePath(target.path, {
        line: target.line,
        previewOnly: action.previewOnly,
      });
      if (tab) opened.push(tab);
    }
    if (action.diffMode && opened.length >= 2) {
      this.activateTab(opened[0].id);
      this.compare.rightTabId = opened[1].id;
      this.compare.toggle(true);
    }
    if (action.stdinContent != null) {
      const pipedTab = this.createTab({
        content: action.stdinContent,
        savedContent: "",
        viewMode: action.previewOnly ? "preview" : this.settings.defaultNewViewMode,
        isDirty: false,
      });
      this.activateTab(pipedTab.id);
    }
    if (action.newTab || this.store.tabs.length === 0) {
      const fresh = this.createTab({});
      this.activateTab(fresh.id);
    }
  }

  private renderTocOutline(): void {
    this.elTocList.innerHTML = "";
    if (this.currentHeadings.length === 0) {
      this.elTocList.innerHTML = `<div class="toc-empty">${t("toc.empty")}</div>`;
      return;
    }

    const query = this.tocFilterQuery.trim().toLowerCase();
    const minLevel = Math.min(...this.currentHeadings.map((h) => h.level));
    let hiddenBelowLevel: number | null = null;
    let renderedCount = 0;

    this.currentHeadings.forEach((item, idx) => {
      if (query) {
        if (!item.text.toLowerCase().includes(query)) return;
      } else if (hiddenBelowLevel !== null) {
        if (item.level > hiddenBelowLevel) return;
        hiddenBelowLevel = null;
      }

      const next = this.currentHeadings[idx + 1];
      const hasChildren = !query && Boolean(next && next.level > item.level);
      const isCollapsed = !query && this.collapsedHeadingIndexes.has(idx);
      if (hasChildren && isCollapsed) hiddenBelowLevel = item.level;

      const row = document.createElement("div");
      row.className = "toc-item";
      row.dataset.headingId = item.id;
      row.style.paddingLeft = `${6 + (item.level - minLevel) * 12}px`;

      if (hasChildren) {
        const foldBtn = document.createElement("button");
        foldBtn.className = "toc-fold-btn";
        foldBtn.textContent = isCollapsed ? "▸" : "▾";
        foldBtn.title = isCollapsed ? t("toc.expandSub") : t("toc.collapseSub");
        foldBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (this.collapsedHeadingIndexes.has(idx)) {
            this.collapsedHeadingIndexes.delete(idx);
          } else {
            this.collapsedHeadingIndexes.add(idx);
          }
          this.renderTocOutline();
        });
        row.appendChild(foldBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "toc-fold-spacer";
        row.appendChild(spacer);
      }

      const label = document.createElement("span");
      label.className = "toc-label";
      label.textContent = item.text;
      label.title = item.text;
      row.appendChild(label);

      const jumpToHeading = () => {
        this.nav.recordCurrentPosition();
        const active = this.store.getActiveTab();
        if (!this.compare.active && active?.viewMode === "wysiwyg" && item.line) {
          this.editor.jumpToLine(item.line);
        } else {
          this.preview.scrollToAnchor(item.id);
        }
        this.setTocActiveItem(item.id);
        this.nav.recordCurrentPosition();
      };

      row.addEventListener("click", jumpToHeading);
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.contextMenu.show(e.clientX, e.clientY, [
          {
            label: t("ctx.tocJump"),
            onSelect: jumpToHeading,
          },
          {
            label: t("ctx.tocCopyAnchor"),
            onSelect: () => {
              void navigator.clipboard?.writeText(`[${item.text}](#${item.id})`);
            },
          },
        ]);
      });

      this.elTocList.appendChild(row);
      renderedCount += 1;
    });

    if (renderedCount === 0 && query) {
      this.elTocList.innerHTML = `<div class="toc-empty">${t("toc.emptyMatch")}</div>`;
      return;
    }

    this.updateActiveTocItem();
  }

  private setTocActiveItem(headingId: string): void {
    this.elTocList.querySelectorAll<HTMLElement>(".toc-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.headingId === headingId);
    });
  }

  private updateActiveTocItem(overrideLine?: number): void {
    if (this.currentHeadings.length === 0 || this.elTocSidebar.classList.contains("hidden")) {
      return;
    }
    const active = this.store.getActiveTab();
    if (!this.compare.active && active?.viewMode === "wysiwyg") {
      const refLine = overrideLine ?? this.cursorPos.line;
      let activeId = this.currentHeadings[0]?.id ?? "";
      for (const h of this.currentHeadings) {
        if (h.line !== undefined && h.line <= refLine) {
          activeId = h.id;
        } else {
          break;
        }
      }
      if (activeId) {
        this.setTocActiveItem(activeId);
      }
      return;
    }
    const paneTop = this.elPreviewPane.getBoundingClientRect().top;
    let activeId = this.currentHeadings[0]?.id ?? "";
    for (const h of this.currentHeadings) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(h.id)
          : h.id;
      const el = this.elPreviewContent.querySelector<HTMLElement>(`[id="${escaped}"]`);
      if (el) {
        const top = el.getBoundingClientRect().top - paneTop;
        if (top <= 48) {
          activeId = h.id;
        } else {
          break;
        }
      }
    }
    if (activeId) {
      this.setTocActiveItem(activeId);
    }
  }

  private jumpToLineInActive(line: number): void {
    const active = this.store.getActiveTab();
    if (!active) return;
    const total = this.editor.view.state.doc.lines;
    const clamped = Math.max(1, Math.min(line, total));
    this.editor.jumpToLine(clamped);
    if (active.viewMode === "preview") {
      const targetEl = this.elPreviewContent.querySelector<HTMLElement>(
        `[data-line-start="${clamped - 1}"]`
      );
      targetEl?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      this.editor.view.focus();
    }
  }

  private openImageLightbox(src: string): void {
    this.lightboxSvgMarkup = "";
    this.elLightboxSvgStage.innerHTML = "";
    this.elLightboxSvgStage.classList.add("hidden");
    this.elLightboxControls.classList.add("hidden");
    this.elLightboxImg.src = src;
    this.elLightboxImg.classList.remove("hidden");
    this.elLightbox.classList.remove("hidden");
  }

  private openMermaidLightbox(svgMarkup: string): void {
    this.lightboxSvgMarkup = svgMarkup;
    this.lightboxScale = 1;
    this.elLightboxImg.classList.add("hidden");
    this.elLightboxSvgStage.innerHTML = svgMarkup;
    this.elLightboxSvgStage.classList.remove("hidden");
    this.elLightboxControls.classList.remove("hidden");
    const svg = this.elLightboxSvgStage.querySelector("svg") as SVGElement | null;
    if (svg) {
      const vb = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
      const vbW = vb && vb.length === 4 && Number.isFinite(vb[2]) && vb[2] > 0 ? vb[2] : 640;
      const maxInitial = Math.max(480, Math.round(window.innerWidth * 0.78));
      this.lightboxBaseWidth = Math.min(maxInitial, Math.max(Math.round(vbW * 1.35), 640));
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.maxWidth = "none";
      svg.style.height = "auto";
    }
    this.applyLightboxSvgScale();
    this.elLightbox.classList.remove("hidden");
  }

  private applyLightboxSvgScale(): void {
    const svg = this.elLightboxSvgStage.querySelector("svg") as SVGElement | null;
    if (svg) {
      svg.style.width = `${Math.round(this.lightboxBaseWidth * this.lightboxScale)}px`;
    }
    const resetBtn = document.getElementById("btn-lb-zoom-reset");
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(this.lightboxScale * 100)}%`;
    }
  }

  private closeLightbox(): void {
    this.elLightbox.classList.add("hidden");
    this.elLightboxSvgStage.innerHTML = "";
    this.lightboxSvgMarkup = "";
  }

  private positionFloatingToolbar(info: FloatingSelectionInfo | null): void {
    if (!info || !this.settings.showFloatingToolbar) {
      this.elFloatingBar.classList.add("hidden");
      return;
    }

    const active = this.store.getActiveTab();
    if (!this.compare.active && active?.viewMode === "preview") {
      this.elFloatingBar.classList.add("hidden");
      return;
    }

    this.elFloatingSelectionGroup.classList.toggle("hidden", !info.hasSelection && info.inTable);
    this.elFloatingTableGroup.classList.toggle("hidden", !info.inTable);
    this.elFloatingBar.classList.remove("hidden");

    const rect = this.elFloatingBar.getBoundingClientRect();
    const pad = 10;
    let left = info.left - rect.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - rect.width - pad, left));

    let top = info.top - rect.height - 10;
    if (top < 46) {
      top = Math.min(window.innerHeight - rect.height - 32, info.bottom + 10);
    }

    this.elFloatingBar.style.left = `${Math.round(left)}px`;
    this.elFloatingBar.style.top = `${Math.round(top)}px`;
  }

  private renderTabBar(): void {
    this.elTabsContainer.innerHTML = "";
    let activeEl: HTMLElement | null = null;

    for (const tab of this.store.tabs) {
      const btn = document.createElement("div");
      const isActive = tab.id === this.store.activeTabId;
      btn.className = `tab-item${isActive ? " active" : ""}`;
      btn.dataset.tabId = tab.id;
      btn.setAttribute("role", "tab");
      btn.title = t("tab.tooltip", { target: tab.filePath ?? tab.title });
      if (isActive) activeEl = btn;

      if (this.renamingTabId === tab.id) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "tab-rename-input";
        input.value = tab.title;
        let done = false;
        const finish = (commit: boolean) => {
          if (done) return;
          done = true;
          if (commit) {
            void this.commitTabRename(tab.id, input.value);
          } else {
            this.renamingTabId = null;
            this.renderTabBar();
          }
        };
        input.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Enter") finish(true);
          else if (e.key === "Escape") finish(false);
        });
        input.addEventListener("blur", () => finish(true));
        input.addEventListener("click", (e) => e.stopPropagation());
        input.addEventListener("dblclick", (e) => e.stopPropagation());
        btn.appendChild(input);
        this.elTabsContainer.appendChild(btn);
        window.requestAnimationFrame(() => {
          input.focus();
          const dotIdx = input.value.lastIndexOf(".");
          input.setSelectionRange(0, dotIdx > 0 ? dotIdx : input.value.length);
        });
        continue;
      }

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-title";
      titleSpan.textContent = tab.title;
      btn.appendChild(titleSpan);

      if (tab.isDirty) {
        const dot = document.createElement("span");
        dot.className = "tab-dirty";
        dot.title = t("tab.dirty");
        btn.appendChild(dot);
      }

      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.innerHTML = TAB_CLOSE_ICON_SVG;
      closeBtn.title = t("tab.close", {
        shortcut: this.settings.shortcuts["file:close"] ?? "Ctrl+W",
      });
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.closeTab(tab.id);
      });
      btn.appendChild(closeBtn);

      btn.addEventListener("click", () => {
        if (this.suppressNextTabClick) {
          this.suppressNextTabClick = false;
          return;
        }
        this.activateTab(tab.id);
      });
      btn.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
        const startX = e.clientX;
        let dragging = false;
        let dropTargetId: string | null = null;
        let dropAfter = false;

        const clearIndicators = () => {
          this.elTabsContainer.querySelectorAll<HTMLElement>(".tab-item").forEach((el) => {
            el.classList.remove("tab-dragging", "tab-drop-before", "tab-drop-after");
          });
        };

        const onMove = (ev: MouseEvent) => {
          if (!dragging && Math.abs(ev.clientX - startX) > 6) {
            dragging = true;
            btn.classList.add("tab-dragging");
          }
          if (!dragging) return;

          clearIndicators();
          btn.classList.add("tab-dragging");
          dropTargetId = null;

          const items = Array.from(
            this.elTabsContainer.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")
          );
          for (const itemEl of items) {
            const rect = itemEl.getBoundingClientRect();
            if (ev.clientX >= rect.left && ev.clientX <= rect.right) {
              const id = itemEl.dataset.tabId!;
              if (id !== tab.id) {
                dropTargetId = id;
                dropAfter = ev.clientX > rect.left + rect.width / 2;
                itemEl.classList.add(dropAfter ? "tab-drop-after" : "tab-drop-before");
              }
              break;
            }
          }
        };

        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          clearIndicators();
          if (dragging) {
            this.suppressNextTabClick = true;
            window.setTimeout(() => {
              this.suppressNextTabClick = false;
            }, 60);
            if (dropTargetId && this.store.reorderTab(tab.id, dropTargetId, dropAfter)) {
              this.renderTabBar();
              if (this.compare.active) this.compare.populateSelects();
              this.persistSession();
            }
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      btn.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.startTabRename(tab.id);
      });
      btn.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          void this.closeTab(tab.id);
        }
      });
      btn.addEventListener("contextmenu", (e) => this.openTabContextMenu(e, tab));

      this.elTabsContainer.appendChild(btn);
    }

    activeEl?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  private updateStatusBar(tab: TabDoc): void {
    this.elStatusPath.textContent =
      tab.filePath ?? t("status.draftSuffix", { title: tab.title });
    this.elBtnReadonly.textContent = tab.readOnly ? t("status.readonly") : t("status.editable");
    this.elBtnReadonly.classList.toggle("is-locked", Boolean(tab.readOnly));
    this.elEditorPane.classList.toggle("is-readonly", Boolean(tab.readOnly));
    this.elBtnEol.textContent = tab.lineEnding;
    this.elBtnEncoding.textContent = tab.encoding;
  }

  private updateStats(text: string): void {
    const chars = text.length;
    const lines = text.length === 0 ? 1 : text.split("\n").length;
    if (this.selectionStats.chars > 0) {
      this.elStatusStats.textContent = t("status.statsSelected", {
        selChars: this.selectionStats.chars,
        selLines: this.selectionStats.lines,
        chars,
        lines,
      });
      return;
    }
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const cjkChars = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
    const readingMins = Math.max(1, Math.ceil((words + cjkChars) / 300));
    this.elStatusStats.textContent = t("status.stats", { chars, lines, mins: readingMins });
  }

  private updateWindowTitle(): void {
    const active = this.store.getActiveTab();
    const title = active
      ? `${active.isDirty ? "● " : ""}${active.title} — LiteMark`
      : "LiteMark";
    void getCurrentWindow().setTitle(title);
  }

  private async updateMaximizeButtonIcon(): Promise<void> {
    try {
      const isMax = await getCurrentWindow().isMaximized();
      this.elBtnWinMax.innerHTML = isMax ? RESTORE_ICON_SVG : MAX_ICON_SVG;
    } catch {
      // Ignore
    }
  }

  private updateExternalBanner(tab: TabDoc): void {
    if (tab.externalModified && tab.filePath) {
      this.elExternalMsg.textContent = t("external.modified", { title: tab.title });
      this.elExternalBanner.classList.remove("hidden");
    } else {
      this.elExternalBanner.classList.add("hidden");
    }
  }

  private runFormatOrTableCell(
    cellAction: InputFormatAction,
    editorAction: () => void
  ): void {
    if (this.store.getActiveTab()?.readOnly) return;
    const activeInput = getActiveTableCellInput(this.editor.view);
    if (activeInput) {
      applyFormatToInputElement(activeInput, cellAction);
      return;
    }
    editorAction();
  }

  private runTableCommandWithCellFocus(mutation: TableMutation): void {
    if (this.store.getActiveTab()?.readOnly) return;
    const hadCell = getActiveTableCellInput(this.editor.view) !== null;
    flushActiveTableCell(this.editor.view);
    const res = runTableMutation(this.editor.view, mutation);
    if (hadCell && res) {
      focusTableCell(this.editor.view, res.startLine, res.targetRowIndex, res.targetColIndex);
    }
  }

  private async executeCommand(cmd: string): Promise<void> {
    this.closeAllDropdowns();
    const active = this.store.getActiveTab();
    if (
      active?.readOnly &&
      (cmd.startsWith("fmt:") ||
        cmd.startsWith("table:") ||
        cmd === "edit:indent" ||
        cmd === "edit:outdent" ||
        cmd === "edit:paste-plain" ||
        cmd === "edit:undo" ||
        cmd === "edit:redo")
    ) {
      return;
    }

    switch (cmd) {
      case "file:new": {
        const fresh = this.createTab({});
        this.activateTab(fresh.id);
        break;
      }
      case "file:open": {
        const picked = await openDialog({
          multiple: true,
          filters: [
            { name: t("dialog.openFilterMd"), extensions: ["md", "markdown", "mdown", "txt"] },
            { name: t("dialog.openFilterAll"), extensions: ["*"] },
          ],
        });
        if (Array.isArray(picked)) {
          for (const p of picked) await this.openFilePath(p);
        } else if (typeof picked === "string") {
          await this.openFilePath(picked);
        }
        break;
      }
      case "file:open-folder": {
        const picked = await openDialog({ directory: true, multiple: false });
        if (typeof picked === "string") {
          await this.ws.openFolder(picked);
          void this.nav.refreshWorkspaceFileIndex(true);
          this.nav.scheduleBacklinksRefresh(true);
        }
        break;
      }
      case "file:save":
        if (active) await this.saveTab(active, false);
        break;
      case "file:save-as":
        if (active) await this.saveTab(active, true);
        break;
      case "file:save-all": {
        let savedAny = false;
        for (const tab of [...this.store.tabs]) {
          if (tab.isDirty && tab.filePath) {
            await this.saveTab(tab, false);
            savedAny = true;
          }
        }
        if (!savedAny && active?.isDirty) {
          await this.saveTab(active, true);
        }
        break;
      }
      case "file:cleanup-images": {
        try {
          const openContents = this.store.tabs.map((tab) => this.getTabText(tab));
          const preview = await invoke<ImageCleanupResult>("cleanup_unused_images", {
            docPath: active?.filePath ?? null,
            assetsDir: this.settings.imageAssetsDir,
            openContents,
            dryRun: true,
          });
          if (preview.files.length === 0) {
            await message(t("cleanup.none"), { title: "LiteMark" });
            break;
          }
          const kb = Math.max(1, Math.round(preview.totalBytes / 1024));
          const listed = preview.files.slice(0, 8).join("\n");
          const suffix = preview.files.length > 8 ? `\n... (+${preview.files.length - 8})` : "";
          const confirmed = await confirm(
            t("cleanup.confirm", {
              count: preview.files.length,
              kb,
              preview: `${listed}${suffix}`,
            }),
            { title: t("cmd.file:cleanup-images"), kind: "warning" }
          );
          if (!confirmed) break;
          const res = await invoke<ImageCleanupResult>("cleanup_unused_images", {
            docPath: active?.filePath ?? null,
            assetsDir: this.settings.imageAssetsDir,
            openContents,
            dryRun: false,
          });
          await message(t("cleanup.done", { count: res.movedCount }), { title: "LiteMark" });
        } catch (err) {
          await message(t("cleanup.fail", { err: String(err) }), {
            title: "LiteMark",
            kind: "error",
          });
        }
        break;
      }
      case "file:close":
        if (active) await this.closeTab(active.id);
        break;
      case "file:reopen":
        this.reopenLastClosedTab();
        break;
      case "edit:undo":
        undo(this.editor.view);
        this.editor.view.focus();
        break;
      case "edit:redo":
        redo(this.editor.view);
        this.editor.view.focus();
        break;
      case "edit:find": {
        if (!this.compare.active && active?.viewMode === "preview") {
          this.applyViewMode("wysiwyg");
        }
        openSublimeSearch(this.editor.view, false);
        break;
      }
      case "edit:replace": {
        if (!this.compare.active && active?.viewMode === "preview") {
          this.applyViewMode("wysiwyg");
        }
        openSublimeSearch(this.editor.view, true);
        break;
      }
      case "edit:find-in-workspace":
        this.palette.openWorkspaceSearch();
        break;
      case "edit:goto-line": {
        const maxLines = this.editor.view.state.doc.lines;
        this.palette.openGotoLine(maxLines, this.cursorPos.line);
        break;
      }
      case "nav:back":
        await this.nav.navigateBack();
        break;
      case "nav:forward":
        await this.nav.navigateForward();
        break;
      case "edit:indent":
        indentMore(this.editor.view);
        this.editor.view.focus();
        break;
      case "edit:outdent":
        indentLess(this.editor.view);
        this.editor.view.focus();
        break;
      case "edit:paste-plain": {
        try {
          const plain = await navigator.clipboard.readText();
          if (!plain) break;
          const ae = document.activeElement;
          if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement) {
            const start = ae.selectionStart ?? ae.value.length;
            const end = ae.selectionEnd ?? ae.value.length;
            ae.setRangeText(plain, start, end, "end");
            ae.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            this.editor.insertPlainText(plain);
            this.editor.view.focus();
          }
        } catch {
          // Clipboard read permission unavailable
        }
        break;
      }
      case "edit:copy-rich-text": {
        flushActiveTableCell(this.editor.view);
        const sel = this.editor.view.state.selection.main;
        const source = !sel.empty
          ? this.editor.view.state.doc.sliceString(sel.from, sel.to)
          : active
            ? this.getTabText(active)
            : "";
        if (!source.trim()) break;
        try {
          await this.writeRichTextToClipboard(source);
          await message(t("export.richTextCopied"), { title: "LiteMark" });
        } catch (err) {
          await message(`${t("export.failTitle")}: ${String(err)}`, {
            title: "LiteMark",
            kind: "error",
          });
        }
        break;
      }
      case "app:quick-open":
        void this.palette.openQuickOpen();
        break;
      case "app:palette":
        this.palette.open();
        break;
      case "app:settings":
        this.settingsModal.open();
        break;

      case "export:markdown":
        flushActiveTableCell(this.editor.view);
        this.exportModals.openExportMarkdown();
        break;
      case "export:html":
        flushActiveTableCell(this.editor.view);
        this.exportModals.openExportHtml();
        break;
      case "export:pdf":
        flushActiveTableCell(this.editor.view);
        this.exportModals.openExportPdf();
        break;
      case "export:png":
        flushActiveTableCell(this.editor.view);
        this.exportModals.openExportPng();
        break;

      case "fmt:bold":
        this.runFormatOrTableCell({ type: "wrap", marker: "**" }, () =>
          toggleInlineWrap(this.editor.view, "**")
        );
        break;
      case "fmt:italic":
        this.runFormatOrTableCell({ type: "wrap", marker: "*" }, () =>
          toggleInlineWrap(this.editor.view, "*")
        );
        break;
      case "fmt:underline":
        this.runFormatOrTableCell({ type: "tag", tag: "u" }, () =>
          toggleHtmlTagWrap(this.editor.view, "u")
        );
        break;
      case "fmt:highlight":
        this.runFormatOrTableCell({ type: "wrap", marker: "==" }, () =>
          toggleInlineWrap(this.editor.view, "==")
        );
        break;
      case "fmt:strike":
        this.runFormatOrTableCell({ type: "wrap", marker: "~~" }, () =>
          toggleInlineWrap(this.editor.view, "~~")
        );
        break;
      case "fmt:sup":
        this.runFormatOrTableCell({ type: "wrap", marker: "^" }, () =>
          toggleInlineWrap(this.editor.view, "^")
        );
        break;
      case "fmt:sub":
        this.runFormatOrTableCell({ type: "wrap", marker: "~" }, () =>
          toggleInlineWrap(this.editor.view, "~")
        );
        break;
      case "fmt:code":
        this.runFormatOrTableCell({ type: "wrap", marker: "`" }, () =>
          toggleInlineWrap(this.editor.view, "`")
        );
        break;
      case "fmt:clear":
        this.runFormatOrTableCell({ type: "clear" }, () =>
          clearInlineFormatting(this.editor.view)
        );
        break;
      case "fmt:codeblock":
        insertCodeBlockCommand(this.editor.view);
        break;
      case "fmt:link":
        this.runFormatOrTableCell({ type: "link" }, () => insertLinkCommand(this.editor.view));
        break;
      case "fmt:image": {
        const imgPath = await openDialog({
          filters: [
            { name: t("dialog.openFilterImg"), extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] },
          ],
        });
        if (typeof imgPath === "string") {
          insertSnippetAtCursor(this.editor.view, formatMarkdownImageSnippet("image", imgPath));
        }
        break;
      }
      case "fmt:emoji": {
        const menu = document.getElementById("emoji-menu");
        if (menu) {
          this.closeAllDropdowns();
          menu.classList.remove("hidden");
        }
        break;
      }
      case "fmt:toc-marker":
        insertSnippetAtCursor(this.editor.view, "[TOC]\n\n");
        break;
      case "fmt:toc-static": {
        const tocText = generateStaticMarkdownToc(this.editor.view.state.doc.toString());
        insertSnippetAtCursor(this.editor.view, `${tocText}\n`);
        break;
      }
      case "fmt:frontmatter":
        insertFrontMatterTemplate(this.editor.view);
        break;
      case "fmt:details":
        insertDetailsTemplate(this.editor.view);
        break;
      case "fmt:h0":
        setHeadingLevel(this.editor.view, 0);
        break;
      case "fmt:h1":
        setHeadingLevel(this.editor.view, 1);
        break;
      case "fmt:h2":
        setHeadingLevel(this.editor.view, 2);
        break;
      case "fmt:h3":
        setHeadingLevel(this.editor.view, 3);
        break;
      case "fmt:h4":
        setHeadingLevel(this.editor.view, 4);
        break;
      case "fmt:h5":
        setHeadingLevel(this.editor.view, 5);
        break;
      case "fmt:h6":
        setHeadingLevel(this.editor.view, 6);
        break;
      case "fmt:ul":
        toggleLinePrefixMode(this.editor.view, "ul");
        break;
      case "fmt:ol":
        toggleLinePrefixMode(this.editor.view, "ol");
        break;
      case "fmt:task":
        toggleLinePrefixMode(this.editor.view, "task");
        break;
      case "fmt:quote":
        toggleLinePrefixMode(this.editor.view, "quote");
        break;
      case "fmt:math":
        insertMathBlock(this.editor.view);
        break;
      case "fmt:mermaid-flow":
        insertMermaidTemplate(this.editor.view, "flowchart");
        break;
      case "fmt:mermaid-seq":
        insertMermaidTemplate(this.editor.view, "sequence");
        break;
      case "fmt:mermaid-gantt":
        insertMermaidTemplate(this.editor.view, "gantt");
        break;
      case "fmt:alert-note":
        insertAlertBlock(this.editor.view, "NOTE");
        break;
      case "fmt:alert-tip":
        insertAlertBlock(this.editor.view, "TIP");
        break;
      case "fmt:alert-important":
        insertAlertBlock(this.editor.view, "IMPORTANT");
        break;
      case "fmt:alert-warning":
        insertAlertBlock(this.editor.view, "WARNING");
        break;
      case "fmt:alert-caution":
        insertAlertBlock(this.editor.view, "CAUTION");
        break;
      case "fmt:hr":
        insertHorizontalRule(this.editor.view);
        break;

      case "table:insert": {
        insertTableCommand(this.editor.view, 3, 3);
        const active = this.store.getActiveTab();
        if (!this.compare.active && active?.viewMode === "wysiwyg") {
          const lineZero =
            this.editor.view.state.doc.lineAt(this.editor.view.state.selection.main.from).number - 1;
          window.requestAnimationFrame(() => focusTableCell(this.editor.view, lineZero, 0, 0));
        }
        break;
      }
      case "table:format":
        this.runTableCommandWithCellFocus({ type: "format" });
        break;
      case "table:align-matrix":
        await this.exportModals.openTableAlignment();
        break;
      case "table:row-above":
        this.runTableCommandWithCellFocus({ type: "add-row", above: true });
        break;
      case "table:row-below":
        this.runTableCommandWithCellFocus({ type: "add-row", above: false });
        break;
      case "table:row-delete":
        this.runTableCommandWithCellFocus({ type: "delete-row" });
        break;
      case "table:row-align-left":
        this.runTableCommandWithCellFocus({ type: "align-row", align: "left" });
        break;
      case "table:row-align-center":
        this.runTableCommandWithCellFocus({ type: "align-row", align: "center" });
        break;
      case "table:row-align-right":
        this.runTableCommandWithCellFocus({ type: "align-row", align: "right" });
        break;
      case "table:row-align-clear":
        this.runTableCommandWithCellFocus({ type: "align-row", align: "clear" });
        break;
      case "table:col-left":
        this.runTableCommandWithCellFocus({ type: "add-col", left: true });
        break;
      case "table:col-right":
        this.runTableCommandWithCellFocus({ type: "add-col", left: false });
        break;
      case "table:col-delete":
        this.runTableCommandWithCellFocus({ type: "delete-col" });
        break;
      case "table:delete":
        flushActiveTableCell(this.editor.view);
        runTableMutation(this.editor.view, { type: "delete-table" });
        break;
      case "table:sort-asc":
        this.runTableCommandWithCellFocus({ type: "sort-col", dir: "asc" });
        break;
      case "table:sort-desc":
        this.runTableCommandWithCellFocus({ type: "sort-col", dir: "desc" });
        break;
      case "table:align-left":
        this.runTableCommandWithCellFocus({ type: "align", align: "left" });
        break;
      case "table:align-center":
        this.runTableCommandWithCellFocus({ type: "align", align: "center" });
        break;
      case "table:align-right":
        this.runTableCommandWithCellFocus({ type: "align", align: "right" });
        break;
      case "table:cell-align-left":
        this.runTableCommandWithCellFocus({ type: "align-cell", align: "left" });
        break;
      case "table:cell-align-center":
        this.runTableCommandWithCellFocus({ type: "align-cell", align: "center" });
        break;
      case "table:cell-align-right":
        this.runTableCommandWithCellFocus({ type: "align-cell", align: "right" });
        break;
      case "table:cell-align-clear":
        this.runTableCommandWithCellFocus({ type: "align-cell", align: "clear" });
        break;

      case "view:wysiwyg":
        if (this.compare.active) this.compare.toggle(false);
        this.applyViewMode("wysiwyg");
        break;
      case "view:editor":
        if (this.compare.active) this.compare.toggle(false);
        this.applyViewMode("editor");
        break;
      case "view:split":
        if (this.compare.active) this.compare.toggle(false);
        this.applyViewMode("split");
        break;
      case "view:preview":
        if (this.compare.active) this.compare.toggle(false);
        this.applyViewMode("preview");
        break;
      case "view:compare":
        this.compare.toggle();
        break;
      case "view:sidebar":
        this.ws.toggle();
        break;
      case "view:toc":
        this.settings.showTocOutline = !this.settings.showTocOutline;
        saveUserSettings(this.settings);
        this.applyTocVisibility();
        break;
      case "view:focus":
        this.toggleFocusMode();
        break;
      case "view:toggle-readonly": {
        if (!active) break;
        flushActiveTableCell(this.editor.view);
        active.readOnly = !active.readOnly;
        if (active.readOnly) {
          this.cancelAutoSaveTimer(active.id);
          this.positionFloatingToolbar(null);
        }
        this.editor.applyAppearance(this.getEditorAppearance());
        this.updateStatusBar(active);
        break;
      }
      case "view:zoom-in":
        this.adjustFontZoom(1);
        break;
      case "view:zoom-out":
        this.adjustFontZoom(-1);
        break;
      case "view:zoom-reset":
        this.adjustFontZoom("reset");
        break;
      case "view:theme": {
        const nextTheme: ThemePreference = this.activeTheme === "dark" ? "light" : "dark";
        this.settings.themePreference = nextTheme;
        saveUserSettings(this.settings);
        this.applySettingsToRuntime();
        break;
      }
      case "view:cycle-scheme": {
        const idx = COLOR_SCHEMES.indexOf(this.settings.colorScheme);
        this.settings.colorScheme = COLOR_SCHEMES[(idx + 1) % COLOR_SCHEMES.length];
        saveUserSettings(this.settings);
        this.applySettingsToRuntime();
        break;
      }
    }
  }

  private closeAllDropdowns(): void {
    document.querySelectorAll(".dropdown-menu").forEach((el) => el.classList.add("hidden"));
  }

  private bindUiEvents(): void {
    // Window controls for immersive titlebar
    document.getElementById("btn-win-min")!.addEventListener("click", () => {
      void getCurrentWindow().minimize();
    });
    this.elBtnWinMax.addEventListener("click", async () => {
      await getCurrentWindow().toggleMaximize();
      await this.updateMaximizeButtonIcon();
    });
    document.getElementById("btn-win-close")!.addEventListener("click", () => {
      void getCurrentWindow().close();
    });
    this.elDragSpacer.addEventListener("dblclick", async () => {
      await getCurrentWindow().toggleMaximize();
      await this.updateMaximizeButtonIcon();
    });

    // Horizontal wheel scrolling for unlimited tabs + double-click blank space -> new tab
    this.elTabsContainer.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          this.elTabsContainer.scrollLeft += e.deltaY;
        }
      },
      { passive: false }
    );
    this.elTabsContainer.addEventListener("dblclick", (e) => {
      if (e.target === this.elTabsContainer) {
        void this.executeCommand("file:new");
      }
    });

    // Drag window from empty background inside tab strip without breaking double-click new tab
    let tabDragOrigin: { x: number; y: number } | null = null;
    this.elTabsContainer.addEventListener("mousedown", (e) => {
      if (e.button === 0 && e.target === this.elTabsContainer) {
        tabDragOrigin = { x: e.clientX, y: e.clientY };
      }
    });
    window.addEventListener("mousemove", (e) => {
      if (!tabDragOrigin) return;
      const dx = Math.abs(e.clientX - tabDragOrigin.x);
      const dy = Math.abs(e.clientY - tabDragOrigin.y);
      if (dx > 4 || dy > 4) {
        tabDragOrigin = null;
        void getCurrentWindow().startDragging();
      }
    });
    window.addEventListener("mouseup", () => {
      tabDragOrigin = null;
    });

    document.getElementById("btn-new-tab")!.addEventListener("click", () => {
      void this.executeCommand("file:new");
    });

    document.getElementById("btn-recent-files")!.addEventListener("click", () => {
      const recent = loadRecentFiles();
      this.elRecentList.innerHTML = "";
      if (recent.length === 0) {
        this.elRecentList.innerHTML = `<li><span>${t("recent.empty")}</span></li>`;
      } else {
        for (const p of recent) {
          const li = document.createElement("li");
          li.textContent = p;
          li.addEventListener("click", () => {
            this.elRecentOverlay.classList.add("hidden");
            void this.openFilePath(p);
          });
          this.elRecentList.appendChild(li);
        }
      }
      this.elRecentOverlay.classList.remove("hidden");
    });

    document.getElementById("btn-close-recent")!.addEventListener("click", () => {
      this.elRecentOverlay.classList.add("hidden");
    });

    // Keep active table cell focus & selection intact when clicking toolbar buttons
    document.getElementById("toolbar")?.addEventListener("mousedown", (e) => {
      if (getActiveTableCellInput(this.editor.view)) {
        e.preventDefault();
      }
    });

    // Toolbar command buttons
    document.querySelectorAll<HTMLButtonElement>("[data-cmd]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cmd = btn.dataset.cmd;
        if (cmd) void this.executeCommand(cmd);
      });
    });

    // Floating quick toolbar buttons
    this.elFloatingBar.addEventListener("mousedown", (e) => e.preventDefault());
    document.querySelectorAll<HTMLButtonElement>("[data-float-cmd]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cmd = btn.dataset.floatCmd;
        if (cmd) {
          void this.executeCommand(cmd);
          this.positionFloatingToolbar(null);
        }
      });
    });

    this.editor.view.scrollDOM.addEventListener(
      "scroll",
      () => {
        this.positionFloatingToolbar(null);
        const active = this.store.getActiveTab();
        if (
          !this.compare.active &&
          active?.viewMode === "wysiwyg" &&
          !this.elTocSidebar.classList.contains("hidden") &&
          this.wysiwygTocRaf === null
        ) {
          this.wysiwygTocRaf = window.requestAnimationFrame(() => {
            this.wysiwygTocRaf = null;
            const current = this.store.getActiveTab();
            if (
              !this.compare.active &&
              current?.viewMode === "wysiwyg" &&
              !this.elTocSidebar.classList.contains("hidden") &&
              this.currentHeadings.length > 0
            ) {
              const scroller = this.editor.view.scrollDOM;
              const atBottom =
                scroller.scrollHeight > scroller.clientHeight + 8 &&
                scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
              let refLine: number;
              if (atBottom) {
                refLine = this.editor.view.state.doc.lines;
              } else {
                const block = this.editor.view.lineBlockAtHeight(scroller.scrollTop + 24);
                const safePos = Math.max(0, Math.min(block.from, this.editor.view.state.doc.length));
                refLine = this.editor.view.state.doc.lineAt(safePos).number;
              }
              this.updateActiveTocItem(refLine);
            }
          });
        }
      },
      { passive: true }
    );

    this.elPreviewPane.addEventListener(
      "scroll",
      () => {
        this.updateActiveTocItem();
      },
      { passive: true }
    );

    // Workspace Folder Sidebar toggle & events
    this.elBtnSidebarToggle.addEventListener("click", () => {
      void this.executeCommand("view:sidebar");
    });
    this.ws.bindEvents();

    // TOC toggle & collapse
    this.elBtnTocToggle.addEventListener("click", () => {
      void this.executeCommand("view:toc");
    });
    document.getElementById("btn-toc-collapse")!.addEventListener("click", () => {
      this.settings.showTocOutline = false;
      saveUserSettings(this.settings);
      this.applyTocVisibility();
    });

    this.compare.bindEvents();

    // Dropdown toggles
    document.getElementById("btn-export-menu")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = document.getElementById("export-menu")!;
      const wasHidden = menu.classList.contains("hidden");
      this.closeAllDropdowns();
      if (wasHidden) menu.classList.remove("hidden");
    });

    document.querySelectorAll<HTMLButtonElement>("[data-dropdown]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const menuId = btn.dataset.dropdown!;
        const menu = document.getElementById(menuId)!;
        const wasHidden = menu.classList.contains("hidden");
        this.closeAllDropdowns();
        if (wasHidden) menu.classList.remove("hidden");
      });
    });

    document.addEventListener("click", () => this.closeAllDropdowns());

    // Populate built-in Emoji picker (safe alternative to Windows Win+. IME hook)
    const emojiMenu = document.getElementById("emoji-menu");
    if (emojiMenu) {
      const emojis = [
        "😀", "😄", "😂", "😊", "😉", "😍", "🤔", "🙄",
        "😮", "😢", "😭", "😡", "👍", "👎", "👏", "🙏",
        "🤝", "💪", "🎉", "🔥", "🚀", "✨", "💡", "⭐",
        "❤️", "💔", "✅", "❌", "⚠️", "ℹ️", "📌", "🔗",
        "📝", "📋", "📁", "📂", "🔍", "🔧", "⚙️", "💻",
        "🖥️", "📱", "⏱️", "📅", "📊", "📈", "📉", "🔒",
      ];
      for (const em of emojis) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = em;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.runFormatOrTableCell({ type: "snippet", text: em }, () =>
            insertSnippetAtCursor(this.editor.view, em)
          );
          this.closeAllDropdowns();
        });
        emojiMenu.appendChild(btn);
      }
    }

    // View mode icon buttons
    document.querySelectorAll<HTMLButtonElement>(".seg-icon-btn[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this.compare.active) this.compare.toggle(false);
        this.applyViewMode(btn.dataset.view as ViewMode);
      });
    });

    this.elBtnTheme.addEventListener("click", () => {
      void this.executeCommand("view:theme");
    });
    document.getElementById("btn-settings")!.addEventListener("click", () => {
      this.settingsModal.open();
    });
    document.getElementById("btn-palette")!.addEventListener("click", () => this.palette.open());

    // Split resizers drag (workspace sidebar, single-doc split & dual-file compare split)
    let resizingMode: "single" | "compare" | "workspace" | null = null;
    this.elWsResizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizingMode = "workspace";
    });
    this.elResizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizingMode = "single";
    });
    document.getElementById("compare-resizer")!.addEventListener("mousedown", (e) => {
      e.preventDefault();
      resizingMode = "compare";
    });
    window.addEventListener("mousemove", (e) => {
      if (!resizingMode) return;
      const rect = this.elWorkspace.getBoundingClientRect();
      if (resizingMode === "workspace") {
        const width = Math.max(160, Math.min(420, Math.round(e.clientX - rect.left)));
        this.ws.elSidebar.style.width = `${width}px`;
        return;
      }
      const pct = Math.max(20, Math.min(80, ((e.clientX - rect.left) / rect.width) * 100));
      if (resizingMode === "single") {
        this.applySplitPercent(pct);
      } else {
        this.compare.widthPct = pct;
        this.elPrimaryWrap.style.flex = `0 0 ${pct}%`;
      }
    });
    window.addEventListener("mouseup", () => {
      if (resizingMode === "single") {
        saveUserSettings(this.settings);
      } else if (resizingMode === "workspace") {
        const w = parseInt(this.ws.elSidebar.style.width, 10);
        if (Number.isFinite(w)) {
          localStorage.setItem("litemark:workspaceWidth", String(w));
        }
      }
      resizingMode = null;
    });

    // External change banner actions
    document.getElementById("btn-reload-external")!.addEventListener("click", async () => {
      const active = this.store.getActiveTab();
      if (!active || !active.filePath) return;
      const res = await invoke<FileReadResult>("read_markdown_file", { path: active.filePath });
      active.savedContent = res.content;
      active.encoding = res.encoding;
      active.lineEnding = res.lineEnding;
      active.isDirty = false;
      active.externalModified = false;
      this.editor.replaceDocumentText(res.content);
      this.renderTabBar();
      this.updateStatusBar(active);
      this.updateExternalBanner(active);
    });

    document.getElementById("btn-dismiss-external")!.addEventListener("click", () => {
      const active = this.store.getActiveTab();
      if (active) {
        active.externalModified = false;
        this.updateExternalBanner(active);
      }
    });

    // Status bar controls
    this.elBtnReadonly.addEventListener("click", () => {
      void this.executeCommand("view:toggle-readonly");
    });

    this.elBtnEol.addEventListener("click", () => {
      const active = this.store.getActiveTab();
      if (!active || active.readOnly) return;
      active.lineEnding = active.lineEnding === "CRLF" ? "LF" : "CRLF";
      active.isDirty = true;
      this.updateStatusBar(active);
      this.renderTabBar();
      this.updateWindowTitle();
      this.scheduleDraftSave(active);
    });

    this.elBtnEncoding.addEventListener("click", () => {
      const active = this.store.getActiveTab();
      if (!active || active.readOnly) return;
      const order = ["UTF-8", "UTF-8-BOM", "GBK"];
      const idx = order.indexOf(active.encoding);
      active.encoding = order[(idx + 1) % order.length];
      active.isDirty = true;
      this.updateStatusBar(active);
      this.renderTabBar();
      this.updateWindowTitle();
      this.scheduleDraftSave(active);
    });

    this.elTocFilter.addEventListener("input", () => {
      this.tocFilterQuery = this.elTocFilter.value;
      this.renderTocOutline();
    });

    // Ctrl+Wheel real-time font zoom captured at window level (prevents WebView2 full-page zoom)
    window.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey || !this.elLightbox.classList.contains("hidden")) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.deltaY !== 0) {
          this.adjustFontZoom(e.deltaY < 0 ? 1 : -1);
        }
      },
      { passive: false, capture: true }
    );

    // Native editor & preview context menus (replaces WebView2 default browser menu)
    this.elEditorPane.addEventListener("contextmenu", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".cm-search")) return;
      e.preventDefault();
      this.openEditorContextMenu(e);
    });
    this.elPreviewPane.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.openPreviewContextMenu(e);
    });

    document.getElementById("btn-cli-setup")!.addEventListener("click", async () => {
      try {
        const res = await invoke<{ lmExePath: string; binDir: string }>("ensure_lm_executable");
        await message(
          t("dialog.cliSuccess", { exe: res.lmExePath, dir: res.binDir }),
          { title: t("dialog.cliTitle") }
        );
      } catch (err) {
        await message(t("dialog.cliFail", { err: String(err) }), {
          title: t("dialog.cliFailTitle"),
          kind: "error",
        });
      }
    });

    this.elRecentOverlay.addEventListener("click", (e) => {
      if (e.target === this.elRecentOverlay) {
        this.elRecentOverlay.classList.add("hidden");
      }
    });

    this.elStatusCursor.addEventListener("click", () => {
      void this.executeCommand("edit:goto-line");
    });

    this.elLightbox.addEventListener("click", (e) => {
      if (e.target === this.elLightbox || e.target === this.elLightboxImg) {
        this.closeLightbox();
      }
    });
    this.elLightbox.addEventListener(
      "wheel",
      (e) => {
        if (!this.lightboxSvgMarkup) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        this.lightboxScale = Math.max(0.4, Math.min(4, +(this.lightboxScale + delta).toFixed(2)));
        this.applyLightboxSvgScale();
      },
      { passive: false }
    );
    document.getElementById("btn-lb-zoom-out")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = Math.max(0.4, +(this.lightboxScale - 0.2).toFixed(2));
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-zoom-reset")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = 1;
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-zoom-in")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = Math.min(4, +(this.lightboxScale + 0.2).toFixed(2));
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-download-svg")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!this.lightboxSvgMarkup) return;
      const blob = new Blob([this.lightboxSvgMarkup], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "mermaid-diagram.svg";
      a.click();
      URL.revokeObjectURL(url);
    });
    document.getElementById("btn-lb-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeLightbox();
    });

    this.elFocusExitPill.addEventListener("click", () => {
      this.toggleFocusMode(false);
    });

    this.setupToolbarTooltips();

    window.addEventListener("beforeunload", () => {
      this.persistSession();
      if (!this.isClosing) {
        void this.flushAllDrafts();
      }
    });

    // Global application shortcuts + shortcut recording
    window.addEventListener(
      "keydown",
      (e) => {
        if (this.settingsModal.handleShortcutKeydown(e)) {
          return;
        }

        if (e.key === "F1") {
          e.preventDefault();
          this.palette.open();
          return;
        }

        if (e.key === "Escape" && !this.elLightbox.classList.contains("hidden")) {
          e.preventDefault();
          this.closeLightbox();
          return;
        }

        if (
          e.key === "Escape" &&
          this.focusMode &&
          !this.contextMenu.isOpen() &&
          !document.querySelector(".modal-overlay:not(.hidden)") &&
          !document.querySelector(".cm-search") &&
          !document.querySelector(".cm-slash-menu:not(.hidden)")
        ) {
          e.preventDefault();
          this.toggleFocusMode(false);
          return;
        }

        const globalActions = SHORTCUT_ACTIONS.filter((a) => a.scope === "global");
        for (const action of globalActions) {
          const bound = this.settings.shortcuts[action.id];
          if (bound && matchesKeyboardShortcut(e, bound)) {
            e.preventDefault();
            void this.executeCommand(action.id);
            return;
          }
        }

        if (e.ctrlKey && !e.altKey) {
          if (e.key === "+" || e.code === "NumpadAdd") {
            e.preventDefault();
            this.adjustFontZoom(1);
            return;
          }
          if (e.code === "NumpadSubtract") {
            e.preventDefault();
            this.adjustFontZoom(-1);
            return;
          }
          if (e.code === "Numpad0") {
            e.preventDefault();
            this.adjustFontZoom("reset");
            return;
          }
        }

        if (e.ctrlKey && e.key === "Tab") {
          e.preventDefault();
          if (this.store.tabs.length > 1 && this.store.activeTabId) {
            const idx = this.store.tabs.findIndex((t) => t.id === this.store.activeTabId);
            const nextIdx = e.shiftKey
              ? (idx - 1 + this.store.tabs.length) % this.store.tabs.length
              : (idx + 1) % this.store.tabs.length;
            this.activateTab(this.store.tabs[nextIdx].id);
          }
        }
      },
      true
    );
  }

  private setupToolbarTooltips(): void {
    const migrateSelector = "#toolbar [title], #titlebar .icon-btn[title], #titlebar .win-btn[title]";
    document.querySelectorAll<HTMLElement>(migrateSelector).forEach((el) => {
      const tip = el.getAttribute("title");
      if (tip) {
        el.dataset.tooltip = tip;
        el.removeAttribute("title");
      }
    });

    const tooltipEl = document.createElement("div");
    tooltipEl.id = "lm-tooltip";
    tooltipEl.className = "lm-tooltip hidden";
    tooltipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tooltipEl);

    let activeTarget: HTMLElement | null = null;
    let showTimer: number | null = null;
    let lastShownAt = 0;

    const hideTooltip = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
      activeTarget = null;
      tooltipEl.classList.add("hidden");
    };

    const positionTooltip = (anchor: HTMLElement, text: string) => {
      tooltipEl.textContent = text;
      tooltipEl.classList.remove("hidden");
      const rect = anchor.getBoundingClientRect();
      const tipRect = tooltipEl.getBoundingClientRect();
      const pad = 6;
      const left = Math.max(
        pad,
        Math.min(window.innerWidth - tipRect.width - pad, rect.left + rect.width / 2 - tipRect.width / 2)
      );
      const top = Math.min(window.innerHeight - tipRect.height - pad, rect.bottom + 6);
      tooltipEl.style.left = `${Math.round(left)}px`;
      tooltipEl.style.top = `${Math.round(top)}px`;
    };

    const onMouseOver = (e: MouseEvent) => {
      const raw = e.target as HTMLElement | null;
      if (!raw || raw.closest(".dropdown-menu")) {
        hideTooltip();
        return;
      }
      const btn = raw.closest<HTMLElement>(
        "#toolbar [data-tooltip], #toolbar [title], #titlebar .icon-btn, #titlebar .win-btn, .cm-lp-table-act-btn"
      );
      if (!btn) {
        hideTooltip();
        return;
      }
      if (btn.hasAttribute("title")) {
        const t = btn.getAttribute("title");
        if (t) btn.dataset.tooltip = t;
        btn.removeAttribute("title");
      }
      const text = btn.dataset.tooltip;
      if (!text) return;
      if (btn === activeTarget) return;

      if (showTimer !== null) window.clearTimeout(showTimer);
      activeTarget = btn;
      const delay = Date.now() - lastShownAt < 400 ? 60 : 200;
      showTimer = window.setTimeout(() => {
        showTimer = null;
        if (activeTarget !== btn) return;
        lastShownAt = Date.now();
        positionTooltip(btn, btn.dataset.tooltip || text);
      }, delay);
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeTarget) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !activeTarget.contains(related)) {
        hideTooltip();
      }
    };

    const toolbarEl = document.getElementById("toolbar");
    const titlebarEl = document.getElementById("titlebar");
    for (const host of [toolbarEl, titlebarEl, this.elEditorPane]) {
      host?.addEventListener("mouseover", onMouseOver);
      host?.addEventListener("mouseout", onMouseOut);
      host?.addEventListener("mousedown", hideTooltip);
    }
    window.addEventListener("blur", hideTooltip);
    window.addEventListener("keydown", hideTooltip);
  }

  private async bindTauriListeners(): Promise<void> {
    await listen<CliLaunchAction>("cli-launch-request", (event) => {
      void this.applyCliLaunchAction(event.payload);
    });

    await listen<ExternalFileChangeEvent>("file-externally-modified", (event) => {
      const target = this.store.findByPath(event.payload.path);
      if (target) {
        target.externalModified = true;
        if (target.id === this.store.activeTabId) {
          this.updateExternalBanner(target);
        }
      }
    });

    await listen<string>("workspace-entries-changed", (event) => {
      this.ws.handleEntriesChanged(event.payload);
      if (this.ws.dir) {
        void this.nav.refreshWorkspaceFileIndex(true);
        this.nav.scheduleBacklinksRefresh(false);
      }
    });

    const win = getCurrentWindow();
    await win.onResized(() => {
      void this.updateMaximizeButtonIcon();
    });
    await win.onCloseRequested(async (event) => {
      if (this.isClosing) return;
      event.preventDefault();
      this.isClosing = true;
      try {
        flushActiveTableCell(this.editor.view);
        if (!this.settings.hotExit) {
          for (const tab of [...this.store.tabs]) {
            if (!tab.isDirty) continue;
            const text = this.getTabText(tab);
            if (!tab.filePath && text.trim().length === 0) continue;
            const shouldSave = await confirm(t("dialog.exitConfirm", { title: tab.title }), {
              title: "LiteMark",
              kind: "warning",
              okLabel: t("dialog.saveAndExit"),
              cancelLabel: t("dialog.discard"),
            });
            if (shouldSave) {
              const ok = await this.saveTab(tab, false);
              if (!ok) {
                this.isClosing = false;
                return;
              }
            }
          }
        } else {
          await this.flushAllDrafts();
        }
        this.persistSession();
        await win.destroy();
      } catch {
        this.isClosing = false;
      }
    });

    // Tauri native drag-and-drop for Markdown files, local images, & workspace folders
    await win.onDragDropEvent(async (event) => {
      if (event.payload.type === "drop") {
        for (const p of event.payload.paths) {
          if (/\.(md|markdown|mdown|txt)$/i.test(p)) {
            void this.openFilePath(p);
          } else if (/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(p)) {
            void this.handleDroppedImage(p);
          } else {
            const isDir = await invoke<boolean>("is_directory", { path: p }).catch(() => false);
            if (isDir) {
              await this.ws.openFolder(p);
              void this.nav.refreshWorkspaceFileIndex(true);
              this.nav.scheduleBacklinksRefresh(true);
            }
          }
        }
      }
    });

    // System color scheme listener when themePreference === "system"
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (this.settings.themePreference === "system") {
        this.applySettingsToRuntime();
      }
    });
  }
  public refreshLayout(): void {
    this.editor?.view.requestMeasure();
  }

  private async writeRichTextToClipboard(source: string): Promise<void> {
    const active = this.store.getActiveTab();
    const richHtml = await this.preview.renderRichTextHtml(source, active?.filePath ?? null);
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([richHtml], { type: "text/html" }),
          "text/plain": new Blob([source], { type: "text/plain" }),
        }),
      ]);
    } else {
      await navigator.clipboard.writeText(richHtml);
    }
  }
}

const app = new LiteMarkApp();
void (async () => {
  try {
    await app.init();
  } finally {
    try {
      const win = getCurrentWindow();
      const shouldMaximize = await invoke<boolean>("take_pending_maximize").catch(() => false);
      if (shouldMaximize) {
        await win.maximize();
      }
      await win.show();
      await win.setFocus();
      app.refreshLayout();
    } catch {
      // Ignore outside Tauri
    }
  }
})();
