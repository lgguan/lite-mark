import { invoke } from "@tauri-apps/api/core";
import { confirm, message } from "@tauri-apps/plugin-dialog";

import { EditorManager } from "../editor/editorManager";
import {
  buildNewNotePath,
  formatWikiCompletion,
  parseWikiLinkInner,
  resolveWorkspaceNoteTarget,
  splitLinkTargetAndAnchor,
} from "../editor/noteLinks";
import { t } from "../i18n";
import { extractTocHeadings } from "../preview/markdownEngine";
import {
  PreviewRenderer,
  TocHeadingItem,
  openExternalUrlSafely,
} from "../preview/previewRenderer";
import { TabDoc, TabStore, extractFileName, normalizePathKey } from "../state/tabStore";
import { WorkspaceEntry } from "./workspaceSidebar";

export interface NavLocation {
  filePath: string | null;
  tabId: string;
  line: number;
}

interface FileReadProbe {
  path: string;
  exists: boolean;
}

export interface BacklinkHit {
  path: string;
  relPath: string;
  line: number;
  snippet: string;
}

/**
 * Bounded browser-style Back / Forward location stack for cross-note & heading jumps.
 */
export class NavigationHistory {
  private stack: NavLocation[] = [];
  private index = -1;

  constructor(private readonly maxEntries = 50) {}

  private sameLocation(a: NavLocation | undefined, b: NavLocation): boolean {
    if (!a) return false;
    const sameDoc =
      a.filePath && b.filePath
        ? a.filePath.toLowerCase() === b.filePath.toLowerCase()
        : a.tabId === b.tabId;
    return sameDoc && a.line === b.line;
  }

  public record(loc: NavLocation): void {
    const safeLoc: NavLocation = { ...loc, line: Math.max(1, Math.floor(loc.line)) };
    if (this.sameLocation(this.stack[this.index], safeLoc)) return;
    if (this.index < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.index + 1);
    }
    this.stack.push(safeLoc);
    if (this.stack.length > this.maxEntries) {
      this.stack.shift();
    }
    this.index = this.stack.length - 1;
  }

  public back(current?: NavLocation): NavLocation | null {
    if (current && !this.sameLocation(this.stack[this.index], current)) {
      this.record(current);
    }
    if (this.index <= 0) return null;
    this.index -= 1;
    return this.stack[this.index];
  }

  public forward(): NavLocation | null {
    if (this.index < 0 || this.index >= this.stack.length - 1) return null;
    this.index += 1;
    return this.stack[this.index];
  }

  public canGoBack(): boolean {
    return this.index > 0;
  }

  public canGoForward(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  public clear(): void {
    this.stack = [];
    this.index = -1;
  }
}

export interface NoteNavigationDeps {
  store: TabStore;
  getEditor: () => EditorManager;
  getPreview: () => PreviewRenderer;
  getMountedTabId: () => string | null;
  getWorkspaceDir: () => string | null;
  getCurrentCursorLine: () => number;
  getCurrentHeadings: () => TocHeadingItem[];
  getTabText: (tab: TabDoc) => string;
  getDefaults: () => { encoding: string; lineEnding: string };
  isTocVisible: () => boolean;
  openFilePath: (
    path: string,
    opts?: { line?: number | null; skipActivate?: boolean }
  ) => Promise<TabDoc | null>;
  activateTab: (tabId: string) => void;
  refreshWorkspacePath: (path: string) => void;
  scheduleDraftSave: (tab: TabDoc) => void;
  onTabsDirtyChanged: () => void;
  getCompareEditor?: () => { mountedTabId: string | null; editor: EditorManager };
  flushActiveTableCell?: () => void;
}

const BACKLINKS_COLLAPSED_KEY = "litemark:backlinksCollapsed";

export class NoteNavigationController {
  public readonly history = new NavigationHistory(50);

  private workspaceFilePaths: string[] = [];
  private workspaceIndexDir: string | null = null;
  private workspaceIndexPending = false;
  private isNavigatingHistory = false;
  private backlinksCollapsed = localStorage.getItem(BACKLINKS_COLLAPSED_KEY) === "1";
  private backlinksTimer: number | null = null;
  private backlinksToken = 0;

  private elSection = document.getElementById("backlinks-section");
  private elToggleBtn = document.getElementById("btn-backlinks-toggle") as HTMLButtonElement | null;
  private elChevron = document.getElementById("backlinks-chevron");
  private elCount = document.getElementById("backlinks-count");
  private elList = document.getElementById("backlinks-list");

