import { I18nKey, t } from "../i18n";

export interface CommandItem {
  id: string;
  labelKey: I18nKey;
}

export const COMMAND_LIST: CommandItem[] = [
  { id: "file:new", labelKey: "cmd.file:new" },
  { id: "file:new-from-template", labelKey: "cmd.file:new-from-template" },
  { id: "file:open-templates-dir", labelKey: "cmd.file:open-templates-dir" },
  { id: "file:open", labelKey: "cmd.file:open" },
  { id: "file:open-folder", labelKey: "cmd.file:open-folder" },
  { id: "file:save", labelKey: "cmd.file:save" },
  { id: "file:save-as", labelKey: "cmd.file:save-as" },
  { id: "file:save-all", labelKey: "cmd.file:save-all" },
  { id: "file:cleanup-images", labelKey: "cmd.file:cleanup-images" },
  { id: "file:close", labelKey: "cmd.file:close" },
  { id: "file:reopen", labelKey: "cmd.file:reopen" },
  { id: "file:toggle-pin", labelKey: "cmd.file:toggle-pin" },
  { id: "file:copy-path", labelKey: "cmd.file:copy-path" },
  { id: "file:copy-rel-path", labelKey: "cmd.file:copy-rel-path" },
  { id: "edit:undo", labelKey: "cmd.edit:undo" },
  { id: "edit:redo", labelKey: "cmd.edit:redo" },
  { id: "edit:find", labelKey: "cmd.edit:find" },
  { id: "edit:replace", labelKey: "cmd.edit:replace" },
  { id: "edit:find-in-workspace", labelKey: "cmd.edit:find-in-workspace" },
  { id: "edit:goto-line", labelKey: "cmd.edit:goto-line" },
  { id: "edit:format-document", labelKey: "cmd.edit:format-document" },
  { id: "edit:move-section-up", labelKey: "cmd.edit:move-section-up" },
  { id: "edit:move-section-down", labelKey: "cmd.edit:move-section-down" },
  { id: "nav:back", labelKey: "cmd.nav:back" },
  { id: "nav:forward", labelKey: "cmd.nav:forward" },
  { id: "edit:indent", labelKey: "cmd.edit:indent" },
  { id: "edit:outdent", labelKey: "cmd.edit:outdent" },
  { id: "edit:paste-plain", labelKey: "cmd.edit:paste-plain" },
  { id: "edit:copy-rich-text", labelKey: "cmd.edit:copy-rich-text" },
  { id: "app:quick-open", labelKey: "cmd.app:quick-open" },
  { id: "app:settings", labelKey: "cmd.app:settings" },
  { id: "app:custom-css", labelKey: "cmd.app:custom-css" },
  { id: "app:check-update", labelKey: "cmd.app:check-update" },
  { id: "export:markdown", labelKey: "cmd.export:markdown" },
  { id: "export:html", labelKey: "cmd.export:html" },
  { id: "export:pdf", labelKey: "cmd.export:pdf" },
  { id: "export:png", labelKey: "cmd.export:png" },
  { id: "fmt:bold", labelKey: "cmd.fmt:bold" },
  { id: "fmt:italic", labelKey: "cmd.fmt:italic" },
  { id: "fmt:underline", labelKey: "cmd.fmt:underline" },
  { id: "fmt:highlight", labelKey: "cmd.fmt:highlight" },
  { id: "fmt:strike", labelKey: "cmd.fmt:strike" },
  { id: "fmt:sup", labelKey: "cmd.fmt:sup" },
  { id: "fmt:sub", labelKey: "cmd.fmt:sub" },
  { id: "fmt:code", labelKey: "cmd.fmt:code" },
  { id: "fmt:clear", labelKey: "cmd.fmt:clear" },
  { id: "fmt:codeblock", labelKey: "cmd.fmt:codeblock" },
  { id: "fmt:link", labelKey: "cmd.fmt:link" },
  { id: "fmt:image", labelKey: "cmd.fmt:image" },
  { id: "fmt:emoji", labelKey: "cmd.fmt:emoji" },
  { id: "fmt:toc-marker", labelKey: "cmd.fmt:toc-marker" },
  { id: "fmt:toc-static", labelKey: "cmd.fmt:toc-static" },
  { id: "fmt:frontmatter", labelKey: "cmd.fmt:frontmatter" },
  { id: "fmt:details", labelKey: "cmd.fmt:details" },
  { id: "fmt:h1", labelKey: "cmd.fmt:h1" },
  { id: "fmt:h2", labelKey: "cmd.fmt:h2" },
  { id: "fmt:h3", labelKey: "cmd.fmt:h3" },
  { id: "fmt:h4", labelKey: "cmd.fmt:h4" },
  { id: "fmt:h5", labelKey: "cmd.fmt:h5" },
  { id: "fmt:h6", labelKey: "cmd.fmt:h6" },
  { id: "fmt:ul", labelKey: "cmd.fmt:ul" },
  { id: "fmt:ol", labelKey: "cmd.fmt:ol" },
  { id: "fmt:task", labelKey: "cmd.fmt:task" },
  { id: "fmt:quote", labelKey: "cmd.fmt:quote" },
  { id: "fmt:hr", labelKey: "cmd.fmt:hr" },
  { id: "fmt:math", labelKey: "cmd.fmt:math" },
  { id: "fmt:mermaid-flow", labelKey: "cmd.fmt:mermaid-flow" },
  { id: "fmt:mermaid-seq", labelKey: "cmd.fmt:mermaid-seq" },
  { id: "fmt:mermaid-gantt", labelKey: "cmd.fmt:mermaid-gantt" },
  { id: "fmt:alert-note", labelKey: "cmd.fmt:alert-note" },
  { id: "fmt:alert-tip", labelKey: "cmd.fmt:alert-tip" },
  { id: "fmt:alert-important", labelKey: "cmd.fmt:alert-important" },
  { id: "fmt:alert-warning", labelKey: "cmd.fmt:alert-warning" },
  { id: "fmt:alert-caution", labelKey: "cmd.fmt:alert-caution" },
  { id: "table:insert", labelKey: "cmd.table:insert" },
  { id: "table:format", labelKey: "cmd.table:format" },
  { id: "table:align-matrix", labelKey: "cmd.table:align-matrix" },
  { id: "table:row-above", labelKey: "cmd.table:row-above" },
  { id: "table:row-below", labelKey: "cmd.table:row-below" },
  { id: "table:row-delete", labelKey: "cmd.table:row-delete" },
  { id: "table:row-align-left", labelKey: "cmd.table:row-align-left" },
  { id: "table:row-align-center", labelKey: "cmd.table:row-align-center" },
  { id: "table:row-align-right", labelKey: "cmd.table:row-align-right" },
  { id: "table:row-align-clear", labelKey: "cmd.table:row-align-clear" },
  { id: "table:col-left", labelKey: "cmd.table:col-left" },
  { id: "table:col-right", labelKey: "cmd.table:col-right" },
  { id: "table:col-delete", labelKey: "cmd.table:col-delete" },
  { id: "table:delete", labelKey: "cmd.table:delete" },
  { id: "table:sort-asc", labelKey: "cmd.table:sort-asc" },
  { id: "table:sort-desc", labelKey: "cmd.table:sort-desc" },
  { id: "table:align-left", labelKey: "cmd.table:align-left" },
  { id: "table:align-center", labelKey: "cmd.table:align-center" },
  { id: "table:align-right", labelKey: "cmd.table:align-right" },
  { id: "table:cell-align-left", labelKey: "cmd.table:cell-align-left" },
  { id: "table:cell-align-center", labelKey: "cmd.table:cell-align-center" },
  { id: "table:cell-align-right", labelKey: "cmd.table:cell-align-right" },
  { id: "table:cell-align-clear", labelKey: "cmd.table:cell-align-clear" },
  { id: "view:wysiwyg", labelKey: "cmd.view:wysiwyg" },
  { id: "view:editor", labelKey: "cmd.view:editor" },
  { id: "view:split", labelKey: "cmd.view:split" },
  { id: "view:preview", labelKey: "cmd.view:preview" },
  { id: "view:compare", labelKey: "cmd.view:compare" },
  { id: "view:sidebar", labelKey: "cmd.view:sidebar" },
  { id: "view:toc", labelKey: "cmd.view:toc" },
  { id: "view:focus", labelKey: "cmd.view:focus" },
  { id: "view:typewriter", labelKey: "cmd.view:typewriter" },
  { id: "view:fold-toggle", labelKey: "cmd.view:fold-toggle" },
  { id: "view:fold-all", labelKey: "cmd.view:fold-all" },
  { id: "view:unfold-all", labelKey: "cmd.view:unfold-all" },
  { id: "view:toggle-readonly", labelKey: "cmd.view:toggle-readonly" },
  { id: "view:zoom-in", labelKey: "cmd.view:zoom-in" },
  { id: "view:zoom-out", labelKey: "cmd.view:zoom-out" },
  { id: "view:zoom-reset", labelKey: "cmd.view:zoom-reset" },
  { id: "view:theme", labelKey: "cmd.view:theme" },
  { id: "view:cycle-scheme", labelKey: "cmd.view:cycle-scheme" },
];

