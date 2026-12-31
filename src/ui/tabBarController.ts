import { t } from "../i18n";
import { TabDoc, TabStore } from "../state/tabStore";
import { ContextMenuController, ContextMenuEntry } from "./contextMenu";

const TAB_CLOSE_ICON_SVG =
  '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>';
const TAB_PIN_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707s.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146z"/></svg>';

export interface TabBarDeps {
  store: TabStore;
  contextMenu: ContextMenuController;
  getCloseShortcut: () => string;
  getRenamingTabId: () => string | null;
  clearRenamingTabId: () => void;
  getWorkspaceDir: () => string | null;
  getRelativePath: (path: string) => string;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onCloseMultipleTabs: (tabIds: string[]) => Promise<void> | void;
  onStartRename: (tabId: string) => void;
  onCommitRename: (tabId: string, nextTitle: string) => Promise<void> | void;
  onRevealInExplorer: (path: string) => Promise<void> | void;
  onTrashPath: (path: string) => Promise<void> | void;
  onTabsChanged: () => void;
}

/**
 * Manages the titlebar tab strip (pinned non-scrolling container + scrollable unpinned container),
 * drag-reordering within partitions, inline tab rename, and the tab context menu.
 */
export class TabBarController {
  private suppressNextTabClick = false;
  private elPinnedContainer: HTMLElement | null;
  private elTabsContainer: HTMLElement | null;

  constructor(private deps: TabBarDeps) {
    this.elPinnedContainer = document.getElementById("pinned-tabs-container");
    this.elTabsContainer = document.getElementById("tabs-container");
  }

  public render(): void {
    if (!this.elTabsContainer) return;
    if (this.elPinnedContainer) this.elPinnedContainer.innerHTML = "";
    this.elTabsContainer.innerHTML = "";
    let activeEl: HTMLElement | null = null;
    const renamingId = this.deps.getRenamingTabId();

    for (const tab of this.deps.store.tabs) {
      const hostContainer =
        tab.pinned && this.elPinnedContainer ? this.elPinnedContainer : this.elTabsContainer;
      const btn = document.createElement("div");
      const isActive = tab.id === this.deps.store.activeTabId;
      btn.className = `tab-item${isActive ? " active" : ""}${tab.pinned ? " is-pinned" : ""}`;
      btn.dataset.tabId = tab.id;
      btn.setAttribute("role", "tab");
      btn.title = t("tab.tooltip", { target: tab.filePath ?? tab.title });
      if (isActive) activeEl = btn;

      if (renamingId === tab.id) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "tab-rename-input";
        input.value = tab.title;
        let done = false;
        const finish = (commit: boolean) => {
          if (done) return;
          done = true;
          if (commit) {
            void this.deps.onCommitRename(tab.id, input.value);
          } else {
            this.deps.clearRenamingTabId();
            this.render();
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
        hostContainer.appendChild(btn);
        window.requestAnimationFrame(() => {
          input.focus();
          const dotIdx = input.value.lastIndexOf(".");
          input.setSelectionRange(0, dotIdx > 0 ? dotIdx : input.value.length);
        });
        continue;
      }

      if (tab.pinned) {
        const pinIcon = document.createElement("span");
        pinIcon.className = "tab-pin-icon";
        pinIcon.innerHTML = TAB_PIN_ICON_SVG;
        pinIcon.title = t("ctx.unpinTab");
        btn.appendChild(pinIcon);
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

      if (!tab.pinned) {
        const closeBtn = document.createElement("button");
        closeBtn.className = "tab-close";
        closeBtn.innerHTML = TAB_CLOSE_ICON_SVG;
        closeBtn.title = t("tab.close", { shortcut: this.deps.getCloseShortcut() });
        closeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void this.deps.onCloseTab(tab.id);
        });
        btn.appendChild(closeBtn);
      }

      btn.addEventListener("click", () => {
        if (this.suppressNextTabClick) {
          this.suppressNextTabClick = false;
          return;
        }
        this.deps.onActivateTab(tab.id);
      });

      btn.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
        const startX = e.clientX;
        let dragging = false;
        let dropTargetId: string | null = null;
        let dropAfter = false;

        const clearIndicators = () => {
          hostContainer.querySelectorAll<HTMLElement>(".tab-item").forEach((el) => {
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
            hostContainer.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")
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

        const cleanupDrag = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", onCancel);
          clearIndicators();
        };

        const onCancel = () => {
          cleanupDrag();
          dragging = false;
          dropTargetId = null;
        };

        const onUp = () => {
          cleanupDrag();
          if (dragging) {
            this.suppressNextTabClick = true;
            window.setTimeout(() => {
              this.suppressNextTabClick = false;
            }, 60);
            if (dropTargetId && this.deps.store.reorderTab(tab.id, dropTargetId, dropAfter)) {
              this.render();
              this.deps.onTabsChanged();
            }
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", onCancel);
      });

      btn.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.deps.onStartRename(tab.id);
      });
      btn.addEventListener("auxclick", (e) => {
        if (e.button === 1 && !tab.pinned) {
          e.preventDefault();
          void this.deps.onCloseTab(tab.id);
        }
      });
      btn.addEventListener("contextmenu", (e) => this.openContextMenu(e, tab));

      hostContainer.appendChild(btn);
    }

    activeEl?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  public openContextMenu(e: MouseEvent, tab: TabDoc): void {
    e.preventDefault();
    e.stopPropagation();
    const idx = this.deps.store.tabs.findIndex((item) => item.id === tab.id);
    const otherIds = this.deps.store.tabs
      .filter((item) => item.id !== tab.id && !item.pinned)
      .map((item) => item.id);
    const rightIds =
      idx >= 0
        ? this.deps.store.tabs
            .slice(idx + 1)
            .filter((item) => !item.pinned)
            .map((item) => item.id)
        : [];

    const entries: ContextMenuEntry[] = [
      {
        label: tab.pinned ? t("ctx.unpinTab") : t("ctx.pinTab"),
        onSelect: () => {
          this.deps.store.togglePinTab(tab.id);
          this.render();
          this.deps.onTabsChanged();
        },
      },
      { separator: true },
      {
        label: t("ctx.closeTab"),
        disabled: Boolean(tab.pinned),
        onSelect: () => this.deps.onCloseTab(tab.id),
      },
      {
        label: t("ctx.closeOthers"),
        disabled: otherIds.length === 0,
        onSelect: () => this.deps.onCloseMultipleTabs(otherIds),
      },
      {
        label: t("ctx.closeRight"),
        disabled: rightIds.length === 0,
        onSelect: () => this.deps.onCloseMultipleTabs(rightIds),
      },
      { separator: true },
      {
        label: t("ctx.rename"),
        onSelect: () => this.deps.onStartRename(tab.id),
      },
    ];

    if (tab.filePath) {
      const targetPath = tab.filePath;
      entries.push(
        {
          label: t("ctx.revealExplorer"),
          onSelect: () => this.deps.onRevealInExplorer(targetPath),
        },
        {
          label: t("ctx.copyPath"),
          onSelect: () => navigator.clipboard?.writeText(targetPath),
        }
      );
      if (this.deps.getWorkspaceDir()) {
        const relPath = this.deps.getRelativePath(targetPath);
        entries.push({
          label: t("ctx.copyRelPath"),
          onSelect: () => navigator.clipboard?.writeText(relPath),
        });
      }
      entries.push(
        { separator: true },
        {
          label: t("ctx.moveToTrash"),
          danger: true,
          onSelect: () => this.deps.onTrashPath(targetPath),
        }
      );
    }

    this.deps.contextMenu.show(e.clientX, e.clientY, entries);
  }
}
