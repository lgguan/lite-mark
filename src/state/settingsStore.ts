import type { I18nKey, LanguagePreference } from "../i18n";
import type { ThemeMode, ViewMode } from "./tabStore";

export type ThemePreference = "light" | "dark" | "system";

export const COLOR_SCHEMES = [
  "github",
  "sepia",
  "solarized",
  "nord",
  "dracula",
  "forest",
] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

export type DocWidthMode = "compact" | "standard" | "wide";

export const DOC_WIDTH_MAP: Record<DocWidthMode, string> = {
  compact: "740px",
  standard: "920px",
  wide: "100%",
};

export interface SchemeTokens {
  bgSurface: string;
  bgElevated: string;
  bgHover: string;
  border: string;
  borderLight: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
}

export const COLOR_SCHEME_TOKENS: Record<ColorScheme, { light: SchemeTokens; dark: SchemeTokens }> = {
  github: {
    light: {
      bgSurface: "#ffffff",
      bgElevated: "#f6f8fa",
      bgHover: "#eaeef2",
      border: "#d0d7de",
      borderLight: "#d8dee4",
      textPrimary: "#1f2328",
      textSecondary: "#59636e",
      textMuted: "#6e7781",
      accent: "#0969da",
    },
    dark: {
      bgSurface: "#0d1117",
      bgElevated: "#161b22",
      bgHover: "#262c36",
      border: "#30363d",
      borderLight: "#21262d",
      textPrimary: "#e6edf3",
      textSecondary: "#9da7b3",
      textMuted: "#7d8590",
      accent: "#2f81f7",
    },
  },
  sepia: {
    light: {
      bgSurface: "#faf4e8",
      bgElevated: "#f2e8d5",
      bgHover: "#e7d8bc",
      border: "#d6c3a3",
      borderLight: "#e5d7be",
      textPrimary: "#3b2f24",
      textSecondary: "#6b5744",
      textMuted: "#8a735c",
      accent: "#b45309",
    },
    dark: {
      bgSurface: "#1d1916",
      bgElevated: "#27211d",
      bgHover: "#352d27",
      border: "#443930",
      borderLight: "#332a23",
      textPrimary: "#e8dfd3",
      textSecondary: "#b8aa99",
      textMuted: "#8f8171",
      accent: "#e08b36",
    },
  },
  solarized: {
    light: {
      bgSurface: "#fdf6e3",
      bgElevated: "#eee8d5",
      bgHover: "#e2dac3",
      border: "#d3cbb7",
      borderLight: "#e5dec9",
      textPrimary: "#435861",
      textSecondary: "#657b83",
      textMuted: "#839496",
      accent: "#268bd2",
    },
    dark: {
      bgSurface: "#002b36",
      bgElevated: "#073642",
      bgHover: "#0d4654",
      border: "#1f4e5a",
      borderLight: "#123f4b",
      textPrimary: "#d8e2e2",
      textSecondary: "#93a1a1",
      textMuted: "#6c8085",
      accent: "#2aa198",
    },
  },
  nord: {
    light: {
      bgSurface: "#f4f6f9",
      bgElevated: "#e5e9f0",
      bgHover: "#d8dee9",
      border: "#c5cedb",
      borderLight: "#d8dee9",
      textPrimary: "#2e3440",
      textSecondary: "#4c566a",
      textMuted: "#6c7890",
      accent: "#5e81ac",
    },
    dark: {
      bgSurface: "#2e3440",
      bgElevated: "#3b4252",
      bgHover: "#434c5e",
      border: "#4c566a",
      borderLight: "#3f4758",
      textPrimary: "#eceff4",
      textSecondary: "#d8dee9",
      textMuted: "#9aa5b8",
      accent: "#88c0d0",
    },
  },
  dracula: {
    light: {
      bgSurface: "#f8f7fc",
      bgElevated: "#efecf8",
      bgHover: "#e2ddf2",
      border: "#cfc7e6",
      borderLight: "#e2dcf2",
      textPrimary: "#282a36",
      textSecondary: "#575a72",
      textMuted: "#7a7d96",
      accent: "#7c3aed",
    },
    dark: {
      bgSurface: "#282a36",
      bgElevated: "#21222c",
      bgHover: "#383b4d",
      border: "#44475a",
      borderLight: "#343746",
      textPrimary: "#f8f8f2",
      textSecondary: "#c4c7d6",
      textMuted: "#8d92b0",
      accent: "#bd93f9",
    },
  },
  forest: {
    light: {
      bgSurface: "#f3f7f4",
      bgElevated: "#e6efe8",
      bgHover: "#d7e5db",
      border: "#bfd3c5",
      borderLight: "#d6e5da",
      textPrimary: "#1f2e25",
      textSecondary: "#455c4e",
      textMuted: "#667f70",
      accent: "#2f7d57",
    },
    dark: {
      bgSurface: "#161f1b",
      bgElevated: "#1e2a24",
      bgHover: "#2a3a32",
      border: "#34483e",
      borderLight: "#26362e",
      textPrimary: "#dceae1",
      textSecondary: "#a4bcad",
      textMuted: "#7c9686",
      accent: "#52b788",
    },
  },
};

