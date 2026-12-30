import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import { t } from "../i18n";
import { extractFileName, normalizePathKey } from "../state/tabStore";
import { ContextMenuController, ContextMenuEntry } from "./contextMenu";

export interface WorkspaceEntry {
  name: string;
  path: string;
  isDir: boolean;
}

const WS_CHEVRON_RIGHT_SVG = `<svg class="ws-entry-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>`;
const WS_CHEVRON_DOWN_SVG = `<svg class="ws-entry-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5L6 8l3.5-3.5"/></svg>`;
const WS_FOLDER_ICON_SVG = `<svg class="ws-entry-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H6l1.5 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5Z"/></svg>`;
const WS_FILE_ICON_SVG = `<svg class="ws-entry-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6L9 2Z"/><path d="M9 2v4h4"/></svg>`;

export interface WorkspaceSidebarDeps {
  contextMenu: ContextMenuController;
  getDefaults: () => { encoding: string; lineEnding: string };
  getActiveFilePath: () => string | null;
  openFilePath: (path: string, opts?: { skipActivate?: boolean }) => Promise<unknown>;
  openInCompareRight: (filePath: string) => Promise<void>;
  renameFileOnDisk: (oldPath: string, rawNewName: string, oldName: string) => Promise<unknown>;
  revealInExplorer: (path: string) => Promise<void>;
  trashPathAndCloseTabs: (targetPath: string, isDir: boolean) => Promise<void>;
  onRequestOpenFolder: () => Promise<void>;
}

export class WorkspaceSidebarController {
  public dir: string | null = localStorage.getItem("litemark:workspaceDir");
  public open: boolean = localStorage.getItem("litemark:workspaceOpen") === "1";

  private expandedDirs = new Set<string>();
  private dirCache = new Map<string, WorkspaceEntry[]>();
  private filterQuery = "";
  private pendingInput: { parentDir: string; kind: "file" | "folder" } | null = null;
  private renamingPath: string | null = null;

  public readonly elSidebar = document.getElementById("folder-sidebar")!;
  private elResizer = document.getElementById("ws-resizer")!;
  private elFolderName = document.getElementById("ws-folder-name")!;
  private elFilter = document.getElementById("ws-filter") as HTMLInputElement;
  private elTree = document.getElementById("ws-tree")!;
  private elBtnToggle = document.getElementById("btn-sidebar-toggle")!;

  constructor(private deps: WorkspaceSidebarDeps) {}

  public applyVisibility(): void {
    this.elSidebar.classList.toggle("hidden", !this.open);
    this.elResizer.classList.toggle("hidden", !this.open);
    this.elBtnToggle.classList.toggle("active", this.open);
    const savedWidth = Number(localStorage.getItem("litemark:workspaceWidth"));
    if (Number.isFinite(savedWidth) && savedWidth >= 160 && savedWidth <= 420) {
      this.elSidebar.style.width = `${savedWidth}px`;
    }
    localStorage.setItem("litemark:workspaceOpen", this.open ? "1" : "0");
  }

  public toggle(): void {
    this.open = !this.open;
    this.applyVisibility();
    if (this.open && this.dir && !this.dirCache.has(this.dir)) {
      void this.openFolder(this.dir, true);
    }
  }

  private openToken = 0;

  public async openFolder(dirPath: string, quiet = false): Promise<void> {
    const token = ++this.openToken;
    this.dir = dirPath;
    this.open = true;
    localStorage.setItem("litemark:workspaceDir", dirPath);
    this.dirCache.clear();
    this.expandedDirs = new Set([dirPath]);
    this.elFolderName.textContent = extractFileName(dirPath) || dirPath;
    this.applyVisibility();
    try {
      const entries = await invoke<WorkspaceEntry[]>("list_workspace_entries", { dirPath });
      if (token !== this.openToken) return;
      this.dirCache.set(dirPath, entries);
      void invoke("watch_workspace_dir", { dirPath });
    } catch (err) {
      if (token !== this.openToken) return;
      if (!quiet) {
        await message(String(err), { title: "LiteMark", kind: "error" });
      }
      this.dir = null;
      localStorage.removeItem("litemark:workspaceDir");
      void invoke("unwatch_workspace_dir");
    }
    this.render();
  }