  constructor(private deps: NoteNavigationDeps) {
    this.applyBacklinksCollapseState();
  }

  public bindEvents(): void {
    this.elToggleBtn?.addEventListener("click", () => {
      this.backlinksCollapsed = !this.backlinksCollapsed;
      localStorage.setItem(BACKLINKS_COLLAPSED_KEY, this.backlinksCollapsed ? "1" : "0");
      this.applyBacklinksCollapseState();
      if (!this.backlinksCollapsed) {
        this.scheduleBacklinksRefresh(true);
      }
    });

    // Mouse Back / Forward side buttons
    window.addEventListener("mouseup", (e) => {
      if (e.button === 3) {
        e.preventDefault();
        void this.navigateBack();
      } else if (e.button === 4) {
        e.preventDefault();
        void this.navigateForward();
      }
    });
  }

  private applyBacklinksCollapseState(): void {
    if (this.elList) {
      this.elList.classList.toggle("hidden", this.backlinksCollapsed);
    }
    if (this.elChevron) {
      this.elChevron.textContent = this.backlinksCollapsed ? "▸" : "▾";
    }
    this.elToggleBtn?.setAttribute("aria-expanded", String(!this.backlinksCollapsed));
  }

  public currentLocation(): NavLocation | null {
    const active = this.deps.store.getActiveTab();
    if (!active) return null;
    return {
      filePath: active.filePath,
      tabId: active.id,
      line: this.deps.getCurrentCursorLine(),
    };
  }

  public recordCurrentPosition(): void {
    if (this.isNavigatingHistory) return;
    const loc = this.currentLocation();
    if (loc) this.history.record(loc);
  }

  public async navigateBack(): Promise<void> {
    const target = this.history.back(this.currentLocation() ?? undefined);
    if (!target) return;
    await this.jumpToLocation(target);
  }

  public async navigateForward(): Promise<void> {
    const target = this.history.forward();
    if (!target) return;
    await this.jumpToLocation(target);
  }

  private async jumpToLocation(loc: NavLocation): Promise<void> {
    this.isNavigatingHistory = true;
    try {
      if (loc.filePath) {
        await this.deps.openFilePath(loc.filePath, { line: loc.line });
      } else {
        const exists = this.deps.store.tabs.find((tab) => tab.id === loc.tabId);
        if (exists) {
          this.deps.activateTab(exists.id);
          this.deps.getEditor().jumpToLine(loc.line);
        }
      }
    } finally {
      this.isNavigatingHistory = false;
    }
  }

  public async refreshWorkspaceFileIndex(force = false): Promise<void> {
    const wsDir = this.deps.getWorkspaceDir();
    if (!wsDir) {
      this.workspaceFilePaths = [];
      this.workspaceIndexDir = null;
      return;
    }
    if (this.workspaceIndexPending) return;
    if (!force && this.workspaceIndexDir === wsDir && this.workspaceFilePaths.length > 0) {
      return;
    }
    this.workspaceIndexPending = true;
    try {
      const files = await invoke<WorkspaceEntry[]>("list_workspace_files_recursive", {
        rootPath: wsDir,
        maxFiles: 2000,
      });
      this.workspaceFilePaths = files.map((f) => f.path);
      this.workspaceIndexDir = wsDir;
    } catch {
      this.workspaceFilePaths = [];
    } finally {
      this.workspaceIndexPending = false;
    }
  }

  private collectNoteCandidates(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const pushPath = (p: string | null | undefined) => {
      if (!p) return;
      const key = normalizePathKey(p);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(p);
    };
    const wsDir = this.deps.getWorkspaceDir();
    if (wsDir && this.workspaceIndexDir === wsDir) {
      for (const p of this.workspaceFilePaths) pushPath(p);
    }
    for (const tab of this.deps.store.tabs) pushPath(tab.filePath);
    return out;
  }