export interface UserSettings {
  language: LanguagePreference;
  themePreference: ThemePreference;
  colorScheme: ColorScheme;
  docWidth: DocWidthMode;
  defaultNewViewMode: ViewMode;
  defaultOpenViewMode: ViewMode;
  defaultEncoding: "UTF-8" | "UTF-8-BOM" | "GBK";
  defaultLineEnding: "CRLF" | "LF";
  editorFontSize: number;
  previewFontSize: number;
  lineWrapping: boolean;
  syncScroll: boolean;
  hotExit: boolean;
  autoSave: boolean;
  typewriterMode: boolean;
  checkUpdatesOnStartup: boolean;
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
  { id: "file:save-all", labelKey: "cmd.file:save-all", scope: "global", defaultKey: "Ctrl+Alt+S" },
  { id: "file:close", labelKey: "cmd.file:close", scope: "global", defaultKey: "Ctrl+W" },
  { id: "file:reopen", labelKey: "cmd.file:reopen", scope: "global", defaultKey: "Ctrl+Shift+T" },
  { id: "edit:find", labelKey: "cmd.edit:find", scope: "global", defaultKey: "Ctrl+F" },
  { id: "edit:replace", labelKey: "cmd.edit:replace", scope: "global", defaultKey: "Ctrl+H" },
  { id: "edit:find-in-workspace", labelKey: "cmd.edit:find-in-workspace", scope: "global", defaultKey: "Ctrl+Shift+F" },
  { id: "edit:goto-line", labelKey: "cmd.edit:goto-line", scope: "global", defaultKey: "Ctrl+G" },
  { id: "edit:format-document", labelKey: "cmd.edit:format-document", scope: "global", defaultKey: "Alt+Shift+F" },
  { id: "edit:move-section-up", labelKey: "cmd.edit:move-section-up", scope: "global", defaultKey: "Alt+Shift+ArrowUp" },
  { id: "edit:move-section-down", labelKey: "cmd.edit:move-section-down", scope: "global", defaultKey: "Alt+Shift+ArrowDown" },
  { id: "edit:paste-plain", labelKey: "cmd.edit:paste-plain", scope: "global", defaultKey: "Ctrl+Shift+V" },
  { id: "nav:back", labelKey: "cmd.nav:back", scope: "global", defaultKey: "Alt+ArrowLeft" },
  { id: "nav:forward", labelKey: "cmd.nav:forward", scope: "global", defaultKey: "Alt+ArrowRight" },
  { id: "app:quick-open", labelKey: "cmd.app:quick-open", scope: "global", defaultKey: "Ctrl+P" },
  { id: "app:palette", labelKey: "cmd.app:palette", scope: "global", defaultKey: "Ctrl+Shift+P" },
  { id: "app:settings", labelKey: "cmd.app:settings", scope: "global", defaultKey: "Ctrl+," },
  { id: "view:compare", labelKey: "cmd.view:compare", scope: "global", defaultKey: "Ctrl+\\" },
  { id: "view:sidebar", labelKey: "cmd.view:sidebar", scope: "global", defaultKey: "Ctrl+Shift+B" },
  { id: "view:toc", labelKey: "cmd.view:toc", scope: "global", defaultKey: "Ctrl+Shift+O" },
  { id: "view:focus", labelKey: "cmd.view:focus", scope: "global", defaultKey: "F11" },
  { id: "view:typewriter", labelKey: "cmd.view:typewriter", scope: "global", defaultKey: "Ctrl+Alt+T" },
  { id: "view:toggle-readonly", labelKey: "cmd.view:toggle-readonly", scope: "global", defaultKey: "Ctrl+Alt+R" },
  { id: "view:zoom-in", labelKey: "cmd.view:zoom-in", scope: "global", defaultKey: "Ctrl+=" },
  { id: "view:zoom-out", labelKey: "cmd.view:zoom-out", scope: "global", defaultKey: "Ctrl+-" },
  { id: "view:zoom-reset", labelKey: "cmd.view:zoom-reset", scope: "global", defaultKey: "Ctrl+0" },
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
  pinned?: boolean;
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
    colorScheme: "github",
    docWidth: "standard",
    defaultNewViewMode: "wysiwyg",
    defaultOpenViewMode: "wysiwyg",
    defaultEncoding: "UTF-8",
    defaultLineEnding: "CRLF",
    editorFontSize: 14,
    previewFontSize: 15,
    lineWrapping: true,
    syncScroll: true,
    hotExit: true,
    autoSave: false,
    typewriterMode: false,
    checkUpdatesOnStartup: false,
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
        colorScheme: COLOR_SCHEMES.includes(parsed.colorScheme as ColorScheme)
          ? (parsed.colorScheme as ColorScheme)
          : base.colorScheme,
        docWidth:
          parsed.docWidth === "compact" ||
          parsed.docWidth === "standard" ||
          parsed.docWidth === "wide"
            ? parsed.docWidth
            : base.docWidth,
        defaultNewViewMode: normalizeViewMode(
          parsed.defaultNewViewMode ?? parsed.defaultViewMode,
          base.defaultNewViewMode
        ),
        defaultOpenViewMode: normalizeViewMode(
          parsed.defaultOpenViewMode,
          base.defaultOpenViewMode
        ),
        editorFontSize: clampNumber(parsed.editorFontSize, 11, 28, base.editorFontSize),
        previewFontSize: clampNumber(parsed.previewFontSize, 11, 28, base.previewFontSize),
        autoSave: typeof parsed.autoSave === "boolean" ? parsed.autoSave : base.autoSave,
        checkUpdatesOnStartup:
          typeof parsed.checkUpdatesOnStartup === "boolean"
            ? parsed.checkUpdatesOnStartup
            : base.checkUpdatesOnStartup,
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
  // Support trailing "+" key such as "Ctrl++" or "Ctrl+Shift++"
  let keyToken = "";
  let rawMods = shortcut;
  if (shortcut.endsWith("++")) {
    keyToken = "+";
    rawMods = shortcut.slice(0, -2);
  }
  const tokens = rawMods.split("+").map((s) => s.trim()).filter(Boolean);
  const needCtrl = tokens.includes("Ctrl");
  const needAlt = tokens.includes("Alt");
  const needShift = tokens.includes("Shift");
  if (!keyToken) {
    keyToken = tokens.find((t) => !["Ctrl", "Alt", "Shift"].includes(t)) ?? "";
  }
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
  const trailingPlus = shortcut.endsWith("++");
  const raw = trailingPlus ? shortcut.slice(0, -2) : shortcut;
  const tokens = raw.split("+").map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const t of tokens) {
    if (t === "Ctrl") out.push("Mod");
    else if (t === "Alt") out.push("Alt");
    else if (t === "Shift") out.push("Shift");
    else if (t === "Space") out.push("Space");
    else if (t.length === 1) out.push(t.toLowerCase());
    else out.push(t);
  }
  if (trailingPlus) out.push("+");
  return out.join("-");
}