  public refreshForPath(filePath: string): void {
    if (!this.dir) return;
    const normRoot = normalizePathKey(this.dir).replace(/\/+$/, "");
    const normFile = normalizePathKey(filePath);
    if (normFile !== normRoot && !normFile.startsWith(`${normRoot}/`)) return;
    const lastSlash = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
    const parent = lastSlash > 0 ? filePath.slice(0, lastSlash) : this.dir;
    const normParent = normalizePathKey(parent);
    const matchKey =
      Array.from(this.expandedDirs).find((d) => normalizePathKey(d) === normParent) ??
      (normParent === normRoot ? this.dir : null);
    this.dirCache.delete(parent);
    if (matchKey) {
      this.dirCache.delete(matchKey);
      void invoke<WorkspaceEntry[]>("list_workspace_entries", { dirPath: matchKey })
        .then((entries) => {
          this.dirCache.set(matchKey, entries);
          if (!this.renamingPath && !this.pendingInput) {
            this.render();
          }
        })
        .catch(() => {});
    }
  }

  public handleDirRemoved(dirPath: string): void {
    const normTarget = normalizePathKey(dirPath).replace(/\/+$/, "");
    for (const d of Array.from(this.expandedDirs)) {
      const nd = normalizePathKey(d);
      if (nd === normTarget || nd.startsWith(`${normTarget}/`)) {
        this.expandedDirs.delete(d);
      }
    }
    for (const k of Array.from(this.dirCache.keys())) {
      const nk = normalizePathKey(k);
      if (nk === normTarget || nk.startsWith(`${normTarget}/`)) {
        this.dirCache.delete(k);
      }
    }
  }

  public handleEntriesChanged(changedDir: string): void {
    if (!this.dir) return;
    const normChanged = normalizePathKey(changedDir).replace(/\/+$/, "");
    const normRoot = normalizePathKey(this.dir).replace(/\/+$/, "");
    if (normChanged !== normRoot && !normChanged.startsWith(`${normRoot}/`)) return;

    const matchKey =
      Array.from(this.expandedDirs).find((d) => normalizePathKey(d).replace(/\/+$/, "") === normChanged) ??
      (normChanged === normRoot ? this.dir : null);

    this.dirCache.delete(changedDir);
    if (matchKey) {
      this.dirCache.delete(matchKey);
      void invoke<WorkspaceEntry[]>("list_workspace_entries", { dirPath: matchKey })
        .then((entries) => {
          this.dirCache.set(matchKey, entries);
          if (!this.renamingPath && !this.pendingInput) {
            this.render();
          }
        })
        .catch(() => {});
    }
  }

  public getRelativePath(targetPath: string): string {
    if (!this.dir) return targetPath;
    const rootClean = this.dir.replace(/[\\/]+$/, "");
    const normRoot = normalizePathKey(rootClean);
    const normTarget = targetPath.replace(/\\/g, "/");
    if (normTarget.toLowerCase().startsWith(`${normRoot}/`)) {
      return normTarget.slice(normRoot.length + 1);
    }
    return targetPath;
  }

  public updateActiveHighlight(): void {
    const activeRaw = this.deps.getActiveFilePath();
    const activeKey = activeRaw ? normalizePathKey(activeRaw) : null;
    this.elTree.querySelectorAll<HTMLElement>(".ws-entry[data-file-path]").forEach((row) => {
      const rowPath = row.dataset.filePath;
      row.classList.toggle("active", Boolean(activeKey && rowPath && normalizePathKey(rowPath) === activeKey));
    });
  }

  public async startCreate(parentDir: string, kind: "file" | "folder"): Promise<void> {
    this.expandedDirs.add(parentDir);
    if (!this.dirCache.has(parentDir)) {
      try {
        const entries = await invoke<WorkspaceEntry[]>("list_workspace_entries", {
          dirPath: parentDir,
        });
        this.dirCache.set(parentDir, entries);
      } catch {
        this.dirCache.set(parentDir, []);
      }
    }
    this.pendingInput = { parentDir, kind };
    this.render();
  }

