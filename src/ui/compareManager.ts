import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { computeLineDiff } from "../editor/diffHighlight";
import { EditorAppearance, EditorManager } from "../editor/editorManager";
import { t } from "../i18n";
import { PreviewRenderer } from "../preview/previewRenderer";
import { TabDoc, TabStore, ThemeMode, ViewMode } from "../state/tabStore";

export interface CompareManagerDeps {
  store: TabStore;
  getLeftEditor: () => EditorManager;
  getRightEditor: () => EditorManager;
  getRightPreview: () => PreviewRenderer;
  getTabText: (tab: TabDoc) => string;
  getAppearance: (override?: {
    viewMode?: ViewMode;
    docPath?: string | null;
    readOnly?: boolean;
  }) => EditorAppearance;
  getMountedLeftTabId: () => string | null;
  getTheme: () => ThemeMode;
  getDefaultViewMode: () => ViewMode;
  applyViewMode: (mode: ViewMode) => void;
  applyTocVisibility: () => void;
  activateTab: (tabId: string) => void;
  openFilePath: (path: string, opts?: { skipActivate?: boolean }) => Promise<TabDoc | null>;
}

export class CompareController {
  public active = false;
  public rightTabId: string | null = null;
  public mountedTabId: string | null = null;
  public leftMode: "editor" | "preview" = "editor";
  public rightMode: "editor" | "preview" = "preview";
  public syncScroll = true;
  public widthPct = 50;
  public isSwapping = false;

  private scrollLock: "left" | "right" | null = null;
  private diffTimer: number | null = null;

  private elPrimaryWrap = document.getElementById("primary-pane-wrap")!;
  private elPreviewPane = document.getElementById("preview-pane")!;
  private elLeftBar = document.getElementById("compare-left-bar")!;
  private elLeftSelect = document.getElementById("compare-left-select") as HTMLSelectElement;
  private elResizer = document.getElementById("compare-resizer")!;
  private elPane = document.getElementById("compare-pane")!;
  private elRightSelect = document.getElementById("compare-right-select") as HTMLSelectElement;
  public readonly elEditorHost = document.getElementById("compare-editor-host")!;
  private elPreviewHost = document.getElementById("compare-preview-host")!;
  public readonly elPreviewContent = document.getElementById("compare-preview-content")!;
  private elBtnMode = document.getElementById("btn-compare-mode")!;
  private elChkSync = document.getElementById("chk-compare-sync") as HTMLInputElement;

  constructor(private deps: CompareManagerDeps) {}

  public toggle(force?: boolean): void {
    const next = force !== undefined ? force : !this.active;
    this.active = next;
    this.elBtnMode.classList.toggle("active", next);
    this.elLeftBar.classList.toggle("hidden", !next);
    this.elResizer.classList.toggle("hidden", !next);
    this.elPane.classList.toggle("hidden", !next);

    if (next) {
      const active = this.deps.store.getActiveTab();
      if (
        !this.rightTabId ||
        !this.deps.store.tabs.some((tab) => tab.id === this.rightTabId)
      ) {
        const other = this.deps.store.tabs.find((tab) => tab.id !== this.deps.store.activeTabId);
        this.rightTabId = other?.id ?? active?.id ?? null;
      }

      if (active) {
        this.leftMode = active.viewMode === "editor" ? "editor" : "preview";
        this.rightMode =
          this.rightTabId === active.id && this.leftMode === "editor"
            ? "preview"
            : this.leftMode;
      }

      this.elPrimaryWrap.style.flex = `0 0 ${this.widthPct}%`;
      this.elPane.style.flex = "1 1 0%";
      this.deps.applyViewMode(this.leftMode);
      this.populateSelects();
      this.renderRightPane();
      this.scheduleDiffUpdate(true);
    } else {
      this.flushMountedEditor();
      this.elPrimaryWrap.style.flex = "";
      this.elPane.style.flex = "";
      const active = this.deps.store.getActiveTab();
      this.deps.applyViewMode(active?.viewMode ?? this.deps.getDefaultViewMode());
      this.scheduleDiffUpdate(true);
    }
    this.deps.applyTocVisibility();
  }

