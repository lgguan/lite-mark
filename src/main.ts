import "katex/dist/katex.min.css";
import "./styles/app.css";
import "./styles/preview.css";

import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm, message, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import { EditorAppearance, EditorManager, FloatingSelectionInfo } from "./editor/editorManager";
import { rewriteImageWidthInDoc } from "./editor/imageResize";
import { formatMarkdownDocument } from "./editor/markdownFormat";
import { computeMoveSectionChange } from "./editor/sectionMove";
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
  PreviewRenderer,
  formatMarkdownImageSnippet,
  getThemeStylesCss,
  resolveLocalImageFsPath,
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
  normalizePathKey,
  pushRecentFile,
} from "./state/tabStore";
import { CommandPaletteController, QuickOpenEntry } from "./ui/commandPalette";
import { showSaveConfirmModal } from "./ui/confirmModal";
import { ContextMenuController, ContextMenuEntry } from "./ui/contextMenu";
import { CompareController } from "./ui/compareManager";
import { ExportModalsController } from "./ui/exportModals";
import { NoteNavigationController } from "./ui/noteNavigation";
import { SettingsModalController } from "./ui/settingsModal";
import { TabBarController } from "./ui/tabBarController";
import { renderTemplateContent } from "./utils/templates";
import { TocOutlineController } from "./ui/tocOutlineController";
import { APP_VERSION, checkForGitHubUpdate, computeDocStats } from "./ui/updateChecker";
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

class LiteMarkApp {
  private settings: UserSettings = loadUserSettings();
  private activeTheme: ThemeMode = resolveTheme(this.settings.themePreference);
  private store = new TabStore();
  private mountedTabId: string | null = null;
  private isSwappingTab = false;
  private isClosing = false;
  private renamingTabId: string | null = null;

  private editor!: EditorManager;
  private preview!: PreviewRenderer;
  private sync!: ScrollSynchronizer;
  private palette!: CommandPaletteController;
  private exportModals!: ExportModalsController;
  private settingsModal!: SettingsModalController;
  private session!: SessionController;
  private nav!: NoteNavigationController;
  private tocOutline!: TocOutlineController;

  // Dual-file compare mode state
  private compare!: CompareController;
  private compareEditor!: EditorManager;
  private comparePreview!: PreviewRenderer;
  private focusMode = false;

  private elApp = document.getElementById("app")!;
  private elFocusExitPill = document.getElementById("focus-exit-pill")!;

  private previewTimer: number | null = null;
  private wysiwygTocRaf: number | null = null;
  private previewTocRaf: number | null = null;
  private statsTimer: number | null = null;
  private i18nInitialized = false;

  private contextMenu = new ContextMenuController();
  private ws!: WorkspaceSidebarController;
  private tabBar!: TabBarController;

  private themeMdStyleEl!: HTMLStyleElement;
  private themeHljsStyleEl!: HTMLStyleElement;
  private customCssStyleEl!: HTMLStyleElement;
  private customCssPath: string | null = null;
  private cursorPos = { line: 1, col: 1 };
  private selectionStats = { chars: 0, lines: 0 };
  private autoSaveTimers = new Map<string, number>();
  private inFlightOpens = new Map<string, Promise<TabDoc | null>>();
  private saveQueues = new Map<string, Promise<boolean>>();
  private zoomSaveTimer: number | null = null;
  private zoomToastTimer: number | null = null;
  private zoomToastHovered = false;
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
  private elBtnTocToggle = document.getElementById("btn-toc-toggle")!;

  private elFloatingBar = document.getElementById("floating-toolbar")!;
  private elFloatingSelectionGroup = document.getElementById("floating-selection-group")!;
  private elFloatingTableGroup = document.getElementById("floating-table-group")!;

  private elBtnTheme = document.getElementById("btn-theme")!;
  private elBtnWinMax = document.getElementById("btn-win-max")!;
  private elStatusPath = document.getElementById("status-path")!;
  private elStatusCursor = document.getElementById("status-cursor")!;
  private elStatusStats = document.getElementById("status-stats")!;
  private elStatsPopover = document.getElementById("stats-popover")!;
  private elBtnReadonly = document.getElementById("btn-readonly")!;
  private elBtnEol = document.getElementById("btn-eol")!;
  private elBtnEncoding = document.getElementById("btn-encoding")!;

  private elRecentOverlay = document.getElementById("recent-overlay")!;
  private elRecentList = document.getElementById("recent-list")!;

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