  public getWikiLinkCandidates(
    query: string
  ): Array<{ label: string; detail?: string; insertText: string }> {
    const wsDir = this.deps.getWorkspaceDir();
    if (wsDir && (this.workspaceIndexDir !== wsDir || this.workspaceFilePaths.length === 0)) {
      void this.refreshWorkspaceFileIndex(false);
    }
    const allPaths = this.collectNoteCandidates();
    if (allPaths.length === 0) return [];
    const q = query.trim().toLowerCase();
    const normRoot = wsDir ? `${wsDir.replace(/\\/g, "/").replace(/\/+$/, "")}/` : "";
    const results: Array<{ label: string; detail?: string; insertText: string }> = [];

    for (const p of allPaths) {
      const insertText = formatWikiCompletion(p, wsDir, allPaths);
      const norm = p.replace(/\\/g, "/");
      const rel =
        normRoot && norm.toLowerCase().startsWith(normRoot.toLowerCase())
          ? norm.slice(normRoot.length)
          : extractFileName(p);
      const detail = rel !== `${insertText}.md` && rel !== insertText ? rel : undefined;
      if (!q || insertText.toLowerCase().includes(q) || rel.toLowerCase().includes(q)) {
        results.push({ label: insertText, detail, insertText });
        if (results.length >= 12) break;
      }
    }
    return results;
  }

  private async jumpToHeadingAnchorInDoc(rawAnchor: string): Promise<void> {
    const active = this.deps.store.getActiveTab();
    if (!active) return;
    let decoded = rawAnchor;
    try {
      decoded = decodeURIComponent(rawAnchor);
    } catch {
      // Keep raw
    }
    const lower = decoded.toLowerCase();
    const currentHeadings = this.deps.getCurrentHeadings();
    const headings =
      currentHeadings.length > 0
        ? currentHeadings
        : extractTocHeadings(this.deps.getTabText(active));
    const hit = headings.find(
      (h) => h.id === decoded || h.id.toLowerCase() === lower || h.text.toLowerCase() === lower
    );

    if (active.viewMode === "preview") {
      this.deps.getPreview().scrollToAnchor(decoded);
      return;
    }
    if (hit?.line) {
      this.deps.getEditor().jumpToLine(hit.line);
      this.deps.getEditor().view.focus();
      if (active.viewMode === "split") {
        this.deps.getPreview().scrollToAnchor(hit.id);
      }
    } else if (active.viewMode === "split") {
      this.deps.getPreview().scrollToAnchor(decoded);
    }
  }

  private async openNoteFileAndAnchor(filePath: string, anchor: string | null): Promise<void> {
    const lineMatch = anchor ? /^L(\d+)(?:-L?\d+)?$/i.exec(anchor) : null;
    if (lineMatch) {
      const line = parseInt(lineMatch[1], 10);
      await this.deps.openFilePath(filePath, { line });
      this.recordCurrentPosition();
      return;
    }
    const tab = await this.deps.openFilePath(filePath);
    if (!tab) return;
    if (!anchor) {
      this.recordCurrentPosition();
      return;
    }
    const headings = extractTocHeadings(this.deps.getTabText(tab));
    const lower = anchor.toLowerCase();
    const hit = headings.find(
      (h) => h.id === anchor || h.id.toLowerCase() === lower || h.text.toLowerCase() === lower
    );
    if (tab.viewMode === "preview") {
      this.deps.getPreview().scrollToAnchor(hit?.id ?? anchor);
    } else if (hit?.line) {
      this.deps.getEditor().jumpToLine(hit.line);
      this.deps.getEditor().view.focus();
      if (tab.viewMode === "split") {
        this.deps.getPreview().scrollToAnchor(hit.id);
      }
    }
    this.recordCurrentPosition();
  }

