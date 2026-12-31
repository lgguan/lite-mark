import { LanguagePreference, t } from "../i18n";
import {
  ColorScheme,
  DocWidthMode,
  SHORTCUT_ACTIONS,
  ThemePreference,
  UserSettings,
  buildDefaultShortcuts,
  saveUserSettings,
  shortcutFromKeyboardEvent,
} from "../state/settingsStore";
import { ViewMode } from "../state/tabStore";

export interface SettingsModalDeps {
  getSettings: () => UserSettings;
  onSettingsUpdated: () => void;
  onOpenCustomCss?: () => Promise<void> | void;
  onCheckUpdate?: () => Promise<void> | void;
}

/**
 * Manages the Settings dialog (general preferences and shortcut keybinding recorder).
 */
export class SettingsModalController {
  private elOverlay = document.getElementById("settings-overlay")!;
  private elShortcutsList = document.getElementById("shortcuts-list")!;
  private elShortcutsFilter = document.getElementById("shortcuts-filter") as HTMLInputElement;
  private recordingShortcutId: string | null = null;
  private shortcutFilterQuery = "";

  constructor(private deps: SettingsModalDeps) {
    this.bindEvents();
  }

  public handleShortcutKeydown(e: KeyboardEvent): boolean {
    if (!this.recordingShortcutId) return false;
    e.preventDefault();
    e.stopPropagation();

    if (e.key === "Escape") {
      this.recordingShortcutId = null;
      this.renderShortcuts();
      return true;
    }

    const combo = shortcutFromKeyboardEvent(e);
    if (combo) {
      const settings = this.deps.getSettings();
      for (const [k, v] of Object.entries(settings.shortcuts)) {
        if (k !== this.recordingShortcutId && v.toUpperCase() === combo.toUpperCase()) {
          settings.shortcuts[k] = "";
        }
      }
      settings.shortcuts[this.recordingShortcutId] = combo;
      this.recordingShortcutId = null;
      saveUserSettings(settings);
      this.deps.onSettingsUpdated();
      this.renderShortcuts();
    }
    return true;
  }

  public refreshLabels(): void {
    if (!this.elOverlay.classList.contains("hidden")) {
      this.renderShortcuts();
    }
  }

  public open(): void {
    const settings = this.deps.getSettings();
    this.recordingShortcutId = null;
    this.shortcutFilterQuery = "";
    if (this.elShortcutsFilter) this.elShortcutsFilter.value = "";
    (document.getElementById("set-language") as HTMLSelectElement).value = settings.language;
    (document.getElementById("set-theme") as HTMLSelectElement).value = settings.themePreference;
    (document.getElementById("set-color-scheme") as HTMLSelectElement).value = settings.colorScheme;
    (document.getElementById("set-doc-width") as HTMLSelectElement).value = settings.docWidth;
    (document.getElementById("set-new-view") as HTMLSelectElement).value =
      settings.defaultNewViewMode;
    (document.getElementById("set-open-view") as HTMLSelectElement).value =
      settings.defaultOpenViewMode;
    (document.getElementById("set-default-encoding") as HTMLSelectElement).value =
      settings.defaultEncoding;
    (document.getElementById("set-default-eol") as HTMLSelectElement).value =
      settings.defaultLineEnding;
    (document.getElementById("set-editor-font") as HTMLInputElement).value = String(
      settings.editorFontSize
    );
    (document.getElementById("set-preview-font") as HTMLInputElement).value = String(
      settings.previewFontSize
    );
    (document.getElementById("set-assets-dir") as HTMLInputElement).value =
      settings.imageAssetsDir;
    (document.getElementById("set-line-wrap") as HTMLInputElement).checked = settings.lineWrapping;
    (document.getElementById("set-sync-scroll") as HTMLInputElement).checked = settings.syncScroll;
    (document.getElementById("set-restore-session") as HTMLInputElement).checked =
      settings.restoreLastSession;
    (document.getElementById("set-hot-exit") as HTMLInputElement).checked = settings.hotExit;
    (document.getElementById("set-auto-save") as HTMLInputElement).checked = settings.autoSave;
    const chkTypewriter = document.getElementById("set-typewriter-mode") as HTMLInputElement | null;
    if (chkTypewriter) chkTypewriter.checked = Boolean(settings.typewriterMode);
    (document.getElementById("set-floating-bar") as HTMLInputElement).checked =
      settings.showFloatingToolbar;
    const chkUpdates = document.getElementById("set-check-updates") as HTMLInputElement | null;
    if (chkUpdates) chkUpdates.checked = settings.checkUpdatesOnStartup;

    this.renderShortcuts();
    this.elOverlay.classList.remove("hidden");
  }

  private renderShortcuts(): void {
    const settings = this.deps.getSettings();
    const q = this.shortcutFilterQuery.trim().toLowerCase();
    this.elShortcutsList.innerHTML = "";
    let matched = 0;

    for (const meta of SHORTCUT_ACTIONS) {
      const labelText = t(meta.labelKey);
      const currentKey = settings.shortcuts[meta.id] ?? meta.defaultKey;
      if (
        q &&
        !labelText.toLowerCase().includes(q) &&
        !currentKey.toLowerCase().includes(q) &&
        !meta.id.toLowerCase().includes(q)
      ) {
        continue;
      }

      const row = document.createElement("div");
      row.className = "shortcut-row";

      const label = document.createElement("span");
      label.textContent = labelText;
      row.appendChild(label);

      const btn = document.createElement("button");
      const isRec = this.recordingShortcutId === meta.id;
      btn.className = `shortcut-key-btn${isRec ? " recording" : ""}`;
      btn.textContent = isRec ? t("settings.pressKey") : currentKey || "—";
      btn.addEventListener("click", () => {
        this.recordingShortcutId = isRec ? null : meta.id;
        this.renderShortcuts();
      });
      row.appendChild(btn);

      this.elShortcutsList.appendChild(row);
      matched += 1;
    }

    if (matched === 0) {
      const empty = document.createElement("div");
      empty.className = "shortcut-empty";
      empty.textContent = t("palette.noMatches");
      this.elShortcutsList.appendChild(empty);
    }
  }

