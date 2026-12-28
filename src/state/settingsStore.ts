import type { I18nKey, LanguagePreference } from "../i18n";
import type { ThemeMode, ViewMode } from "./tabStore";

export type ThemePreference = "light" | "dark" | "system";

export interface UserSettings {
  language: LanguagePreference;
  themePreference: ThemePreference;
  defaultNewViewMode: ViewMode;
  defaultOpenViewMode: ViewMode;
  defaultEncoding: "UTF-8" | "UTF-8-BOM" | "GBK";
  defaultLineEnding: "CRLF" | "LF";
  editorFontSize: number;
  previewFontSize: number;
  lineWrapping: boolean;
  syncScroll: boolean;
  hotExit: boolean;
  restoreLastSession: boolean;
  showFloatingToolbar: boolean;
  showTocOutline: boolean;
  imageAssetsDir: string;
  splitPercent: number;
  shortcuts: Record<string, string>;
}

export interface ShortcutActionMeta {
  id: string;
  labelKey: I18nKey;
  scope: "global" | "editor";
  defaultKey: string;
}

export const SHORTCUT_ACTIONS: ShortcutActionMeta[] = [
  { id: "file:new", labelKey: "cmd.file:new", scope: "global", defaultKey: "Ctrl+N" },
  { id: "file:open", labelKey: "cmd.file:open", scope: "global", defaultKey: "Ctrl+O" },
  { id: "file:save", labelKey: "cmd.file:save", scope: "global", defaultKey: "Ctrl+S" },
  { id: "file:save-as", labelKey: "cmd.file:save-as", scope: "global", defaultKey: "Ctrl+Shift+S" },
  { id: "file:close", labelKey: "cmd.file:close", scope: "global", defaultKey: "Ctrl+W" },
  { id: "file:reopen", labelKey: "cmd.file:reopen", scope: "global", defaultKey: "Ctrl+Shift+T" },
  { id: "edit:find-in-workspace", labelKey: "cmd.edit:find-in-workspace", scope: "global", defaultKey: "Ctrl+Shift+F" },
  { id: "edit:paste-plain", labelKey: "cmd.edit:paste-plain", scope: "global", defaultKey: "Ctrl+Shift+V" },
  { id: "app:quick-open", labelKey: "cmd.app:quick-open", scope: "global", defaultKey: "Ctrl+P" },
  { id: "app:palette", labelKey: "cmd.app:palette", scope: "global", defaultKey: "Ctrl+Shift+P" },
  { id: "app:settings", labelKey: "cmd.app:settings", scope: "global", defaultKey: "Ctrl+," },
  { id: "view:compare", labelKey: "cmd.view:compare", scope: "global", defaultKey: "Ctrl+\\" },
  { id: "view:sidebar", labelKey: "cmd.view:sidebar", scope: "global", defaultKey: "Ctrl+Shift+B" },
  { id: "view:toc", labelKey: "cmd.view:toc", scope: "global", defaultKey: "Ctrl+Shift+O" },
  { id: "view:focus", labelKey: "cmd.view:focus", scope: "global", defaultKey: "F11" },
  { id: "fmt:bold", labelKey: "cmd.fmt:bold", scope: "editor", defaultKey: "Ctrl+B" },
  { id: "fmt:italic", labelKey: "cmd.fmt:italic", scope: "editor", defaultKey: "Ctrl+I" },
  { id: "fmt:highlight", labelKey: "cmd.fmt:highlight", scope: "editor", defaultKey: "Ctrl+Shift+H" },
  { id: "fmt:strike", labelKey: "cmd.fmt:strike", scope: "editor", defaultKey: "Alt+Shift+S" },
  { id: "fmt:code", labelKey: "cmd.fmt:code", scope: "editor", defaultKey: "Ctrl+E" },
  { id: "fmt:codeblock", labelKey: "cmd.fmt:codeblock", scope: "editor", defaultKey: "Ctrl+Shift+C" },
  { id: "fmt:link", labelKey: "cmd.fmt:link", scope: "editor", defaultKey: "Ctrl+K" },
  { id: "fmt:task", labelKey: "cmd.fmt:task", scope: "editor", defaultKey: "Ctrl+Shift+L" },
  { id: "fmt:h1", labelKey: "cmd.fmt:h1", scope: "editor", defaultKey: "Ctrl+1" },
  { id: "fmt:h2", labelKey: "cmd.fmt:h2", scope: "editor", defaultKey: "Ctrl+2" },
  { id: "fmt:h3", labelKey: "cmd.fmt:h3", scope: "editor", defaultKey: "Ctrl+3" },
  { id: "fmt:h4", labelKey: "cmd.fmt:h4", scope: "editor", defaultKey: "Ctrl+4" },
  { id: "fmt:h5", labelKey: "cmd.fmt:h5", scope: "editor", defaultKey: "Ctrl+5" },
  { id: "fmt:h6", labelKey: "cmd.fmt:h6", scope: "editor", defaultKey: "Ctrl+6" },
];

export function buildDefaultShortcuts(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of SHORTCUT_ACTIONS) {
    map[item.id] = item.defaultKey;
  }
  return map;
}

const SETTINGS_KEY = "litemark:settings:v2";
const SESSION_KEY = "litemark:session:v1";