const SLASH_COMMAND_IDS = [
  "fmt:h1",
  "fmt:h2",
  "fmt:h3",
  "fmt:ul",
  "fmt:ol",
  "fmt:task",
  "fmt:quote",
  "table:insert",
  "fmt:codeblock",
  "fmt:math",
  "fmt:mermaid-flow",
  "fmt:mermaid-seq",
  "fmt:alert-note",
  "fmt:alert-tip",
  "fmt:alert-warning",
  "fmt:hr",
  "fmt:toc-marker",
  "fmt:details",
  "fmt:frontmatter",
  "fmt:emoji",
];

const SLASH_COMMANDS: CommandItem[] = SLASH_COMMAND_IDS.map((id) =>
  COMMAND_LIST.find((c) => c.id === id)
).filter((c): c is CommandItem => Boolean(c));

export function getSlashCommands(query: string): CommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((item) => {
    const label = t(item.labelKey).toLowerCase();
    return label.includes(q) || item.id.toLowerCase().includes(q);
  });
}

export interface QuickOpenEntry {
  label: string;
  path: string;
  line?: number;
  detail?: string;
}

export interface CommandPaletteDeps {
  getShortcuts: () => Record<string, string>;
  onExecute: (cmdId: string) => void;
  onCloseFocus: () => void;
  getQuickOpenItems?: () => Promise<QuickOpenEntry[]>;
  searchWorkspaceText?: (query: string, caseSensitive: boolean) => Promise<QuickOpenEntry[]>;
  onReplaceWorkspaceText?: (
    query: string,
    replacement: string,
    caseSensitive: boolean
  ) => Promise<{ filesModified: number; replacements: number }>;
  onOpenFileTarget?: (path: string, line?: number) => void;
  onGotoLine?: (line: number) => void;
}