  private bindEvents(): void {
    const stabGeneral = document.getElementById("stab-general")!;
    const stabShortcuts = document.getElementById("stab-shortcuts")!;
    const panelGeneral = document.getElementById("settings-panel-general")!;
    const panelShortcuts = document.getElementById("settings-panel-shortcuts")!;

    stabGeneral.addEventListener("click", () => {
      if (this.recordingShortcutId) {
        this.recordingShortcutId = null;
        this.renderShortcuts();
      }
      stabGeneral.classList.add("active");
      stabShortcuts.classList.remove("active");
      panelGeneral.classList.remove("hidden");
      panelShortcuts.classList.add("hidden");
    });
    stabShortcuts.addEventListener("click", () => {
      stabShortcuts.classList.add("active");
      stabGeneral.classList.remove("active");
      panelShortcuts.classList.remove("hidden");
      panelGeneral.classList.add("hidden");
      this.elShortcutsFilter?.focus();
    });

    this.elShortcutsFilter?.addEventListener("focus", () => {
      if (this.recordingShortcutId) {
        this.recordingShortcutId = null;
        this.renderShortcuts();
      }
    });
    this.elShortcutsFilter?.addEventListener("input", () => {
      this.shortcutFilterQuery = this.elShortcutsFilter.value;
      this.renderShortcuts();
    });

    const syncGeneralFromInputs = () => {
      const settings = this.deps.getSettings();
      settings.language = (
        document.getElementById("set-language") as HTMLSelectElement
      ).value as LanguagePreference;
      settings.themePreference = (
        document.getElementById("set-theme") as HTMLSelectElement
      ).value as ThemePreference;
      settings.colorScheme = (
        document.getElementById("set-color-scheme") as HTMLSelectElement
      ).value as ColorScheme;
      settings.docWidth = (
        document.getElementById("set-doc-width") as HTMLSelectElement
      ).value as DocWidthMode;
      settings.defaultNewViewMode = (
        document.getElementById("set-new-view") as HTMLSelectElement
      ).value as ViewMode;
      settings.defaultOpenViewMode = (
        document.getElementById("set-open-view") as HTMLSelectElement
      ).value as ViewMode;
      settings.defaultEncoding = (
        document.getElementById("set-default-encoding") as HTMLSelectElement
      ).value as UserSettings["defaultEncoding"];
      settings.defaultLineEnding = (
        document.getElementById("set-default-eol") as HTMLSelectElement
      ).value as UserSettings["defaultLineEnding"];
      settings.editorFontSize = Math.max(
        11,
        Math.min(
          28,
          Number((document.getElementById("set-editor-font") as HTMLInputElement).value || 14)
        )
      );
      settings.previewFontSize = Math.max(
        11,
        Math.min(
          28,
          Number((document.getElementById("set-preview-font") as HTMLInputElement).value || 15)
        )
      );
      settings.imageAssetsDir =
        (document.getElementById("set-assets-dir") as HTMLInputElement).value.trim() || "assets";
      settings.lineWrapping = (document.getElementById("set-line-wrap") as HTMLInputElement).checked;
      settings.syncScroll = (document.getElementById("set-sync-scroll") as HTMLInputElement).checked;
      settings.restoreLastSession = (
        document.getElementById("set-restore-session") as HTMLInputElement
      ).checked;
      settings.hotExit = (document.getElementById("set-hot-exit") as HTMLInputElement).checked;
      settings.autoSave = (document.getElementById("set-auto-save") as HTMLInputElement).checked;
      const chkTypewriter = document.getElementById("set-typewriter-mode") as HTMLInputElement | null;
      if (chkTypewriter) settings.typewriterMode = chkTypewriter.checked;
      settings.showFloatingToolbar = (
        document.getElementById("set-floating-bar") as HTMLInputElement
      ).checked;
      const chkUpdates = document.getElementById("set-check-updates") as HTMLInputElement | null;
      if (chkUpdates) settings.checkUpdatesOnStartup = chkUpdates.checked;

      saveUserSettings(settings);
      this.deps.onSettingsUpdated();
    };

    panelGeneral.querySelectorAll("select, input").forEach((el) => {
      el.addEventListener("change", syncGeneralFromInputs);
    });

    document.getElementById("btn-edit-custom-css")?.addEventListener("click", () => {
      this.elOverlay.classList.add("hidden");
      void this.deps.onOpenCustomCss?.();
    });
    document.getElementById("btn-check-update")?.addEventListener("click", () => {
      void this.deps.onCheckUpdate?.();
    });

    document.getElementById("btn-reset-shortcuts")!.addEventListener("click", () => {
      const settings = this.deps.getSettings();
      settings.shortcuts = buildDefaultShortcuts();
      this.recordingShortcutId = null;
      saveUserSettings(settings);
      this.deps.onSettingsUpdated();
      this.renderShortcuts();
    });

    const close = () => {
      this.recordingShortcutId = null;
      this.elOverlay.classList.add("hidden");
    };
    document.getElementById("btn-close-settings")!.addEventListener("click", close);
    document.getElementById("btn-settings-close-footer")!.addEventListener("click", close);
    this.elOverlay.addEventListener("click", (e) => {
      if (e.target === this.elOverlay) close();
    });
  }
}
