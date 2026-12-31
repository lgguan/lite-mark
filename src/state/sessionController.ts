import { invoke } from "@tauri-apps/api/core";

import { EditorAppearance, EditorManager } from "../editor/editorManager";
import { UserSettings, loadSavedSession, saveSessionSnapshot } from "./settingsStore";
import { TabDoc, TabStore, ViewMode, normalizePathKey } from "./tabStore";

export interface DraftEntry {
  tabId: string;
  filePath: string | null;
  title: string;
  content: string;
  encoding: string;
  lineEnding: string;
  isDirty: boolean;
  updatedAt: number;
}

export interface SessionControllerDeps {
  store: TabStore;
  getSettings: () => UserSettings;
  getEditor: () => EditorManager;
  getMountedTabId: () => string | null;
  getPreviewScrollTop: () => number;
  getTabText: (tab: TabDoc) => string;
  getEditorAppearance: (override?: {
    viewMode?: ViewMode;
    docPath?: string | null;
  }) => EditorAppearance;
  openFilePath: (
    path: string,
    opts?: { explicitViewMode?: ViewMode; scrollTop?: number; skipActivate?: boolean }
  ) => Promise<TabDoc | null>;
  createTab: (opts: {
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
  }) => TabDoc;
  activateTab: (tabId: string) => void;
}

/**
 * Manages persisted session snapshots, Hot Exit draft scheduling/flushing, and startup restore.
 */
export class SessionController {
  public isRestoring = false;
  private draftTimers = new Map<string, number>();

  constructor(private deps: SessionControllerDeps) {}

  public cancelDraftTimer(tabId: string): void {
    const prev = this.draftTimers.get(tabId);
    if (prev !== undefined) {
      window.clearTimeout(prev);
      this.draftTimers.delete(tabId);
    }
  }

  public scheduleDraftSave(tab: TabDoc): void {
    if (!this.deps.getSettings().hotExit) return;
    this.cancelDraftTimer(tab.id);

    const timer = window.setTimeout(() => {
      this.draftTimers.delete(tab.id);
      const content = this.deps.getTabText(tab);
      // Only persist drafts for dirty tabs or non-empty untitled buffers; clean disk files live on disk.
      if (!tab.isDirty && (tab.filePath || content.length === 0)) {
        void invoke("clear_draft", { tabId: tab.id });
        return;
      }
      const entry: DraftEntry = {
        tabId: tab.id,
        filePath: tab.filePath,
        title: tab.title,
        content,
        encoding: tab.encoding,
        lineEnding: tab.lineEnding,
        isDirty: tab.isDirty,
        updatedAt: Date.now(),
      };
      void invoke("save_draft", { entry });
    }, 800);

    this.draftTimers.set(tab.id, timer);
  }

  public persistSession(): void {
    if (this.isRestoring || !this.deps.getSettings().restoreLastSession) return;
    const active = this.deps.store.getActiveTab();
    if (active && active.id === this.deps.getMountedTabId()) {
      active.scrollTop = this.deps.getPreviewScrollTop();
    }
    const tabs = this.deps.store.tabs
      .filter((t): t is TabDoc & { filePath: string } => Boolean(t.filePath))
      .map((t) => ({
        filePath: t.filePath,
        viewMode: t.viewMode,
        scrollTop: t.scrollTop,
        pinned: Boolean(t.pinned),
      }));
    saveSessionSnapshot({
      tabs,
      activeFilePath: active?.filePath ?? null,
      activeTabId: active?.id ?? null,
    });
  }