  public openFolderContextMenu(e: MouseEvent, dirPath: string): void {
    e.preventDefault();
    e.stopPropagation();
    const isRoot =
      this.dir !== null && normalizePathKey(dirPath) === normalizePathKey(this.dir);

    const entries: ContextMenuEntry[] = [
      {
        label: t("ctx.newFile"),
        onSelect: () => this.startCreate(dirPath, "file"),
      },
      {
        label: t("ctx.newFolder"),
        onSelect: () => this.startCreate(dirPath, "folder"),
      },
      { separator: true },
      {
        label: t("ctx.revealExplorer"),
        onSelect: () => this.deps.revealInExplorer(dirPath),
      },
      {
        label: t("ctx.copyPath"),
        onSelect: () => navigator.clipboard?.writeText(dirPath),
      },
    ];
    if (!isRoot) {
      entries.push(
        { separator: true },
        {
          label: t("ctx.moveToTrash"),
          danger: true,
          onSelect: () => this.deps.trashPathAndCloseTabs(dirPath, true),
        }
      );
    }
    this.deps.contextMenu.show(e.clientX, e.clientY, entries);
  }

  private openFileContextMenu(e: MouseEvent, filePath: string): void {
    e.preventDefault();
    e.stopPropagation();
    const entries: ContextMenuEntry[] = [
      {
        label: t("ctx.open"),
        onSelect: () => this.deps.openFilePath(filePath),
      },
      {
        label: t("ctx.openCompareRight"),
        onSelect: () => this.deps.openInCompareRight(filePath),
      },
      { separator: true },
      {
        label: t("ctx.rename"),
        onSelect: () => {
          this.renamingPath = filePath;
          this.render();
        },
      },
      {
        label: t("ctx.revealExplorer"),
        onSelect: () => this.deps.revealInExplorer(filePath),
      },
      {
        label: t("ctx.copyPath"),
        onSelect: () => navigator.clipboard?.writeText(filePath),
      },
      {
        label: t("ctx.copyRelPath"),
        onSelect: () => navigator.clipboard?.writeText(this.getRelativePath(filePath)),
      },
      { separator: true },
      {
        label: t("ctx.moveToTrash"),
        danger: true,
        onSelect: () => this.deps.trashPathAndCloseTabs(filePath, false),
      },
    ];
    this.deps.contextMenu.show(e.clientX, e.clientY, entries);
  }

  public bindEvents(): void {
    document.getElementById("btn-ws-collapse")!.addEventListener("click", () => {
      this.open = false;
      this.applyVisibility();
    });
    document.getElementById("btn-ws-open")!.addEventListener("click", () => {
      void this.deps.onRequestOpenFolder();
    });
    document.getElementById("btn-ws-refresh")!.addEventListener("click", async () => {
      if (!this.dir) return;
      const targets = [this.dir, ...Array.from(this.expandedDirs)];
      this.dirCache.clear();
      for (const dirPath of targets) {
        try {
          const entries = await invoke<WorkspaceEntry[]>("list_workspace_entries", { dirPath });
          this.dirCache.set(dirPath, entries);
        } catch {
          // Ignore missing subdir
        }
      }
      this.render();
    });
    document.getElementById("btn-ws-new")!.addEventListener("click", () => {
      if (!this.dir) {
        void this.deps.onRequestOpenFolder();
        return;
      }
      void this.startCreate(this.dir, "file");
    });
    this.elTree.addEventListener("contextmenu", (e) => {
      if (!this.dir) return;
      if ((e.target as HTMLElement).closest(".ws-entry")) return;
      this.openFolderContextMenu(e, this.dir);
    });
    this.elFilter.addEventListener("input", () => {
      this.filterQuery = this.elFilter.value;
      this.render();
    });
  }