export interface SessionTabRecord {
  filePath: string;
  viewMode: ViewMode;
  scrollTop: number;
}

export interface SavedSession {
  tabs: SessionTabRecord[];
  activeFilePath: string | null;
  activeTabId?: string | null;
}

export function loadSavedSession(): SavedSession {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedSession>;
      const tabs = Array.isArray(parsed.tabs)
        ? parsed.tabs.filter(
            (t): t is SessionTabRecord =>
              typeof t?.filePath === "string" && t.filePath.length > 0
          )
        : [];
      return {
        tabs,
        activeFilePath:
          typeof parsed.activeFilePath === "string" ? parsed.activeFilePath : null,
        activeTabId:
          typeof parsed.activeTabId === "string" ? parsed.activeTabId : null,
      };
    }
  } catch {
    // Ignore
  }
  return { tabs: [], activeFilePath: null, activeTabId: null };
}

export function saveSessionSnapshot(session: SavedSession): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore
  }
}

export function defaultSettings(): UserSettings {
  return {
    language: "system",
    themePreference: "system",
    defaultNewViewMode: "wysiwyg",
    defaultOpenViewMode: "wysiwyg",
    defaultEncoding: "UTF-8",
    defaultLineEnding: "CRLF",
    editorFontSize: 14,
    previewFontSize: 15,
    lineWrapping: true,
    syncScroll: true,
    hotExit: true,
    restoreLastSession: true,
    showFloatingToolbar: true,
    showTocOutline: true,
    imageAssetsDir: "assets",
    splitPercent: 50,
    shortcuts: buildDefaultShortcuts(),
  };
}

function normalizeViewMode(mode: unknown, fallback: ViewMode): ViewMode {
  return mode === "wysiwyg" || mode === "split" || mode === "editor" || mode === "preview"
    ? mode
    : fallback;
}

export function loadUserSettings(): UserSettings {
  const base = defaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserSettings> & {
        defaultViewMode?: ViewMode;
      };
      return {
        ...base,
        ...parsed,
        language:
          parsed.language === "zh-CN" || parsed.language === "en-US" || parsed.language === "system"
            ? parsed.language
            : base.language,
        defaultNewViewMode: normalizeViewMode(
          parsed.defaultNewViewMode ?? parsed.defaultViewMode,
          base.defaultNewViewMode
        ),
        defaultOpenViewMode: normalizeViewMode(
          parsed.defaultOpenViewMode,
          base.defaultOpenViewMode
        ),
        editorFontSize: clampNumber(parsed.editorFontSize, 11, 26, base.editorFontSize),
        previewFontSize: clampNumber(parsed.previewFontSize, 11, 26, base.previewFontSize),
        splitPercent: clampNumber(parsed.splitPercent, 20, 80, base.splitPercent),
        imageAssetsDir: sanitizeAssetsDir(parsed.imageAssetsDir ?? base.imageAssetsDir),
        shortcuts: { ...base.shortcuts, ...(parsed.shortcuts ?? {}) },
      };
    }
  } catch {
    // Ignore storage read failure
  }
  return base;
}

export function saveUserSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage write failure
  }
}

export function resolveTheme(pref: ThemePreference): ThemeMode {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || Number.isNaN(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizeAssetsDir(dir: string): string {
  const cleaned = dir.trim().replace(/[<>:"|?*]/g, "");
  return cleaned || "assets";
}

export function shortcutFromKeyboardEvent(e: KeyboardEvent): string | null {
  const ignored = ["Control", "Shift", "Alt", "Meta"];
  if (ignored.includes(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");

  let key = e.key;
  if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();
  else if (key === "Escape") key = "Esc";

  if (parts.length === 0 && !/^F\d{1,2}$/.test(key)) {
    return null;
  }

  parts.push(key);
  return parts.join("+");
}

export function matchesKeyboardShortcut(e: KeyboardEvent, shortcut: string): boolean {
  if (!shortcut) return false;
  const tokens = shortcut.split("+").map((s) => s.trim());
  const needCtrl = tokens.includes("Ctrl");
  const needAlt = tokens.includes("Alt");
  const needShift = tokens.includes("Shift");
  const keyToken = tokens.find((t) => !["Ctrl", "Alt", "Shift"].includes(t));
  if (!keyToken) return false;

  if ((e.ctrlKey || e.metaKey) !== needCtrl) return false;
  if (e.altKey !== needAlt) return false;
  if (e.shiftKey !== needShift) return false;

  let pressed = e.key;
  if (pressed === " ") pressed = "Space";
  else if (pressed.length === 1) pressed = pressed.toUpperCase();
  else if (pressed === "Escape") pressed = "Esc";

  return pressed.toUpperCase() === keyToken.toUpperCase();
}

export function toCodeMirrorKey(shortcut: string): string {
  const tokens = shortcut.split("+").map((s) => s.trim());
  const out: string[] = [];
  for (const t of tokens) {
    if (t === "Ctrl") out.push("Mod");
    else if (t === "Alt") out.push("Alt");
    else if (t === "Shift") out.push("Shift");
    else if (t === "Space") out.push("Space");
    else if (t.length === 1) out.push(t.toLowerCase());
    else out.push(t);
  }
  return out.join("-");
}
