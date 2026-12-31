import { EditorState } from "@codemirror/state";

export type ViewMode = "wysiwyg" | "split" | "editor" | "preview";
export type ThemeMode = "light" | "dark";

export interface TabDoc {
  id: string;
  title: string;
  filePath: string | null;
  savedContent: string;
  isDirty: boolean;
  encoding: string;
  lineEnding: string;
  viewMode: ViewMode;
  editorState: EditorState;
  externalModified: boolean;
  externalRemoved?: boolean;
  readOnly?: boolean;
  pinned?: boolean;
  scrollTop: number;
}

export interface ClosedTabSnapshot {
  title: string;
  filePath: string | null;
  content: string;
  encoding: string;
  lineEnding: string;
  viewMode: ViewMode;
}

const RECENT_KEY = "litemark:recent:v1";

export function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, "/").toLowerCase();
}

export function loadRecentFiles(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return arr.filter((x): x is string => typeof x === "string").slice(0, 15);
      }
    }
  } catch {
    // Ignore
  }
  return [];
}

export function pushRecentFile(path: string): string[] {
  const norm = path.trim();
  const normKey = normalizePathKey(norm);
  const prev = loadRecentFiles().filter((p) => normalizePathKey(p) !== normKey);
  const next = [norm, ...prev].slice(0, 15);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function extractFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export class TabStore {
  public tabs: TabDoc[] = [];
  public activeTabId: string | null = null;
  public closedHistory: ClosedTabSnapshot[] = [];
  private untitledCounter = 0;

  public nextUntitledTitle(): string {
    this.untitledCounter += 1;
    return `Untitled-${this.untitledCounter}`;
  }

  public getActiveTab(): TabDoc | null {
    return this.tabs.find((t) => t.id === this.activeTabId) ?? null;
  }

  public findByPath(filePath: string): TabDoc | undefined {
    const target = normalizePathKey(filePath);
    return this.tabs.find((t) => (t.filePath ? normalizePathKey(t.filePath) === target : false));
  }

  public addTab(tab: TabDoc, activate = true): void {
    this.tabs.push(tab);
    if (activate) {
      this.activeTabId = tab.id;
    }
  }

  public removeTab(tabId: string): { nextActiveId: string | null } {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return { nextActiveId: this.activeTabId };

    const [removed] = this.tabs.splice(idx, 1);
    const text = removed.filePath ? "" : removed.editorState.doc.toString();
    if (removed.filePath || text.trim().length > 0) {
      this.closedHistory.push({
        title: removed.title,
        filePath: removed.filePath,
        content: text,
        encoding: removed.encoding,
        lineEnding: removed.lineEnding,
        viewMode: removed.viewMode,
      });
      if (this.closedHistory.length > 20) {
        this.closedHistory.shift();
      }
    }

    if (this.activeTabId === tabId) {
      const fallback = this.tabs[idx] ?? this.tabs[idx - 1] ?? null;
      this.activeTabId = fallback ? fallback.id : null;
    }

    return { nextActiveId: this.activeTabId };
  }

  public togglePinTab(tabId: string): boolean {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return false;
    const [tab] = this.tabs.splice(idx, 1);
    const nextPinned = !tab.pinned;
    tab.pinned = nextPinned;
    // Keep all pinned tabs contiguous at the left edge
    let insertAt = 0;
    while (insertAt < this.tabs.length && this.tabs[insertAt].pinned) {
      insertAt++;
    }
    this.tabs.splice(insertAt, 0, tab);
    return nextPinned;
  }

  public reorderTab(draggedId: string, targetId: string, insertAfter: boolean): boolean {
    if (draggedId === targetId) return false;
    const fromIdx = this.tabs.findIndex((t) => t.id === draggedId);
    const targetIdx = this.tabs.findIndex((t) => t.id === targetId);
    if (fromIdx === -1 || targetIdx === -1) return false;
    // Keep pinned and unpinned partitions separate
    if (Boolean(this.tabs[fromIdx].pinned) !== Boolean(this.tabs[targetIdx].pinned)) {
      return false;
    }

    const [moved] = this.tabs.splice(fromIdx, 1);
    const newTargetIdx = this.tabs.findIndex((t) => t.id === targetId);
    const insertIdx = insertAfter ? newTargetIdx + 1 : newTargetIdx;
    this.tabs.splice(insertIdx, 0, moved);
    return true;
  }
}