  public render(): void {
    this.elTree.innerHTML = "";
    const rootDir = this.dir;
    if (!rootDir) {
      const cta = document.createElement("div");
      cta.className = "ws-empty-cta";
      const hint = document.createElement("span");
      hint.textContent = t("ws.emptyPrompt");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tb-btn tb-accent";
      btn.textContent = t("ws.openFolder");
      btn.addEventListener("click", () => void this.deps.onRequestOpenFolder());
      cta.appendChild(hint);
      cta.appendChild(btn);
      this.elTree.appendChild(cta);
      return;
    }

    this.elFolderName.textContent = extractFileName(rootDir) || rootDir;

    const appendPendingInput = (parentDir: string, depth: number) => {
      if (!this.pendingInput || this.pendingInput.parentDir !== parentDir) return;
      const kind = this.pendingInput.kind;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ws-new-input";
      input.style.marginLeft = `${8 + depth * 12}px`;
      input.style.width = `calc(100% - ${12 + depth * 12}px)`;
      input.placeholder =
        kind === "folder" ? t("ws.newFolderPlaceholder") : t("ws.newPlaceholder");
      let settled = false;
      const finishNew = async (confirmCreate: boolean) => {
        if (settled) return;
        settled = true;
        this.pendingInput = null;
        const rawName = input.value.trim();
        this.render();
        if (!confirmCreate || !rawName) return;
        const safeName = rawName.replace(/[<>:"/\\|?*]/g, "");
        if (!safeName) return;
        const sep = parentDir.includes("\\") ? "\\" : "/";
        const baseClean = parentDir.replace(/[\\/]+$/, "");
        if (kind === "folder") {
          const folderPath = `${baseClean}${sep}${safeName}`;
          try {
            await invoke("create_workspace_folder", { dirPath: folderPath });
            this.dirCache.delete(parentDir);
            const entries = await invoke<WorkspaceEntry[]>("list_workspace_entries", {
              dirPath: parentDir,
            });
            this.dirCache.set(parentDir, entries);
            this.expandedDirs.add(folderPath);
            this.dirCache.set(folderPath, []);
            this.render();
          } catch (err) {
            await message(t("ctx.folderCreateFail", { err: String(err) }), {
              title: "LiteMark",
              kind: "error",
            });
          }
          return;
        }
        const finalName = /\.[a-z0-9]+$/i.test(safeName) ? safeName : `${safeName}.md`;
        const targetPath = `${baseClean}${sep}${finalName}`;
        try {
          const check = await invoke<{ exists: boolean }>("read_markdown_file", { path: targetPath });
          if (!check.exists) {
            const defaults = this.deps.getDefaults();
            await invoke("write_markdown_file", {
              path: targetPath,
              content: "",
              encoding: defaults.encoding,
              lineEnding: defaults.lineEnding,
            });
            this.dirCache.delete(parentDir);
            const entries = await invoke<WorkspaceEntry[]>("list_workspace_entries", {
              dirPath: parentDir,
            });
            this.dirCache.set(parentDir, entries);
            this.render();
          }
          await this.deps.openFilePath(targetPath);
        } catch (err) {
          await message(String(err), { title: "LiteMark", kind: "error" });
        }
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void finishNew(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          void finishNew(false);
        }
      });
      input.addEventListener("blur", () => void finishNew(false));
      this.elTree.appendChild(input);
      window.setTimeout(() => input.focus(), 0);
    };

    const activeRaw = this.deps.getActiveFilePath();
    const activePath = activeRaw ? normalizePathKey(activeRaw) : null;
    const filter = this.filterQuery.trim().toLowerCase();
    let renderedCount = 0;

    const hasRecursiveFilterMatch = (dirPath: string): boolean => {
      if (!filter) return true;
      const entries = this.dirCache.get(dirPath) ?? [];
      for (const s of entries) {
        if (s.name.toLowerCase().includes(filter)) return true;
        if (s.isDir && this.expandedDirs.has(s.path) && hasRecursiveFilterMatch(s.path)) {
          return true;
        }
      }
      return false;
    };

    const appendEntries = (dirPath: string, depth: number) => {
      appendPendingInput(dirPath, depth);
      const entries = this.dirCache.get(dirPath) ?? [];
      for (const entry of entries) {
        if (entry.isDir) {
          const expanded = this.expandedDirs.has(entry.path);
          const hasFilterMatch =
            !filter ||
            entry.name.toLowerCase().includes(filter) ||
            (expanded && hasRecursiveFilterMatch(entry.path));
          if (!hasFilterMatch) continue;

          const row = document.createElement("div");
          row.className = "ws-entry";
          row.style.paddingLeft = `${8 + depth * 12}px`;
          row.title = entry.path;
          row.innerHTML = `${expanded ? WS_CHEVRON_DOWN_SVG : WS_CHEVRON_RIGHT_SVG}${WS_FOLDER_ICON_SVG}<span class="ws-entry-label"></span>`;
          row.querySelector<HTMLElement>(".ws-entry-label")!.textContent = entry.name;
          row.addEventListener("click", async () => {
            if (this.expandedDirs.has(entry.path)) {
              this.expandedDirs.delete(entry.path);
            } else {
              this.expandedDirs.add(entry.path);
              if (!this.dirCache.has(entry.path)) {
                try {
                  const loaded = await invoke<WorkspaceEntry[]>("list_workspace_entries", {
                    dirPath: entry.path,
                  });
                  this.dirCache.set(entry.path, loaded);
                } catch {
                  this.dirCache.set(entry.path, []);
                }
              }
            }
            this.render();
          });
          row.addEventListener("contextmenu", (e) => this.openFolderContextMenu(e, entry.path));
          this.elTree.appendChild(row);
          renderedCount++;
          if (expanded) {
            appendEntries(entry.path, depth + 1);
          }
        } else {
          if (filter && !entry.name.toLowerCase().includes(filter)) continue;
          const row = document.createElement("div");
          const isActive = activePath !== null && normalizePathKey(entry.path) === activePath;
          row.className = "ws-entry" + (isActive ? " active" : "");
          row.dataset.filePath = entry.path;
          row.style.paddingLeft = `${16 + depth * 12}px`;
          row.title = entry.path;

          if (this.renamingPath === entry.path) {
            const icon = document.createElement("span");
            icon.className = "ws-entry-icon-wrap";
            icon.innerHTML = WS_FILE_ICON_SVG;
            const input = document.createElement("input");
            input.type = "text";
            input.className = "ws-entry-rename";
            input.value = entry.name;
            let settled = false;
            const finishRename = async (commit: boolean) => {
              if (settled) return;
              settled = true;
              this.renamingPath = null;
              try {
                if (commit) {
                  await this.deps.renameFileOnDisk(entry.path, input.value, entry.name);
                }
              } finally {
                this.render();
              }
            };
            input.addEventListener("keydown", (e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                void finishRename(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                void finishRename(false);
              }
            });
            input.addEventListener("blur", () => void finishRename(true));
            input.addEventListener("click", (e) => e.stopPropagation());
            row.appendChild(icon);
            row.appendChild(input);
            this.elTree.appendChild(row);
            window.requestAnimationFrame(() => {
              input.focus();
              const dotIdx = input.value.lastIndexOf(".");
              input.setSelectionRange(0, dotIdx > 0 ? dotIdx : input.value.length);
            });
            renderedCount++;
            continue;
          }

          row.innerHTML = `${WS_FILE_ICON_SVG}<span class="ws-entry-label"></span>`;
          row.querySelector<HTMLElement>(".ws-entry-label")!.textContent = entry.name;
          row.addEventListener("click", () => void this.deps.openFilePath(entry.path));
          row.addEventListener("contextmenu", (e) => this.openFileContextMenu(e, entry.path));
          this.elTree.appendChild(row);
          renderedCount++;
        }
      }
    };

    appendEntries(rootDir, 0);
    if (renderedCount === 0 && !this.pendingInput) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = t("ws.emptyMatch");
      this.elTree.appendChild(empty);
    }
  }
}