    this.tocOutline = new TocOutlineController({
      contextMenu: this.contextMenu,
      isWysiwygActive: () => !this.compare?.active && this.store.getActiveTab()?.viewMode === "wysiwyg",
      getCursorLine: () => this.cursorPos.line,
      jumpToEditorLine: (line) => this.editor.jumpToLine(line),
      scrollToPreviewAnchor: (id) => this.preview.scrollToAnchor(id),
      recordNavPosition: () => this.nav?.recordCurrentPosition(),
    });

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
        this.scheduleStatsUpdate();
        this.nav?.scheduleTagsRefresh(false);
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
          this.scheduleStatsUpdate(true);
        }
        if (!this.compare.active && this.store.getActiveTab()?.viewMode === "wysiwyg") {
          this.tocOutline.updateActiveItem();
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
        this.tocOutline.openImageLightbox(src);
      },
      onOpenMermaidLightbox: (svg) => {
        this.tocOutline.openMermaidLightbox(svg);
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
        this.tocOutline.openImageLightbox(src);
      },
      onOpenMermaidLightbox: (svg) => {
        this.tocOutline.openMermaidLightbox(svg);
      },
      onOpenLink: (href) => {
        void this.nav.handleOpenLink(href);
      },
      onProgrammaticScroll: () => {
        this.sync.suppressBriefly(500);
      },
      onHeadingsUpdated: (headings) => {
        this.tocOutline.setHeadings(headings, true);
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
          this.scheduleAutoSave(rTab);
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
        this.tocOutline.openImageLightbox(src);
      },
      onOpenMermaidLightbox: (svg) => {
        this.tocOutline.openMermaidLightbox(svg);
      },
      onOpenLink: (href) => {
        void this.nav.handleOpenLink(href);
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
      onOpenCustomCss: () => this.openCustomCssFile(),
      onCheckUpdate: () => this.checkForUpdates(false),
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
      getCurrentHeadings: () => this.tocOutline.headings,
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
      getCompareEditor: () => ({
        mountedTabId: this.compare?.active && this.compare.rightMode === "editor" ? this.compare.mountedTabId : null,
        editor: this.compareEditor,
      }),
      flushActiveTableCell: () => flushActiveTableCell(this.editor.view),
    });

    this.tabBar = new TabBarController({
      store: this.store,
      contextMenu: this.contextMenu,
      getCloseShortcut: () => this.settings.shortcuts["file:close"] ?? "Ctrl+W",
      getRenamingTabId: () => this.renamingTabId,
      clearRenamingTabId: () => {
        this.renamingTabId = null;
      },
      getWorkspaceDir: () => this.ws.dir,
      getRelativePath: (path) => this.ws.getRelativePath(path),
      onActivateTab: (tabId) => this.activateTab(tabId),
      onCloseTab: (tabId) => this.closeTab(tabId),
      onCloseMultipleTabs: (tabIds) => this.closeMultipleTabs(tabIds),
      onStartRename: (tabId) => this.startTabRename(tabId),
      onCommitRename: (tabId, nextTitle) => this.commitTabRename(tabId, nextTitle),
      onRevealInExplorer: (path) => this.revealInExplorer(path),
      onTrashPath: (path) => this.trashPathAndCloseTabs(path, false),
      onTabsChanged: () => {
        if (this.compare.active) this.compare.populateSelects();
        this.persistSession();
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
    this.nav?.scheduleTagsRefresh(true);
    void this.loadCustomCss();
    if (this.settings.checkUpdatesOnStartup) {
      window.setTimeout(() => void this.checkForUpdates(true), 3000);
    }
  }

  private injectThemeStyles(): void {
    this.themeMdStyleEl = document.createElement("style");
    this.themeMdStyleEl.id = "theme-markdown-css";
    this.themeHljsStyleEl = document.createElement("style");
    this.themeHljsStyleEl.id = "theme-hljs-css";
    this.customCssStyleEl = document.createElement("style");
    this.customCssStyleEl.id = "lm-custom-css";
    document.head.appendChild(this.themeMdStyleEl);
    document.head.appendChild(this.themeHljsStyleEl);
    document.head.appendChild(this.customCssStyleEl);
  }

  private async loadCustomCss(): Promise<void> {
    try {
      const css = await invoke<string>("read_custom_css");
      this.customCssStyleEl.textContent = css;
    } catch {
      // Ignore missing or unreadable custom.css
    }
  }

  private async openCustomCssFile(): Promise<void> {
    try {
      const path = await invoke<string>("ensure_custom_css_file");
      this.customCssPath = path;
      await this.openFilePath(path, { explicitViewMode: "editor" });
      await this.loadCustomCss();
    } catch (err) {
      await message(t("dialog.openFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private async checkForUpdates(quiet: boolean): Promise<void> {
    const hintEl = document.getElementById("update-status-hint");
    if (hintEl && !quiet) {
      hintEl.textContent = t("update.checking");
      hintEl.classList.remove("hidden");
    }
    const res = await checkForGitHubUpdate(APP_VERSION);
    if (res.status === "available" && res.latestVersion) {
      if (hintEl) {
        hintEl.textContent = t("update.availableTitle", { ver: res.latestVersion });
        hintEl.classList.remove("hidden");
      }
      const openRelease = await confirm(
        t("update.availablePrompt", {
          latest: res.latestVersion,
          current: res.currentVersion,
          notes: res.notes || "See GitHub Release for details.",
        }),
        { title: t("update.availableTitle", { ver: res.latestVersion }), kind: "info" }
      );
      if (openRelease && res.releaseUrl) {
        void openUrl(res.releaseUrl);
      }
      return;
    }
    if (res.status === "up-to-date") {
      if (hintEl && !quiet) {
        hintEl.textContent = t("update.upToDate", { ver: res.currentVersion });
        hintEl.classList.remove("hidden");
      } else if (!quiet) {
        await message(t("update.upToDate", { ver: res.currentVersion }), { title: "LiteMark" });
      }
      return;
    }
    if (!quiet) {
      const errMsg = t("update.failed", { err: res.error ?? "network" });
      if (hintEl) {
        hintEl.textContent = errMsg;
        hintEl.classList.remove("hidden");
      } else {
        await message(errMsg, { title: "LiteMark", kind: "error" });
      }
    }
  }

  private toggleStatsPopover(forceShow?: boolean): void {
    const willShow =
      forceShow !== undefined ? forceShow : this.elStatsPopover.classList.contains("hidden");
    if (!willShow) {
      this.elStatsPopover.classList.add("hidden");
      return;
    }
    const stats = computeDocStats(this.editor.view.state.doc.toString());
    this.elStatsPopover.innerHTML = "";
    const title = document.createElement("div");
    title.className = "stats-popover-title";
    title.textContent = t("stats.title");
    this.elStatsPopover.appendChild(title);

    const rows: Array<[string, string]> = [
      [t("stats.cjkChars"), String(stats.cjkChars)],
      [t("stats.latinWords"), String(stats.latinWords)],
      [t("stats.charsWithSpaces"), String(stats.chars)],
      [t("stats.charsNoSpaces"), String(stats.charsNoSpaces)],
      [t("stats.lines"), String(stats.lines)],
      [t("stats.paragraphs"), String(stats.paragraphs)],
      [t("stats.readTime"), t("stats.minutes", { min: Math.max(1, stats.readMinutes) })],
    ];
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      row.className = "stats-popover-row";
      const lSpan = document.createElement("span");
      lSpan.textContent = label;
      const vStrong = document.createElement("strong");
      vStrong.textContent = value;
      row.appendChild(lSpan);
      row.appendChild(vStrong);
      this.elStatsPopover.appendChild(row);
    }
    this.elStatsPopover.classList.remove("hidden");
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
    const rightTab =
      this.compare?.active && this.compare.mountedTabId
        ? this.store.tabs.find((t) => t.id === this.compare.mountedTabId)
        : null;
    this.editor.applyAppearance(this.getEditorAppearance());
    this.compareEditor.applyAppearance(
      this.getEditorAppearance({
        viewMode: "editor",
        docPath: rightTab?.filePath ?? null,
        readOnly: Boolean(rightTab?.readOnly),
      })
    );

    const active = this.store.getActiveTab();
    if (active) {
      const previewVisible =
        (this.compare?.active && this.compare.leftMode === "preview") ||
        (!this.compare?.active && (active.viewMode === "split" || active.viewMode === "preview"));
      if (previewVisible) {
        void this.preview
          .render(this.getTabText(active), active.filePath, this.activeTheme)
          .then(() => this.sync.invalidateAnchors());
      }
      if (localeChanged) {
        this.updateStatusBar(active);
        this.updateStats(this.getTabText(active));
        this.elStatusCursor.textContent = t("status.cursor", this.cursorPos);
        this.updateExternalBanner(active);
        this.renderTabBar();
        this.tocOutline.render(true);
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
      this.nav?.scheduleTagsRefresh(false);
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
      this.tocOutline.setHeadings(extractTocHeadings(this.editor.view.state.doc.toString()), true);
    } else if (mode === "split" || mode === "preview") {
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
    // Clicking the already-active tab must not swap in a stale editorState or tear down tab DOM before dblclick.
    if (tabId === this.mountedTabId && tabId === this.store.activeTabId) {
      const cur = this.store.getActiveTab();
      if (cur && cur.viewMode !== "preview" && !this.renamingTabId) {
        this.editor.view.focus();
      }
      return;
    }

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
    this.ws.updateActiveHighlight();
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
          this.tocOutline.updateActiveItem();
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

    const openKey = normalizePathKey(filePath);
    const pending = this.inFlightOpens.get(openKey);
    if (pending) {
      const opened = await pending;
      if (opened && !options?.skipActivate) {
        this.activateTab(opened.id);
        if (options?.line) this.editor.jumpToLine(options.line);
      }
      return opened;
    }

    const task = (async (): Promise<TabDoc | null> => {
      try {
        const res = await invoke<FileReadResult>("read_markdown_file", { path: filePath });
        const alreadyOpened = this.store.findByPath(res.path);
        if (alreadyOpened) {
          if (!options?.skipActivate) {
            this.activateTab(alreadyOpened.id);
            if (options?.line) this.editor.jumpToLine(options.line);
          }
          return alreadyOpened;
        }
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
      } finally {
        this.inFlightOpens.delete(openKey);
      }
    })();

    this.inFlightOpens.set(openKey, task);
    return task;
  }

  private async saveTab(tab: TabDoc, saveAs = false): Promise<boolean> {
    const prevQueue = this.saveQueues.get(tab.id) ?? Promise.resolve(true);
    const run = prevQueue
      .catch(() => false)
      .then(() => this.saveTabUnlocked(tab, saveAs));
    this.saveQueues.set(tab.id, run);
    try {
      return await run;
    } finally {
      if (this.saveQueues.get(tab.id) === run) {
        this.saveQueues.delete(tab.id);
      }
    }
  }

  private async saveTabUnlocked(tab: TabDoc, saveAs: boolean): Promise<boolean> {
    if (tab.id === this.mountedTabId) {
      flushActiveTableCell(this.editor.view);
    }
    const prevPath = tab.filePath;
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
      // Bail out if the user closed or trashed this tab while the disk write was in flight
      if (!this.store.tabs.some((t) => t.id === tab.id)) {
        return true;
      }
      const prevNorm = prevPath ? normalizePathKey(prevPath) : null;
      const targetNorm = normalizePathKey(targetPath);
      const pathChanged = Boolean(prevNorm && prevNorm !== targetNorm);
      if (pathChanged && prevPath) {
        const stillUsed = this.store.tabs.some(
          (t) => t.id !== tab.id && t.filePath && normalizePathKey(t.filePath) === prevNorm
        );
        if (!stillUsed) {
          void invoke("unwatch_markdown_file", { path: prevPath });
        }
      }
      // If Save As overwrote a path already open in another tab, mark that duplicate externally modified
      for (const other of this.store.tabs) {
        if (other.id !== tab.id && other.filePath && normalizePathKey(other.filePath) === targetNorm) {
          other.externalModified = true;
          other.externalRemoved = false;
        }
      }
      tab.filePath = targetPath;
      tab.title = extractFileName(targetPath);
      tab.savedContent = content;
      tab.externalModified = false;
      tab.externalRemoved = false;

      // Preserve dirty state & re-schedule draft/auto-save if user kept typing while write was in flight.
      const latest = this.getTabText(tab);
      const stillDirty = latest !== content;
      tab.isDirty = stillDirty;
      if (stillDirty) {
        this.scheduleDraftSave(tab);
        this.scheduleAutoSave(tab);
      } else {
        this.cancelAutoSaveTimer(tab.id);
        void invoke("clear_draft", { tabId: tab.id });
      }

      pushRecentFile(targetPath);
      this.renderTabBar();
      if (tab.id === this.store.activeTabId) {
        if (pathChanged || !prevPath) {
          this.editor.applyAppearance(this.getEditorAppearance());
        }
        this.updateStatusBar(tab);
        this.updateWindowTitle();
        this.updateExternalBanner(tab);
      }
      if (this.compare.active) this.compare.populateSelects();
      this.ws.refreshForPath(targetPath);
      this.nav?.scheduleBacklinksRefresh(false);
      this.nav?.scheduleTagsRefresh(false);
      this.persistSession();
      if (
        (this.customCssPath && normalizePathKey(this.customCssPath) === targetNorm) ||
        targetNorm.endsWith("/litemark/custom.css") ||
        targetNorm.endsWith("/data/custom.css")
      ) {
        void this.loadCustomCss();
      }
      return true;
    } catch (err) {
      await message(t("dialog.saveFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
      return false;
    }
  }

  private closingTabIds = new Set<string>();

  private async closeTab(tabId: string, skipDirtyConfirm = false): Promise<void> {
    if (this.closingTabIds.has(tabId)) return;
    const tab = this.store.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    this.closingTabIds.add(tabId);
    try {
      if (tab.id === this.mountedTabId) {
        flushActiveTableCell(this.editor.view);
      }

      if (tab.isDirty && !skipDirtyConfirm) {
        const text = this.getTabText(tab);
        if (tab.filePath || text.trim().length > 0) {
          const choice = await showSaveConfirmModal({
            messageText: t("dialog.closeConfirm", { title: tab.title }),
            saveLabel: t("dialog.saveAndClose"),
          });
          if (choice === "cancel") return;
          if (choice === "save") {
            const ok = await this.saveTab(tab, false);
            if (!ok) return;
          }
        }
      }

      if (!this.store.tabs.some((t) => t.id === tabId)) return;

      this.cancelDraftTimer(tab.id);
      this.cancelAutoSaveTimer(tab.id);
      if (tab.filePath) {
        const normClosing = normalizePathKey(tab.filePath);
        const stillOpenElsewhere = this.store.tabs.some(
          (t) => t.id !== tab.id && t.filePath && normalizePathKey(t.filePath) === normClosing
        );
        if (!stillOpenElsewhere) {
          void invoke("unwatch_markdown_file", { path: tab.filePath });
        }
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
    } finally {
      this.closingTabIds.delete(tabId);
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
      const normOld = normalizePathKey(oldPath);
      for (const tab of this.store.tabs) {
        if (tab.filePath && normalizePathKey(tab.filePath) === normOld) {
          tab.filePath = actualPath;
          tab.title = extractFileName(actualPath);
          if (tab.isDirty) this.scheduleDraftSave(tab);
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
      void this.nav.refreshWorkspaceFileIndex(true);
      this.persistSession();
      void this.nav.promptAndRewriteRenamedNoteLinks(oldPath, actualPath);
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
      const rightId = this.compare?.mountedTabId ?? this.compare?.rightTabId;
      const rightTab = rightId ? this.store.tabs.find((t) => t.id === rightId) : undefined;
      this.compareEditor.applyAppearance(
        this.getEditorAppearance({
          viewMode: "editor",
          docPath: rightTab?.filePath ?? null,
          readOnly: Boolean(rightTab?.readOnly),
        })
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
    const isDefault =
      this.settings.editorFontSize === 14 && this.settings.previewFontSize === 15;
    this.elZoomToast.textContent = t(isDefault ? "zoom.toast" : "zoom.toastReset", {
      size: shownSize,
    });
    this.elZoomToast.title = t("zoom.resetTip");
    this.elZoomToast.classList.remove("hidden");
    this.scheduleZoomToastHide(isDefault ? 900 : 1800);
  }

  private scheduleZoomToastHide(delayMs: number): void {
    if (this.zoomToastTimer !== null) window.clearTimeout(this.zoomToastTimer);
    if (this.zoomToastHovered) {
      this.zoomToastTimer = null;
      return;
    }
    this.zoomToastTimer = window.setTimeout(() => {
      this.zoomToastTimer = null;
      this.elZoomToast.classList.add("hidden");
    }, delayMs);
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

  private async openTemplatesDir(): Promise<void> {
    try {
      const dir = await invoke<string>("ensure_templates_dir");
      await this.revealInExplorer(dir);
    } catch (err) {
      await message(t("template.loadFail", { err: String(err) }), {
        title: "LiteMark",
        kind: "error",
      });
    }
  }

  private async openTemplatePicker(): Promise<void> {
    try {
      const templates = await invoke<Array<{ name: string; path: string; content: string }>>(
        "list_templates"
      );
      const entries = templates.map((tpl) => ({
        label: tpl.name,
        detail: `${tpl.name}.md`,
        onSelect: () => {
          const content = renderTemplateContent(tpl.content, tpl.name);
          const fresh = this.createTab({
            title: `${tpl.name}.md`,
            content,
            isDirty: true,
          });
          this.activateTab(fresh.id);
        },
      }));
      entries.push({
        label: t("template.openDirLabel"),
        detail: t("template.openDirDetail"),
        onSelect: () => {
          void this.openTemplatesDir();
        },
      });
      this.palette.openTemplatePicker(entries);
    } catch (err) {
      await message(t("template.loadFail", { err: String(err) }), {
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

  private isLocalImageSafeToTrash(imgPath: string, docPath: string | null): boolean {
    const normImg = normalizePathKey(imgPath);
    const allowedRoots: string[] = [];
    if (this.ws.dir) {
      allowedRoots.push(normalizePathKey(this.ws.dir).replace(/\/+$/, ""));
    }
    if (docPath) {
      const normDoc = normalizePathKey(docPath);
      const slash = normDoc.lastIndexOf("/");
      if (slash > 0) allowedRoots.push(normDoc.slice(0, slash));
    }
    for (const root of allowedRoots) {
      if (normImg === root || normImg.startsWith(`${root}/`)) {
        return true;
      }
    }
    return normImg.includes("/litemark/temp_assets/");
  }

  private resizeImageInActiveDoc(
    rawSrc: string,
    widthPercent: number | null,
    hintOffset?: number
  ): void {
    const active = this.store.getActiveTab();
    if (!active || active.readOnly) return;
    const docText = this.editor.view.state.doc.toString();
    const edit = rewriteImageWidthInDoc(docText, rawSrc, widthPercent, hintOffset);
    if (!edit) return;
    this.editor.view.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      userEvent: "input",
    });
  }

  private buildImageContextEntries(e: MouseEvent): ContextMenuEntry[] {
    const rawTarget = e.target as HTMLElement | null;
    const imgEl = rawTarget?.closest("img") as HTMLImageElement | null;
    if (!imgEl) return [];
    const active = this.store.getActiveTab();
    const rawSrc = imgEl.dataset.rawSrc || imgEl.getAttribute("src") || "";
    const parsedFrom = imgEl.dataset.imgFrom !== undefined ? Number(imgEl.dataset.imgFrom) : NaN;
    const hintOffset = Number.isFinite(parsedFrom) ? parsedFrom : undefined;

    const entries: ContextMenuEntry[] = [];

    if (active && !active.readOnly && rawSrc) {
      entries.push(
        {
          label: t("ctx.imgResize25"),
          onSelect: () => this.resizeImageInActiveDoc(rawSrc, 25, hintOffset),
        },
        {
          label: t("ctx.imgResize50"),
          onSelect: () => this.resizeImageInActiveDoc(rawSrc, 50, hintOffset),
        },
        {
          label: t("ctx.imgResize75"),
          onSelect: () => this.resizeImageInActiveDoc(rawSrc, 75, hintOffset),
        },
        {
          label: t("ctx.imgResize100"),
          onSelect: () => this.resizeImageInActiveDoc(rawSrc, 100, hintOffset),
        }
      );
    }

    const fsPath = resolveLocalImageFsPath(rawSrc, active?.filePath ?? null);
    if (fsPath) {
      if (entries.length > 0) entries.push({ separator: true });
      entries.push(
        {
          label: t("ctx.revealImage"),
          onSelect: () => this.revealInExplorer(fsPath),
        },
        {
          label: t("ctx.copyImagePath"),
          onSelect: () => navigator.clipboard?.writeText(fsPath),
        },
        {
          label: t("ctx.trashImage"),
          danger: true,
          onSelect: async () => {
            if (!this.isLocalImageSafeToTrash(fsPath, active?.filePath ?? null)) {
              await message(t("img.trashOutOfScope"), { title: "LiteMark", kind: "warning" });
              return;
            }
            const ok = await confirm(
              t("img.trashConfirm", { name: extractFileName(fsPath) }),
              { title: "LiteMark", kind: "warning" }
            );
            if (!ok) return;
            try {
              await invoke("move_to_trash", { path: fsPath });
              this.ws.refreshForPath(fsPath);
            } catch (err) {
              await message(String(err), { title: "LiteMark", kind: "error" });
            }
          },
        }
      );
    }

    if (entries.length > 0) {
      entries.push({ separator: true });
    }
    return entries;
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
      ...this.buildImageContextEntries(e),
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
      ...this.buildImageContextEntries(e),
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
    if (!active || active.readOnly) return;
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
        this.tocOutline.setHeadings(extractTocHeadings(text), false);
        return;
      }
      if (!this.compare.active && cur.viewMode === "editor") {
        return;
      }
      if (this.compare.active && this.compare.leftMode !== "preview") {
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
        if (!this.store.activeTabId) {
          if (this.store.tabs.length === 0) {
            const fresh = this.createTab({});
            this.activateTab(fresh.id);
          } else {
            this.activateTab(preferredTabId ?? this.store.tabs[0].id);
          }
        }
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
      this.nav.scheduleTagsRefresh(true);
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
    this.tabBar?.render();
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

  private scheduleStatsUpdate(immediate = false): void {
    if (this.selectionStats.chars > 0) {
      const doc = this.editor.view.state.doc;
      this.elStatusStats.textContent = t("status.statsSelected", {
        selChars: this.selectionStats.chars,
        selLines: this.selectionStats.lines,
        chars: doc.length,
        lines: doc.lines,
      });
      return;
    }
    if (this.statsTimer !== null) {
      window.clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
    if (immediate) {
      this.updateStats(this.editor.view.state.doc.toString());
      return;
    }
    this.statsTimer = window.setTimeout(() => {
      this.statsTimer = null;
      this.updateStats(this.editor.view.state.doc.toString());
    }, 220);
  }

  private updateStats(text: string): void {
    const chars = text.length;
    let lines = 1;
    let words = 0;
    let cjkChars = 0;
    let inWord = false;

    if (this.selectionStats.chars > 0) {
      for (let i = 0; i < chars; i++) {
        if (text.charCodeAt(i) === 10) lines++;
      }
      this.elStatusStats.textContent = t("status.statsSelected", {
        selChars: this.selectionStats.chars,
        selLines: this.selectionStats.lines,
        chars,
        lines,
      });
      return;
    }

    for (let i = 0; i < chars; i++) {
      const code = text.charCodeAt(i);
      if (code === 10) {
        lines++;
        inWord = false;
      } else if (code === 32 || code === 9 || code === 13) {
        inWord = false;
      } else {
        if (code >= 0x4e00 && code <= 0x9fff) cjkChars++;
        if (!inWord) {
          words++;
          inWord = true;
        }
      }
    }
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
    const reloadBtn = document.getElementById("btn-reload-external");
    if (tab.externalRemoved && tab.filePath) {
      this.elExternalMsg.textContent = t("external.removed", { title: tab.title });
      reloadBtn?.classList.add("hidden");
      this.elExternalBanner.classList.remove("hidden");
    } else if (tab.externalModified && tab.filePath) {
      this.elExternalMsg.textContent = t("external.modified", { title: tab.title });
      reloadBtn?.classList.remove("hidden");
      this.elExternalBanner.classList.remove("hidden");
    } else {
      reloadBtn?.classList.remove("hidden");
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
      case "file:new-from-template": {
        await this.openTemplatePicker();
        break;
      }
      case "file:open-templates-dir": {
        await this.openTemplatesDir();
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
      this.nav.scheduleTagsRefresh(true);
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
        if (active && !active.pinned) await this.closeTab(active.id);
        break;
      case "file:reopen":
        this.reopenLastClosedTab();
        break;
      case "file:toggle-pin":
        if (active) {
          this.store.togglePinTab(active.id);
          this.renderTabBar();
          if (this.compare.active) this.compare.populateSelects();
          this.persistSession();
        }
        break;
      case "file:copy-path":
        if (active?.filePath) {
          void navigator.clipboard?.writeText(active.filePath);
        }
        break;
      case "file:copy-rel-path":
        if (active?.filePath) {
          const rel = this.ws.dir ? this.ws.getRelativePath(active.filePath) : active.filePath;
          void navigator.clipboard?.writeText(rel);
        }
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
      case "edit:format-document": {
        if (!active || active.readOnly) break;
        flushActiveTableCell(this.editor.view);
        const raw = this.editor.view.state.doc.toString();
        const formatted = formatMarkdownDocument(raw);
        if (formatted !== raw) {
          const prevCursor = Math.min(this.editor.view.state.selection.main.head, formatted.length);
          this.editor.view.dispatch({
            changes: { from: 0, to: raw.length, insert: formatted },
            selection: { anchor: prevCursor },
            userEvent: "input",
          });
        }
        break;
      }
      case "edit:move-section-up":
      case "edit:move-section-down": {
        if (!active || active.readOnly) break;
        flushActiveTableCell(this.editor.view);
        const docText = this.editor.view.state.doc.toString();
        const cursor = this.editor.view.state.selection.main.head;
        const change = computeMoveSectionChange(
          docText,
          cursor,
          cmd === "edit:move-section-up" ? "up" : "down"
        );
        if (change) {
          this.editor.view.dispatch({
            changes: { from: change.from, to: change.to, insert: change.insert },
            selection: { anchor: change.nextCursor },
            scrollIntoView: true,
            userEvent: "move",
          });
        }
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
      case "app:custom-css":
        await this.openCustomCssFile();
        break;
      case "app:check-update":
        await this.checkForUpdates(false);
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
      case "view:fold-toggle":
        this.editor.toggleFoldAtCursor();
        break;
      case "view:fold-all":
        this.editor.foldAllSections();
        break;
      case "view:unfold-all":
        this.editor.unfoldAllSections();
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

    const btnNewTab = document.getElementById("btn-new-tab")!;
    btnNewTab.addEventListener("click", () => {
      void this.executeCommand("file:new");
    });
    btnNewTab.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.contextMenu.show(e.clientX, e.clientY, [
        {
          label: t("ctx.newBlankTab"),
          onSelect: () => this.executeCommand("file:new"),
        },
        {
          label: t("ctx.newFromTemplate"),
          onSelect: () => this.executeCommand("file:new-from-template"),
        },
        { separator: true },
        {
          label: t("ctx.openTemplatesDir"),
          onSelect: () => this.executeCommand("file:open-templates-dir"),
        },
      ]);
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
              this.tocOutline.headings.length > 0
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
              this.tocOutline.updateActiveItem(refLine);
            }
          });
        }
      },
      { passive: true }
    );

    this.elPreviewPane.addEventListener(
      "scroll",
      () => {
        if (this.previewTocRaf !== null) return;
        this.previewTocRaf = window.requestAnimationFrame(() => {
          this.previewTocRaf = null;
          this.tocOutline.updateActiveItem();
        });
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
      if (resizingMode === "workspace") {
        const rect = this.elWorkspace.getBoundingClientRect();
        const width = Math.max(160, Math.min(420, Math.round(e.clientX - rect.left)));
        this.ws.elSidebar.style.width = `${width}px`;
        return;
      }
      if (resizingMode === "single") {
        const primaryRect = this.elPrimaryWrap.getBoundingClientRect();
        if (primaryRect.width > 0) {
          const pct = Math.max(
            20,
            Math.min(80, ((e.clientX - primaryRect.left) / primaryRect.width) * 100)
          );
          this.applySplitPercent(pct);
        }
      } else {
        const rect = this.elWorkspace.getBoundingClientRect();
        const pct = Math.max(20, Math.min(80, ((e.clientX - rect.left) / rect.width) * 100));
        this.compare.widthPct = pct;
        this.elPrimaryWrap.style.flex = `0 0 ${pct}%`;
      }
    });
    const finishResize = () => {
      if (resizingMode === "single") {
        saveUserSettings(this.settings);
      } else if (resizingMode === "workspace") {
        const w = parseInt(this.ws.elSidebar.style.width, 10);
        if (Number.isFinite(w)) {
          try {
            localStorage.setItem("litemark:workspaceWidth", String(w));
          } catch {
            // Ignore storage quota errors
          }
        }
      }
      resizingMode = null;
    };
    window.addEventListener("mouseup", finishResize);
    window.addEventListener("blur", finishResize);

    // External change banner actions
    document.getElementById("btn-reload-external")!.addEventListener("click", async () => {
      const targetTab = this.store.getActiveTab();
      if (!targetTab || !targetTab.filePath) return;
      try {
        const res = await invoke<FileReadResult>("read_markdown_file", { path: targetTab.filePath });
        if (!res.exists) {
          targetTab.externalRemoved = true;
          targetTab.externalModified = true;
          targetTab.isDirty = true;
          if (targetTab.id === this.store.activeTabId) {
            this.updateExternalBanner(targetTab);
            this.renderTabBar();
          }
          return;
        }
        this.cancelDraftTimer(targetTab.id);
        this.cancelAutoSaveTimer(targetTab.id);
        targetTab.savedContent = res.content;
        targetTab.encoding = res.encoding;
        targetTab.lineEnding = res.lineEnding;
        targetTab.isDirty = false;
        targetTab.externalModified = false;
        targetTab.externalRemoved = false;
        void invoke("clear_draft", { tabId: targetTab.id });

        if (this.mountedTabId === targetTab.id) {
          this.editor.replaceDocumentText(res.content);
        } else {
          targetTab.editorState = this.editor.createState(
            res.content,
            this.getEditorAppearance({
              viewMode: targetTab.viewMode,
              docPath: targetTab.filePath,
              readOnly: Boolean(targetTab.readOnly),
            })
          );
        }
        this.renderTabBar();
        this.updateWindowTitle();
        if (targetTab.id === this.store.activeTabId) {
          this.updateStatusBar(targetTab);
          this.updateExternalBanner(targetTab);
        }
      } catch (err) {
        await message(t("dialog.openFail", { err: String(err) }), {
          title: "LiteMark",
          kind: "error",
        });
      }
    });

    document.getElementById("btn-dismiss-external")!.addEventListener("click", () => {
      const active = this.store.getActiveTab();
      if (active) {
        active.externalModified = false;
        active.externalRemoved = false;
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
      this.tocOutline.setFilterQuery(this.elTocFilter.value);
    });

    // Ctrl+Wheel real-time font zoom & Ctrl+Middle-Click quick reset captured at window level
    window.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey || !this.tocOutline.elLightbox.classList.contains("hidden")) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.deltaY !== 0) {
          this.adjustFontZoom(e.deltaY < 0 ? 1 : -1);
        }
      },
      { passive: false, capture: true }
    );
    window.addEventListener(
      "mousedown",
      (e) => {
        if (e.ctrlKey && e.button === 1 && this.tocOutline.elLightbox.classList.contains("hidden")) {
          e.preventDefault();
          e.stopPropagation();
          this.adjustFontZoom("reset");
        }
      },
      { capture: true }
    );
    window.addEventListener(
      "auxclick",
      (e) => {
        if (e.ctrlKey && e.button === 1 && this.tocOutline.elLightbox.classList.contains("hidden")) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      { capture: true }
    );

    this.elZoomToast.addEventListener("click", (e) => {
      e.stopPropagation();
      this.zoomToastHovered = false;
      this.adjustFontZoom("reset");
    });
    this.elZoomToast.addEventListener("mouseenter", () => {
      this.zoomToastHovered = true;
      if (this.zoomToastTimer !== null) {
        window.clearTimeout(this.zoomToastTimer);
        this.zoomToastTimer = null;
      }
    });
    this.elZoomToast.addEventListener("mouseleave", () => {
      this.zoomToastHovered = false;
      this.scheduleZoomToastHide(700);
    });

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

    this.elStatusStats.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleStatsPopover();
    });
    document.addEventListener("click", (e) => {
      if (
        !this.elStatsPopover.classList.contains("hidden") &&
        !this.elStatsPopover.contains(e.target as Node) &&
        e.target !== this.elStatusStats
      ) {
        this.elStatsPopover.classList.add("hidden");
      }
    });

    this.tocOutline.bindLightboxEvents();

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

        if (e.key === "Escape" && !this.tocOutline.elLightbox.classList.contains("hidden")) {
          e.preventDefault();
          this.tocOutline.closeLightbox();
          return;
        }

        const hasOpenModal = Boolean(document.querySelector(".modal-overlay:not(.hidden)"));
        if (hasOpenModal) {
          if (e.key === "Escape") {
            const confirmModal = document.getElementById("confirm-modal");
            if (confirmModal && !confirmModal.classList.contains("hidden")) {
              return;
            }
            const closableIds = ["settings-overlay", "export-modal", "recent-overlay", "palette-overlay"];
            for (const id of closableIds) {
              const el = document.getElementById(id);
              if (el && !el.classList.contains("hidden")) {
                e.preventDefault();
                el.classList.add("hidden");
                if (id === "palette-overlay") {
                  this.editor.view.focus();
                }
                return;
              }
            }
          }
          return;
        }

        if (e.key === "F1") {
          e.preventDefault();
          this.palette.open();
          return;
        }

        if (
          e.key === "Escape" &&
          this.focusMode &&
          !this.contextMenu.isOpen() &&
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
        if (event.payload.removed) {
          target.externalRemoved = true;
          target.isDirty = true;
          this.renderTabBar();
          this.updateWindowTitle();
        } else if (target.externalRemoved) {
          target.externalRemoved = false;
        }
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
        this.nav.scheduleTagsRefresh(false);
      }
    });

    const win = getCurrentWindow();
    await win.onResized(() => {
      void this.updateMaximizeButtonIcon();
    });
    await win.onCloseRequested(async (event) => {
      event.preventDefault();
      if (this.isClosing) return;
      this.isClosing = true;
      try {
        flushActiveTableCell(this.editor.view);
        if (!this.settings.hotExit) {
          for (const tab of [...this.store.tabs]) {
            if (!tab.isDirty) continue;
            const text = this.getTabText(tab);
            if (!tab.filePath && text.trim().length === 0) continue;
            const choice = await showSaveConfirmModal({
              messageText: t("dialog.exitConfirm", { title: tab.title }),
              saveLabel: t("dialog.saveAndExit"),
            });
            if (choice === "cancel") {
              this.isClosing = false;
              return;
            }
            if (choice === "save") {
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
            await this.openFilePath(p);
          } else if (/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(p)) {
            await this.handleDroppedImage(p);
          } else {
            const isDir = await invoke<boolean>("is_directory", { path: p }).catch(() => false);
            if (isDir) {
              await this.ws.openFolder(p);
              void this.nav.refreshWorkspaceFileIndex(true);
              this.nav.scheduleBacklinksRefresh(true);
      this.nav.scheduleTagsRefresh(true);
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