  public async handleOpenLink(rawHref: string): Promise<void> {
    const href = rawHref.trim();
    if (!href) return;
    if (/^(?:https?|mailto):/i.test(href)) {
      await openExternalUrlSafely(href);
      return;
    }
    if (/^file:/i.test(href)) {
      // Only allow local drive file:///C:/... URLs; reject UNC / remote hosts (`file://host/...`)
      // to prevent outbound Windows SMB/NTLMv2 credential leaks and never fall back to openUrl.
      const localMatch = href.match(/^file:\/\/\/([a-zA-Z]:[\\/][\s\S]*)$/);
      if (!localMatch) {
        return;
      }
      const { pathPart, anchor } = splitLinkTargetAndAnchor(localMatch[1]);
      let decodedPath = pathPart;
      try {
        decodedPath = decodeURIComponent(pathPart);
      } catch {
        // Keep raw
      }
      const winPath = decodedPath.replace(/\//g, "\\");
      if (/^\\\\/.test(winPath)) return;
      if (/\.(md|markdown|mdown|txt)$/i.test(winPath)) {
        this.recordCurrentPosition();
        await this.openNoteFileAndAnchor(winPath, anchor);
      } else {
        await invoke("reveal_in_explorer", { path: winPath }).catch(() => {});
      }
      return;
    }
    if (href.startsWith("#")) {
      this.recordCurrentPosition();
      await this.jumpToHeadingAnchorInDoc(href.slice(1));
      this.recordCurrentPosition();
      return;
    }

    const active = this.deps.store.getActiveTab();
    const activePath = active?.filePath ?? null;
    const wsDir = this.deps.getWorkspaceDir();
    if (wsDir && (this.workspaceIndexDir !== wsDir || this.workspaceFilePaths.length === 0)) {
      await this.refreshWorkspaceFileIndex(false);
    }
    const candidates = this.collectNoteCandidates();

    const isWiki = href.startsWith("[[") && href.endsWith("]]");
    let pathPart = "";
    let anchor: string | null = null;
    if (isWiki) {
      const parsed = parseWikiLinkInner(href.slice(2, -2));
      pathPart = parsed.target;
      anchor = parsed.anchor;
    } else {
      const split = splitLinkTargetAndAnchor(href);
      pathPart = split.pathPart;
      anchor = split.anchor;
    }

    if (!pathPart && anchor) {
      this.recordCurrentPosition();
      await this.jumpToHeadingAnchorInDoc(anchor);
      this.recordCurrentPosition();
      return;
    }

    this.recordCurrentPosition();

    const resolved = resolveWorkspaceNoteTarget(pathPart, activePath, candidates);
    if (resolved) {
      await this.openNoteFileAndAnchor(resolved, anchor);
      return;
    }

    const fallbackPath = buildNewNotePath(pathPart, activePath, wsDir);
    if (!fallbackPath) return;

    const probe = await invoke<FileReadProbe>("read_markdown_file", {
      path: fallbackPath,
    }).catch(() => null);
    if (probe?.exists) {
      await this.openNoteFileAndAnchor(probe.path, anchor);
      return;
    }

    if (isWiki) {
      const ok = await confirm(t("noteLink.createPrompt", { name: pathPart }), {
        title: t("noteLink.createTitle"),
        kind: "info",
      });
      if (!ok) return;
      const baseTitle = pathPart.split(/[/\\]/).pop() ?? pathPart;
      const defaults = this.deps.getDefaults();
      await invoke("write_markdown_file", {
        path: fallbackPath,
        content: `# ${baseTitle}\n`,
        encoding: defaults.encoding,
        lineEnding: defaults.lineEnding,
      });
      this.deps.refreshWorkspacePath(fallbackPath);
      await this.refreshWorkspaceFileIndex(true);
      await this.openNoteFileAndAnchor(fallbackPath, anchor);
    }
  }

  public async replaceWorkspaceText(
    query: string,
    replacement: string,
    caseSensitive: boolean
  ): Promise<{ filesModified: number; replacements: number }> {
    if (!query) return { filesModified: 0, replacements: 0 };

    const wsDir = this.deps.getWorkspaceDir();
    const confirmMsg = wsDir
      ? t("palette.replaceConfirmWs", { query, replacement })
      : t("palette.replaceConfirmTabs", { query, replacement });
    const confirmed = await confirm(confirmMsg, {
      title: "LiteMark",
      kind: "warning",
    });
    if (!confirmed) return { filesModified: 0, replacements: 0 };

    this.deps.flushActiveTableCell?.();

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, caseSensitive ? "g" : "gi");

    let filesModified = 0;
    let replacements = 0;
    const skipPaths: string[] = [];
    let anyDirtyChanged = false;
    const mountedTabId = this.deps.getMountedTabId();
    const compareInfo = this.deps.getCompareEditor?.();
    const wsNormPrefix = wsDir ? `${normalizePathKey(wsDir).replace(/\/+$/, "")}/` : null;

    for (const tab of this.deps.store.tabs) {
      if (tab.filePath) skipPaths.push(tab.filePath);
      if (tab.readOnly) continue;
      if (wsNormPrefix && (!tab.filePath || !normalizePathKey(tab.filePath).startsWith(wsNormPrefix))) {
        continue;
      }
      const text = this.deps.getTabText(tab);
      const changes: Array<{ from: number; to: number; insert: string }> = [];
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        changes.push({ from: m.index, to: m.index + m[0].length, insert: replacement });
        if (m[0].length === 0) regex.lastIndex++;
      }
      if (changes.length === 0) continue;

      filesModified += 1;
      replacements += changes.length;

      if (tab.id === mountedTabId) {
        this.deps.getEditor().view.dispatch({ changes, userEvent: "input" });
      } else if (compareInfo && tab.id === compareInfo.mountedTabId) {
        compareInfo.editor.view.dispatch({ changes, userEvent: "input" });
      } else {
        const nextState = tab.editorState.update({ changes }).state;
        tab.editorState = nextState;
        const nextText = nextState.doc.toString();
        const dirty = tab.filePath ? nextText !== tab.savedContent : nextText.length > 0;
        if (tab.isDirty !== dirty) {
          tab.isDirty = dirty;
          anyDirtyChanged = true;
        }
        this.deps.scheduleDraftSave(tab);
      }
    }