  public scheduleDiffUpdate(immediate = false): void {
    if (this.diffTimer !== null) {
      window.clearTimeout(this.diffTimer);
      this.diffTimer = null;
    }
    const leftEditor = this.deps.getLeftEditor();
    const rightEditor = this.deps.getRightEditor();
    if (!this.active) {
      leftEditor.setDiffLineHighlights(new Map());
      rightEditor.setDiffLineHighlights(new Map());
      return;
    }
    const run = () => {
      this.diffTimer = null;
      if (!this.active) return;
      const lTab = this.deps.store.getActiveTab();
      const rTab = this.deps.store.tabs.find((tab) => tab.id === this.rightTabId) ?? null;
      if (!lTab || !rTab) {
        leftEditor.setDiffLineHighlights(new Map());
        rightEditor.setDiffLineHighlights(new Map());
        return;
      }
      const diff = computeLineDiff(this.deps.getTabText(lTab), this.deps.getTabText(rTab));
      leftEditor.setDiffLineHighlights(this.leftMode === "editor" ? diff.leftLines : new Map());
      if (this.rightMode === "editor" && this.mountedTabId) {
        rightEditor.setDiffLineHighlights(diff.rightLines);
      } else {
        rightEditor.setDiffLineHighlights(new Map());
      }
    };
    if (immediate) {
      run();
    } else {
      this.diffTimer = window.setTimeout(run, 180);
    }
  }

  public populateSelects(): void {
    const fillSelect = (sel: HTMLSelectElement, selectedId: string | null) => {
      sel.innerHTML = "";
      for (const tab of this.deps.store.tabs) {
        const opt = document.createElement("option");
        opt.value = tab.id;
        opt.textContent = tab.filePath ? `${tab.title} (${tab.filePath})` : tab.title;
        if (tab.id === selectedId) opt.selected = true;
        sel.appendChild(opt);
      }
    };
    fillSelect(this.elLeftSelect, this.deps.store.activeTabId);
    fillSelect(this.elRightSelect, this.rightTabId);
  }

  public flushMountedEditor(): void {
    if (this.mountedTabId) {
      const prevRight = this.deps.store.tabs.find((tab) => tab.id === this.mountedTabId);
      if (prevRight) {
        prevRight.editorState = this.deps.getRightEditor().view.state;
      }
      this.mountedTabId = null;
    }
  }