export interface TemplatePickerEntry {
  label: string;
  detail?: string;
  onSelect: () => void;
}

type PaletteMode = "commands" | "quick-open" | "workspace-search" | "goto-line" | "templates";

/**
 * Manages the searchable command palette, Quick Open (Ctrl+P), Workspace Search, and Go to Line overlay.
 */
export class CommandPaletteController {
  private elOverlay = document.getElementById("palette-overlay")!;
  private elInput = document.getElementById("palette-input") as HTMLInputElement;
  private elList = document.getElementById("palette-list")!;
  private elReplaceBar = document.getElementById("palette-replace-bar") as HTMLDivElement | null;
  private elReplaceInput = document.getElementById("palette-replace-input") as HTMLInputElement | null;
  private elCaseBtn = document.getElementById("palette-case-btn") as HTMLButtonElement | null;
  private elReplaceAllBtn = document.getElementById("palette-replace-all-btn") as HTMLButtonElement | null;
  private selectedIndex = 0;
  private mode: PaletteMode = "commands";
  private caseSensitive = false;
  private gotoMaxLines = 1;
  private quickItems: QuickOpenEntry[] = [];
  private templateItems: TemplatePickerEntry[] = [];
  private searchResults: QuickOpenEntry[] = [];
  private searchTimer: number | null = null;
  private searchToken = 0;
  private openToken = 0;

  constructor(private deps: CommandPaletteDeps) {
    this.bindEvents();
  }

  public open(): void {
    this.openToken++;
    this.mode = "commands";
    this.elInput.value = "";
    this.elInput.placeholder = t("palette.placeholder");
    this.elReplaceBar?.classList.add("hidden");
    this.selectedIndex = 0;
    this.render("");
    this.elOverlay.classList.remove("hidden");
    this.elInput.focus();
  }

  public async openQuickOpen(): Promise<void> {
    const token = ++this.openToken;
    this.mode = "quick-open";
    this.elInput.value = "";
    this.elInput.placeholder = t("palette.quickOpenPlaceholder");
    this.elReplaceBar?.classList.add("hidden");
    this.selectedIndex = 0;
    const items = (await this.deps.getQuickOpenItems?.()) ?? [];
    if (token !== this.openToken) return;
    this.quickItems = items;
    this.render("");
    this.elOverlay.classList.remove("hidden");
    this.elInput.focus();
  }