    if (anyDirtyChanged) {
      this.deps.onTabsDirtyChanged();
    }

    if (wsDir) {
      try {
        const diskRes = await invoke<{
          filesModified: number;
          replacements: number;
          modifiedPaths: string[];
        }>("replace_workspace_text", {
          rootPath: wsDir,
          query,
          replacement,
          caseSensitive,
          skipPaths,
        });
        filesModified += diskRes.filesModified;
        replacements += diskRes.replacements;
      } catch (err) {
        await message(String(err), { title: "LiteMark", kind: "error" });
      }
    }

    if (replacements > 0) {
      await message(t("palette.replaceDone", { files: filesModified, count: replacements }), {
        title: "LiteMark",
        kind: "info",
      });
      this.scheduleBacklinksRefresh(true);
    }

    return { filesModified, replacements };
  }

  public scheduleBacklinksRefresh(immediate = false): void {
    if (!this.elSection || !this.elList || !this.elCount) return;
    if (this.backlinksTimer !== null) {
      window.clearTimeout(this.backlinksTimer);
      this.backlinksTimer = null;
    }

    const active = this.deps.store.getActiveTab();
    const wsDir = this.deps.getWorkspaceDir();
    if (!wsDir) {
      this.elCount.textContent = "0";
      this.elList.innerHTML = `<div class="backlinks-empty">${t("toc.backlinksNoWorkspace")}</div>`;
      return;
    }
    if (!active?.filePath) {
      this.elCount.textContent = "0";
      this.elList.innerHTML = `<div class="backlinks-empty">${t("toc.backlinksEmpty")}</div>`;
      return;
    }
    if (!this.deps.isTocVisible() || this.backlinksCollapsed) return;

    const targetPath = active.filePath;
    const token = ++this.backlinksToken;
    this.backlinksTimer = window.setTimeout(() => {
      this.backlinksTimer = null;
      void invoke<BacklinkHit[]>("find_workspace_backlinks", {
        rootPath: wsDir,
        targetPath,
      })
        .then((hits) => {
          if (token !== this.backlinksToken) return;
          this.renderBacklinks(hits);
        })
        .catch(() => {
          if (token !== this.backlinksToken) return;
          this.renderBacklinks([]);
        });
    }, immediate ? 0 : 180);
  }

  private renderBacklinks(hits: BacklinkHit[]): void {
    if (!this.elList || !this.elCount) return;
    this.elCount.textContent = String(hits.length);
    this.elList.innerHTML = "";
    if (hits.length === 0) {
      const empty = document.createElement("div");
      empty.className = "backlinks-empty";
      empty.textContent = t("toc.backlinksEmpty");
      this.elList.appendChild(empty);
      return;
    }

    for (const hit of hits) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "backlinks-item";

      const pathSpan = document.createElement("span");
      pathSpan.className = "backlinks-item-path";
      pathSpan.textContent = `${hit.relPath}:${hit.line}`;
      btn.appendChild(pathSpan);

      if (hit.snippet) {
        const snipSpan = document.createElement("span");
        snipSpan.className = "backlinks-item-snippet";
        snipSpan.textContent = hit.snippet;
        btn.appendChild(snipSpan);
      }

      btn.addEventListener("click", () => {
        this.recordCurrentPosition();
        void this.deps.openFilePath(hit.path, { line: hit.line }).then(() => {
          this.recordCurrentPosition();
        });
      });

      this.elList.appendChild(btn);
    }
  }
}