  public renderRightPane(): void {
    if (!this.active) {
      this.flushMountedEditor();
      return;
    }
    const rTab = this.deps.store.tabs.find((tab) => tab.id === this.rightTabId) ?? null;
    if (rTab && rTab.id === this.deps.getMountedLeftTabId() && this.rightMode === "editor") {
      // Avoid two writable CodeMirror views editing the same TabDoc simultaneously
      this.rightMode = "preview";
    }

    this.elEditorHost.classList.toggle("hidden", this.rightMode !== "editor");
    this.elPreviewHost.classList.toggle("hidden", this.rightMode !== "preview");

    document.querySelectorAll<HTMLButtonElement>("[data-right-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.rightMode === this.rightMode);
    });
    document.querySelectorAll<HTMLButtonElement>("[data-left-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.leftMode === this.leftMode);
    });

    if (!rTab) {
      this.flushMountedEditor();
      this.elPreviewContent.innerHTML = `<p style="color:var(--text-muted)">${t("compare.pickRight")}</p>`;
      return;
    }

    if (this.rightMode === "editor") {
      if (this.mountedTabId !== rTab.id) {
        this.flushMountedEditor();
        this.isSwapping = true;
        try {
          this.deps.getRightEditor().swapState(
            rTab.editorState,
            this.deps.getAppearance({
              viewMode: "editor",
              docPath: rTab.filePath,
              readOnly: Boolean(rTab.readOnly),
            })
          );
          this.mountedTabId = rTab.id;
        } finally {
          this.isSwapping = false;
        }
      }
    } else {
      this.flushMountedEditor();
      const text = this.deps.getTabText(rTab);
      void this.deps.getRightPreview().render(text, rTab.filePath, this.deps.getTheme());
    }
    this.scheduleDiffUpdate(true);
  }

  public bindEvents(): void {
    this.elBtnMode.addEventListener("click", () => this.toggle());
    document.getElementById("btn-compare-close")!.addEventListener("click", () => {
      this.toggle(false);
    });
    this.elLeftSelect.addEventListener("change", () => {
      this.deps.activateTab(this.elLeftSelect.value);
    });
    this.elRightSelect.addEventListener("change", () => {
      this.rightTabId = this.elRightSelect.value;
      this.renderRightPane();
    });
    document.getElementById("btn-compare-open")!.addEventListener("click", async () => {
      const picked = await openDialog({
        multiple: false,
        filters: [
          { name: t("dialog.openFilterMd"), extensions: ["md", "markdown", "mdown", "txt"] },
          { name: t("dialog.openFilterAll"), extensions: ["*"] },
        ],
      });
      if (typeof picked === "string") {
        const opened = await this.deps.openFilePath(picked, { skipActivate: true });
        if (opened) {
          this.rightTabId = opened.id;
          this.populateSelects();
          this.renderRightPane();
        }
      }
    });
    document.querySelectorAll<HTMLButtonElement>("[data-left-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.leftMode = btn.dataset.leftMode as "editor" | "preview";
        if (this.active) {
          this.deps.applyViewMode(this.leftMode);
          this.renderRightPane();
        }
      });
    });
    document.querySelectorAll<HTMLButtonElement>("[data-right-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.rightMode = btn.dataset.rightMode as "editor" | "preview";
        this.renderRightPane();
      });
    });
    this.elChkSync.addEventListener("change", () => {
      this.syncScroll = this.elChkSync.checked;
    });
    this.bindSyncScroll();
  }

  private bindSyncScroll(): void {
    const syncPair = (src: HTMLElement, dst: HTMLElement, who: "left" | "right") => {
      if (!this.active || !this.syncScroll || this.scrollLock) return;
      const srcMax = Math.max(1, src.scrollHeight - src.clientHeight);
      const dstMax = Math.max(1, dst.scrollHeight - dst.clientHeight);
      const ratio = src.scrollTop / srcMax;
      this.scrollLock = who;
      dst.scrollTop = ratio * dstMax;
      window.setTimeout(() => {
        this.scrollLock = null;
      }, 60);
    };

    const leftEditor = this.deps.getLeftEditor();
    const rightEditor = this.deps.getRightEditor();
    const getLeftScroller = () =>
      this.leftMode === "editor" ? leftEditor.view.scrollDOM : this.elPreviewPane;
    const getRightScroller = () =>
      this.rightMode === "editor" ? rightEditor.view.scrollDOM : this.elPreviewHost;

    leftEditor.view.scrollDOM.addEventListener(
      "scroll",
      () => syncPair(leftEditor.view.scrollDOM, getRightScroller(), "left"),
      { passive: true }
    );
    this.elPreviewPane.addEventListener(
      "scroll",
      () => syncPair(this.elPreviewPane, getRightScroller(), "left"),
      { passive: true }
    );
    rightEditor.view.scrollDOM.addEventListener(
      "scroll",
      () => syncPair(rightEditor.view.scrollDOM, getLeftScroller(), "right"),
      { passive: true }
    );
    this.elPreviewHost.addEventListener(
      "scroll",
      () => syncPair(this.elPreviewHost, getLeftScroller(), "right"),
      { passive: true }
    );
  }
}