  public openWorkspaceSearch(): void {
    this.openToken++;
    this.mode = "workspace-search";
    this.elInput.value = "";
    this.elInput.placeholder = t("palette.searchPlaceholder");
    this.elReplaceBar?.classList.remove("hidden");
    this.selectedIndex = 0;
    this.searchResults = [];
    this.render("");
    this.elOverlay.classList.remove("hidden");
    this.elInput.focus();
  }

  public openTemplatePicker(items: TemplatePickerEntry[]): void {
    this.openToken++;
    this.mode = "templates";
    this.templateItems = items;
    this.elInput.value = "";
    this.elInput.placeholder = t("palette.templatePlaceholder");
    this.elReplaceBar?.classList.add("hidden");
    this.selectedIndex = 0;
    this.render("");
    this.elOverlay.classList.remove("hidden");
    this.elInput.focus();
  }

  public openGotoLine(maxLines: number, currentLine: number): void {
    this.openToken++;
    this.mode = "goto-line";
    this.gotoMaxLines = Math.max(1, maxLines);
    this.elInput.value = String(Math.max(1, Math.min(currentLine, this.gotoMaxLines)));
    this.elInput.placeholder = t("palette.gotoPlaceholder", { max: this.gotoMaxLines });
    this.elReplaceBar?.classList.add("hidden");
    this.selectedIndex = 0;
    this.render(this.elInput.value);
    this.elOverlay.classList.remove("hidden");
    this.elInput.focus();
    this.elInput.select();
  }