  public async flushAllDrafts(): Promise<void> {
    if (!this.deps.getSettings().hotExit) return;
    const writes: Promise<unknown>[] = [];
    const activeIds: string[] = [];
    for (const tab of this.deps.store.tabs) {
      this.cancelDraftTimer(tab.id);
      const content = this.deps.getTabText(tab);
      if (!tab.isDirty && (tab.filePath || content.length === 0)) continue;
      activeIds.push(tab.id);
      const entry: DraftEntry = {
        tabId: tab.id,
        filePath: tab.filePath,
        title: tab.title,
        content,
        encoding: tab.encoding,
        lineEnding: tab.lineEnding,
        isDirty: tab.isDirty,
        updatedAt: Date.now(),
      };
      writes.push(invoke("save_draft", { entry }));
    }
    await Promise.allSettled(writes);
    await invoke("prune_drafts", { activeTabIds: activeIds }).catch(() => {});
  }

  public async restoreSavedTabsAndDrafts(): Promise<string | null> {
    const settings = this.deps.getSettings();
    let preferredTabId: string | null = null;
    const savedSession = settings.restoreLastSession ? loadSavedSession() : null;

    if (savedSession) {
      for (const rec of savedSession.tabs) {
        const opened = await this.deps.openFilePath(rec.filePath, {
          explicitViewMode: rec.viewMode,
          scrollTop: rec.scrollTop,
          skipActivate: true,
        });
        if (opened && rec.pinned) {
          opened.pinned = true;
        }
        if (
          opened &&
          savedSession.activeFilePath &&
          normalizePathKey(rec.filePath) === normalizePathKey(savedSession.activeFilePath)
        ) {
          preferredTabId = opened.id;
        }
      }
    }

    if (settings.hotExit) {
      try {
        const drafts = await invoke<DraftEntry[]>("load_drafts");
        const rewrites: Promise<unknown>[] = [];
        for (const d of drafts) {
          if (d.filePath) {
            const existing = this.deps.store.findByPath(d.filePath);
            if (existing) {
              if (d.isDirty) {
                existing.encoding = d.encoding;
                existing.lineEnding = d.lineEnding;
                existing.editorState = this.deps.getEditor().createState(
                  d.content,
                  this.deps.getEditorAppearance({
                    viewMode: existing.viewMode,
                    docPath: existing.filePath,
                  })
                );
                existing.isDirty = true;
                // Persist under existing.id BEFORE pruneStaleDrafts() removes the old draft ID.
                rewrites.push(
                  invoke("save_draft", {
                    entry: {
                      ...d,
                      tabId: existing.id,
                      updatedAt: Date.now(),
                    },
                  }).catch(() => {})
                );
              }
              if (savedSession?.activeTabId === d.tabId) preferredTabId = existing.id;
            } else if (d.isDirty) {
              let diskSavedContent = "";
              try {
                const probe = await invoke<{ exists: boolean; content: string }>("read_markdown_file", {
                  path: d.filePath,
                });
                if (probe.exists) diskSavedContent = probe.content;
              } catch {
                // Keep empty savedContent if file is unavailable
              }
              const tab = this.deps.createTab({
                id: d.tabId,
                title: d.title,
                filePath: d.filePath,
                content: d.content,
                savedContent: diskSavedContent,
                encoding: d.encoding,
                lineEnding: d.lineEnding,
                isDirty: true,
              });
              void invoke("watch_markdown_file", { path: d.filePath });
              if (savedSession?.activeTabId === d.tabId) preferredTabId = tab.id;
            }
          } else if (d.content.length > 0) {
            const tab = this.deps.createTab({
              id: d.tabId,
              title: d.title,
              content: d.content,
              savedContent: "",
              encoding: d.encoding,
              lineEnding: d.lineEnding,
              isDirty: true,
            });
            if (savedSession?.activeTabId === d.tabId || !preferredTabId) {
              preferredTabId = tab.id;
            }
          }
        }
        if (rewrites.length > 0) {
          await Promise.allSettled(rewrites);
        }
      } catch {
        // Ignore draft load failure
      }
    }

    return preferredTabId;
  }

  public pruneStaleDrafts(): void {
    if (!this.deps.getSettings().hotExit) return;
    void invoke("prune_drafts", {
      activeTabIds: this.deps.store.tabs.map((tab) => tab.id),
    }).catch(() => {});
  }
}