  private scheduleWorkspaceSearch(query: string, delayMs = 160): void {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (!query.trim()) {
      this.searchResults = [];
      this.render(query);
      return;
    }
    const token = ++this.searchToken;
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      void this.deps.searchWorkspaceText?.(query, this.caseSensitive).then((res) => {
        if (token !== this.searchToken || this.mode !== "workspace-search") return;
        this.searchResults = res;
        this.selectedIndex = 0;
        this.render(this.elInput.value);
      });
    }, delayMs);
  }

  private render(query: string): void {
    if (this.mode === "commands") {
      this.renderCommands(query);
    } else if (this.mode === "quick-open") {
      this.renderEntries(this.filterQuickEntries(query), t("palette.noMatches"));
    } else if (this.mode === "templates") {
      this.renderTemplateEntries(query);
    } else if (this.mode === "goto-line") {
      this.renderGotoLine(query);
    } else {
      const emptyMsg = query.trim() ? t("palette.noMatches") : t("palette.searchTypeHint");
      this.renderEntries(this.searchResults, emptyMsg);
    }
  }

  private renderGotoLine(query: string): void {
    this.elList.innerHTML = "";
    const trimmed = query.trim();
    const num = /^\d+$/.test(trimmed) ? parseInt(trimmed, 10) : NaN;
    const li = document.createElement("li");
    if (Number.isInteger(num) && num >= 1 && num <= this.gotoMaxLines) {
      li.classList.add("selected");
      const label = document.createElement("span");
      label.textContent = t("palette.gotoHint", { line: num, max: this.gotoMaxLines });
      li.appendChild(label);
      li.addEventListener("click", () => {
        this.elOverlay.classList.add("hidden");
        this.deps.onGotoLine?.(num);
      });
    } else {
      li.className = "palette-empty";
      li.textContent = t("palette.gotoInvalid", { max: this.gotoMaxLines });
    }
    this.elList.appendChild(li);
  }

  private filterQuickEntries(query: string): QuickOpenEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.quickItems.slice(0, 100);
    return this.quickItems
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.detail?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 100);
  }

  private renderTemplateEntries(query: string): void {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? this.templateItems.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            (item.detail?.toLowerCase().includes(q) ?? false)
        )
      : this.templateItems;
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, filtered.length - 1));
    this.elList.innerHTML = "";
    if (filtered.length === 0) {
      const li = document.createElement("li");
      li.className = "palette-empty";
      li.textContent = t("palette.noMatches");
      this.elList.appendChild(li);
      return;
    }
    filtered.forEach((item, idx) => {
      const li = document.createElement("li");
      if (idx === this.selectedIndex) li.classList.add("selected");
      const labelSpan = document.createElement("span");
      labelSpan.textContent = item.label;
      li.appendChild(labelSpan);
      if (item.detail) {
        const detailSpan = document.createElement("span");
        detailSpan.className = "palette-shortcut";
        detailSpan.textContent = item.detail;
        li.appendChild(detailSpan);
      }
      li.addEventListener("click", () => {
        this.elOverlay.classList.add("hidden");
        item.onSelect();
      });
      this.elList.appendChild(li);
    });
    this.elList.querySelector("li.selected")?.scrollIntoView({ block: "nearest" });
  }

  private renderEntries(entries: QuickOpenEntry[], emptyText: string): void {
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, entries.length - 1));
    this.elList.innerHTML = "";
    if (entries.length === 0) {
      const li = document.createElement("li");
      li.className = "palette-empty";
      li.textContent = emptyText;
      this.elList.appendChild(li);
      return;
    }

    entries.forEach((item, idx) => {
      const li = document.createElement("li");
      if (idx === this.selectedIndex) li.classList.add("selected");

      const labelSpan = document.createElement("span");
      labelSpan.textContent = item.label;
      li.appendChild(labelSpan);

      if (item.detail) {
        const detailSpan = document.createElement("span");
        detailSpan.className = "palette-shortcut";
        detailSpan.textContent = item.detail;
        li.appendChild(detailSpan);
      }

      li.addEventListener("click", () => {
        this.elOverlay.classList.add("hidden");
        this.deps.onOpenFileTarget?.(item.path, item.line);
      });
      this.elList.appendChild(li);
    });
    this.elList.querySelector("li.selected")?.scrollIntoView({ block: "nearest" });
  }

  private renderCommands(query: string): void {
    const q = query.trim().toLowerCase();
    const filtered = COMMAND_LIST.filter((c) => {
      const label = t(c.labelKey);
      return label.toLowerCase().includes(q) || c.id.toLowerCase().includes(q);
    });
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, filtered.length - 1));
    this.elList.innerHTML = "";
    const shortcuts = this.deps.getShortcuts();

    filtered.forEach((item, idx) => {
      const li = document.createElement("li");
      if (idx === this.selectedIndex) li.classList.add("selected");

      const labelSpan = document.createElement("span");
      labelSpan.textContent = t(item.labelKey);
      li.appendChild(labelSpan);

      const sc = shortcuts[item.id];
      if (sc) {
        const scSpan = document.createElement("span");
        scSpan.className = "palette-shortcut";
        scSpan.textContent = sc;
        li.appendChild(scSpan);
      }

      li.addEventListener("click", () => {
        this.elOverlay.classList.add("hidden");
        this.deps.onExecute(item.id);
      });
      this.elList.appendChild(li);
    });
    this.elList.querySelector("li.selected")?.scrollIntoView({ block: "nearest" });
  }

  private bindEvents(): void {
    this.elInput.addEventListener("input", () => {
      this.selectedIndex = 0;
      if (this.mode === "workspace-search") {
        this.scheduleWorkspaceSearch(this.elInput.value);
        return;
      }
      this.render(this.elInput.value);
    });

    this.elCaseBtn?.addEventListener("click", () => {
      this.caseSensitive = !this.caseSensitive;
      this.elCaseBtn?.classList.toggle("active", this.caseSensitive);
      if (this.mode === "workspace-search" && this.elInput.value.trim()) {
        this.scheduleWorkspaceSearch(this.elInput.value, 0);
      }
    });

    const runReplaceAll = () => {
      if (this.mode !== "workspace-search" || !this.deps.onReplaceWorkspaceText) return;
      const query = this.elInput.value;
      if (!query.trim()) return;
      const replacement = this.elReplaceInput?.value ?? "";
      void this.deps.onReplaceWorkspaceText(query, replacement, this.caseSensitive).then(() => {
        if (this.mode === "workspace-search") {
          this.scheduleWorkspaceSearch(this.elInput.value, 0);
        }
      });
    };

    this.elReplaceAllBtn?.addEventListener("click", runReplaceAll);
    this.elReplaceInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runReplaceAll();
      } else if (e.key === "Escape") {
        this.elOverlay.classList.add("hidden");
        this.deps.onCloseFocus();
      }
    });

    this.elInput.addEventListener("keydown", (e) => {
      const items = this.elList.querySelectorAll("li:not(.palette-empty)");
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (items.length > 0) {
          this.selectedIndex = Math.min(items.length - 1, this.selectedIndex + 1);
          this.render(this.elInput.value);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (items.length > 0) {
          this.selectedIndex = Math.max(0, this.selectedIndex - 1);
          this.render(this.elInput.value);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const selected = items[this.selectedIndex] as HTMLElement | undefined;
        selected?.click();
      } else if (e.key === "Escape") {
        this.elOverlay.classList.add("hidden");
        this.deps.onCloseFocus();
      }
    });

    this.elOverlay.addEventListener("click", (e) => {
      if (e.target === this.elOverlay) {
        this.elOverlay.classList.add("hidden");
      }
    });
  }
}
