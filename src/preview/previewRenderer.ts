import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type mermaidType from "mermaid";
import githubMarkdownLightCss from "github-markdown-css/github-markdown-light.css?raw";
import githubMarkdownDarkCss from "github-markdown-css/github-markdown-dark.css?raw";
import hljsLightCss from "highlight.js/styles/github.css?raw";
import hljsDarkCss from "highlight.js/styles/github-dark.css?raw";
import previewCssRaw from "../styles/preview.css?raw";
import { t } from "../i18n";
import { COLOR_SCHEME_TOKENS, ColorScheme } from "../state/settingsStore";
import { renderMarkdownToSafeHtml } from "./markdownEngine";

const MERMAID_CACHE_MAX = 64;
const MAX_MERMAID_CONCURRENCY = 1;
const mermaidCache = new Map<string, string>();
let mermaidThemeInitialized: "default" | "dark" | null = null;
let mermaidCounter = 0;
let mermaidActiveJobs = 0;
const mermaidWaitQueue: Array<() => void> = [];
const lazyMermaidCallbacks = new WeakMap<Element, () => void>();
let sharedLazyMermaidObserver: IntersectionObserver | null = null;

function setMermaidCache(key: string, svg: string): void {
  if (mermaidCache.has(key)) {
    mermaidCache.delete(key);
  } else if (mermaidCache.size >= MERMAID_CACHE_MAX) {
    const oldest = mermaidCache.keys().next().value;
    if (oldest !== undefined) mermaidCache.delete(oldest);
  }
  mermaidCache.set(key, svg);
}

function getSharedMermaidObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedLazyMermaidObserver) {
    sharedLazyMermaidObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          const cb = lazyMermaidCallbacks.get(el);
          sharedLazyMermaidObserver?.unobserve(el);
          lazyMermaidCallbacks.delete(el);
          cb?.();
        }
      },
      { rootMargin: "240px 0px" }
    );
  }
  return sharedLazyMermaidObserver;
}

/**
 * Defer Mermaid SVG work until an element enters or nears the viewport (240px margin).
 * Falls back to immediate execution in environments without IntersectionObserver.
 */
export function observeLazyMermaidRender(target: Element, onVisible: () => void): () => void {
  const observer = getSharedMermaidObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }
  lazyMermaidCallbacks.set(target, onVisible);
  observer.observe(target);
  return () => {
    lazyMermaidCallbacks.delete(target);
    observer.unobserve(target);
  };
}

function withMermaidSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      mermaidActiveJobs++;
      task()
        .then(resolve, reject)
        .finally(() => {
          mermaidActiveJobs--;
          const next = mermaidWaitQueue.shift();
          next?.();
        });
    };
    if (mermaidActiveJobs < MAX_MERMAID_CONCURRENCY) {
      run();
    } else {
      mermaidWaitQueue.push(run);
    }
  });
}

function simpleHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

let mermaidModulePromise: Promise<typeof mermaidType> | null = null;

async function ensureMermaidTheme(theme: "light" | "dark"): Promise<typeof mermaidType> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid").then((m) => m.default);
  }
  const mermaid = await mermaidModulePromise;
  const target = theme === "dark" ? "dark" : "default";
  if (mermaidThemeInitialized !== target) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: target,
    });
    mermaidThemeInitialized = target;
  }
  return mermaid;
}

/** Validate and open external http/https/mailto URLs safely via Tauri opener. */
export async function openExternalUrlSafely(rawHref: string): Promise<boolean> {
  const href = rawHref.trim();
  if (!href) return false;
  try {
    const parsed = new URL(href);
    if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) {
      return false;
    }
    await openUrl(parsed.href);
    return true;
  } catch {
    return false;
  }
}

function isRemoteOrDataUrl(src: string): boolean {
  return (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:") ||
    src.startsWith("blob:") ||
    src.startsWith("asset:") ||
    src.startsWith("#")
  );
}

function resolveDocDir(docPath: string | null): string | null {
  if (!docPath) return null;
  const normalized = docPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx) : null;
}

function resolveRelativeFsPath(baseDir: string, rel: string): string {
  const cleanRel = rel.replace(/\\/g, "/");
  if (/^[a-zA-Z]:\//.test(cleanRel) || cleanRel.startsWith("//")) {
    return cleanRel;
  }
  const baseParts = baseDir.split("/");
  const relParts = cleanRel.split("/");
  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (baseParts.length > 1) baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join("/");
}

export function formatMarkdownImageSnippet(alt: string, dest: string): string {
  const cleaned = dest.trim();
  const wrapped =
    /[\s()]/.test(cleaned) && !(cleaned.startsWith("<") && cleaned.endsWith(">"))
      ? `<${cleaned}>`
      : cleaned;
  return `![${alt}](${wrapped})`;
}

export function resolveMarkdownImageSrc(raw: string, docPath: string | null): string {
  if (!raw) return raw;
  const unwrapped = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  if (!unwrapped || isRemoteOrDataUrl(unwrapped)) return unwrapped;
  let decoded = unwrapped;
  try {
    decoded = decodeURIComponent(unwrapped);
  } catch {
    decoded = unwrapped;
  }

  try {
    if (/^file:/i.test(decoded)) {
      const normalizedFileUrl = decoded.replace(/\\/g, "/");
      const fileUrlMatch = normalizedFileUrl.match(/^file:\/\/(?:localhost)?\/([a-zA-Z]:\/.*)$/i);
      if (fileUrlMatch) {
        return convertFileSrc(fileUrlMatch[1]);
      }
    }
    if (/^[a-zA-Z]:[\\/]/.test(decoded)) {
      return convertFileSrc(decoded.replace(/\\/g, "/"));
    }
    const docDir = resolveDocDir(docPath);
    if (docDir) {
      return convertFileSrc(resolveRelativeFsPath(docDir, decoded));
    }
  } catch {
    return unwrapped;
  }
  return unwrapped;
}

export function resolveLocalImageFsPath(raw: string, docPath: string | null): string | null {
  if (!raw) return null;
  const unwrapped = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  if (!unwrapped) return null;

  // Handle already-converted Tauri asset URLs (e.g. https://asset.localhost/C%3A%2F... or asset://localhost/...)
  const assetMatch = unwrapped.match(/^(?:https?:\/\/asset\.localhost\/|asset:\/\/localhost\/)(.+)$/i);
  if (assetMatch) {
    try {
      const decodedAsset = decodeURIComponent(assetMatch[1].split(/[?#]/)[0]);
      if (/^[a-zA-Z]:[\\/]/.test(decodedAsset)) {
        return decodedAsset.replace(/\//g, "\\");
      }
    } catch {
      return null;
    }
    return null;
  }

  if (isRemoteOrDataUrl(unwrapped)) return null;
  let decoded = unwrapped;
  try {
    decoded = decodeURIComponent(unwrapped.split(/[?#]/)[0]);
  } catch {
    decoded = unwrapped.split(/[?#]/)[0];
  }

  if (/^file:/i.test(decoded)) {
    const normalizedFileUrl = decoded.replace(/\\/g, "/");
    const fileUrlMatch = normalizedFileUrl.match(/^file:\/\/(?:localhost)?\/([a-zA-Z]:\/.*)$/i);
    return fileUrlMatch ? fileUrlMatch[1].replace(/\//g, "\\") : null;
  }
  if (/^[a-zA-Z]:[\\/]/.test(decoded)) {
    return decoded.replace(/\//g, "\\");
  }
  const docDir = resolveDocDir(docPath);
  if (docDir) {
    return resolveRelativeFsPath(docDir, decoded).replace(/\//g, "\\");
  }
  return null;
}

export function rewriteDomImageSources(container: HTMLElement, docPath: string | null): void {
  const imgs = container.querySelectorAll("img");
  imgs.forEach((img) => {
    const raw = img.getAttribute("src");
    if (!raw) return;
    if (!img.dataset.rawSrc) {
      img.dataset.rawSrc = raw;
    }
    const resolved = resolveMarkdownImageSrc(raw, docPath);
    if (resolved !== raw) {
      img.setAttribute("src", resolved);
    }
  });
}

export interface TocHeadingItem {
  id: string;
  text: string;
  level: number;
  line?: number;
}

export interface PreviewCallbacks {
  onToggleTaskLine: (lineZeroBased: number, checked: boolean) => void;
  onOpenImageLightbox: (src: string) => void;
  onOpenMermaidLightbox?: (svgMarkup: string) => void;
  onOpenLink?: (href: string) => void;
  onProgrammaticScroll?: () => void;
  onHeadingsUpdated?: (headings: TocHeadingItem[]) => void;
}

export class PreviewRenderer {
  private container: HTMLElement;
  private callbacks: PreviewCallbacks;
  private renderToken = 0;
  private lazyMermaidCleanups: Array<() => void> = [];

  constructor(container: HTMLElement, callbacks: PreviewCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.bindDelegatedEvents();
  }

  public scrollToAnchor(rawId: string): boolean {
    let id = rawId;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      id = rawId;
    }
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(id)
        : id.replace(/["\\]/g, "\\$&");
    const targetEl = this.container.querySelector<HTMLElement>(`[id="${escaped}"]`);
    if (!targetEl) return false;

    const scrollParent = this.container.parentElement;
    if (scrollParent) {
      const parentRect = scrollParent.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetTop = targetRect.top - parentRect.top + scrollParent.scrollTop - 24;
      this.callbacks.onProgrammaticScroll?.();
      scrollParent.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    } else {
      targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    targetEl.classList.remove("lm-anchor-flash");
    void targetEl.offsetWidth;
    targetEl.classList.add("lm-anchor-flash");
    window.setTimeout(() => targetEl.classList.remove("lm-anchor-flash"), 900);
    return true;
  }

  private bindDelegatedEvents(): void {
    this.container.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Copy code button
      const copyBtn = target.closest(".lm-copy-btn") as HTMLButtonElement | null;
      if (copyBtn) {
        const codeEl = copyBtn.closest(".lm-code-wrapper")?.querySelector("pre code");
        if (codeEl) {
          void navigator.clipboard.writeText(codeEl.textContent ?? "");
          const orig = copyBtn.textContent;
          copyBtn.textContent = t("preview.copied");
          setTimeout(() => {
            copyBtn.textContent = orig || t("preview.copy");
          }, 1200);
        }
        return;
      }

      // Image lightbox (prevent parent <a> from navigating the Tauri WebView)
      if (target.tagName === "IMG") {
        if (target.closest("a")) {
          e.preventDefault();
        }
        const src = (target as HTMLImageElement).src;
        if (src) {
          this.callbacks.onOpenImageLightbox(src);
        }
        return;
      }

      // Mermaid diagram lightbox
      const mermaidSvg = target.closest(".lm-mermaid-container svg") as SVGElement | null;
      if (mermaidSvg && this.callbacks.onOpenMermaidLightbox) {
        this.callbacks.onOpenMermaidLightbox(mermaidSvg.outerHTML);
        return;
      }

      // Anchor / footnote / external / internal note links
      const link = target.closest("a") as HTMLAnchorElement | null;
      if (link) {
        const wikiTarget = link.getAttribute("data-wiki-target");
        if (wikiTarget) {
          e.preventDefault();
          this.callbacks.onOpenLink?.(`[[${wikiTarget}]]`);
          return;
        }
        const href = link.getAttribute("href");
        if (!href) return;
        if (href.startsWith("#")) {
          e.preventDefault();
          this.scrollToAnchor(href.slice(1));
          return;
        }
        if (/^(?:https?|mailto):/i.test(href)) {
          e.preventDefault();
          void openExternalUrlSafely(href);
          return;
        }
        e.preventDefault();
        this.callbacks.onOpenLink?.(href);
      }
    });

    // Interactive GFM Task List checkboxes
    this.container.addEventListener("change", (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target || !target.classList.contains("task-list-item-checkbox")) return;
      const li = target.closest("li[data-line-start]") as HTMLElement | null;
      const lineStr = li?.getAttribute("data-line-start");
      if (lineStr !== null && lineStr !== undefined) {
        const line = parseInt(lineStr, 10);
        if (!Number.isNaN(line)) {
          this.callbacks.onToggleTaskLine(line, target.checked);
        }
      }
    });
  }

  public async render(
    source: string,
    docPath: string | null,
    theme: "light" | "dark",
    lazyMermaid = true
  ): Promise<void> {
    const token = ++this.renderToken;
    for (const unobserve of this.lazyMermaidCleanups) {
      unobserve();
    }
    this.lazyMermaidCleanups = [];

    const html = renderMarkdownToSafeHtml(source);
    this.container.innerHTML = html;
    rewriteDomImageSources(this.container, docPath);
    this.emitHeadings();

    const cleanups = await renderMermaidInElement(
      this.container,
      theme,
      () => token === this.renderToken,
      lazyMermaid
    );
    if (token === this.renderToken) {
      this.lazyMermaidCleanups = cleanups;
    } else {
      for (const unobserve of cleanups) unobserve();
    }
  }

  private emitHeadings(): void {
    if (!this.callbacks.onHeadingsUpdated) return;
    const els = this.container.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]");
    const items: TocHeadingItem[] = [];
    els.forEach((el) => {
      const level = parseInt(el.tagName.slice(1), 10);
      const text = (el.textContent ?? "").trim();
      if (el.id && text) {
        const rawLine = el.getAttribute("data-line-start");
        const zeroLine = rawLine !== null ? parseInt(rawLine, 10) : NaN;
        const item: TocHeadingItem = { id: el.id, text, level };
        if (!Number.isNaN(zeroLine)) {
          item.line = zeroLine + 1;
        }
        items.push(item);
      }
    });
    this.callbacks.onHeadingsUpdated(items);
  }

  public async renderForExport(
    source: string,
    docPath: string | null,
    theme: "light" | "dark",
    expandFrontMatter = true
  ): Promise<string> {
    const scratch = document.createElement("div");
    scratch.innerHTML = renderMarkdownToSafeHtml(source);
    if (expandFrontMatter) {
      scratch.querySelectorAll("details.lm-frontmatter").forEach((el) => {
        el.setAttribute("open", "");
      });
    }
    rewriteDomImageSources(scratch, docPath);
    await renderMermaidInElement(scratch, theme, () => true);
    return scratch.innerHTML;
  }

  public async renderRichTextHtml(source: string, docPath: string | null): Promise<string> {
    const bodyHtml = await this.renderForExport(source, docPath, "light", false);
    return `<div style="font-family:'Segoe UI','Microsoft YaHei UI',system-ui,sans-serif;font-size:15px;line-height:1.7;color:#1f2328;"><style>.lm-copy-btn{display:none!important;}table{border-collapse:collapse;width:100%;}th,td{border:1px solid #d0d7de;padding:6px 12px;}pre{background:#f6f8fa;padding:12px;border-radius:6px;}blockquote{border-left:4px solid #d0d7de;padding:0 12px;color:#59636e;}</style>${bodyHtml}</div>`;
  }
}

export async function renderMermaidCached(
  code: string,
  theme: "light" | "dark"
): Promise<string> {
  const key = `${theme}:${simpleHash(code)}`;
  const cached = mermaidCache.get(key);
  if (cached) {
    // Refresh insertion order for LRU eviction
    mermaidCache.delete(key);
    mermaidCache.set(key, cached);
    return cached;
  }

  return withMermaidSlot(async () => {
    const cachedAgain = mermaidCache.get(key);
    if (cachedAgain) return cachedAgain;

    const mermaid = await ensureMermaidTheme(theme);
    try {
      const id = `lm-mmd-${++mermaidCounter}`;
      const { svg } = await mermaid.render(id, code);
      setMermaidCache(key, svg);
      return svg;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `<div class="lm-mermaid-error">${t("preview.mermaidErr", { err: msg }).replace(/</g, "&lt;")}</div>`;
    }
  });
}

async function renderMermaidInElement(
  root: HTMLElement,
  theme: "light" | "dark",
  isCurrent: () => boolean,
  lazy = false
): Promise<Array<() => void>> {
  const cleanups: Array<() => void> = [];
  const nodes = Array.from(
    root.querySelectorAll<HTMLElement>(".lm-mermaid-container[data-mermaid]")
  );
  if (nodes.length === 0) return cleanups;

  const renderNode = async (node: HTMLElement, code: string) => {
    if (!isCurrent()) return;
    const html = await renderMermaidCached(code, theme);
    if (!isCurrent()) return;
    node.innerHTML = html;
  };

  for (const node of nodes) {
    if (!isCurrent()) return cleanups;
    const encoded = node.getAttribute("data-mermaid");
    if (!encoded) continue;
    let code = "";
    try {
      code = decodeURIComponent(encoded);
    } catch {
      continue;
    }

    if (lazy) {
      const unobserve = observeLazyMermaidRender(node, () => {
        void renderNode(node, code);
      });
      cleanups.push(unobserve);
    } else {
      await renderNode(node, code);
    }
  }
  return cleanups;
}

const fontDataUriCache = new Map<string, string>();
let cachedKatexCss: string | null = null;

async function urlToDataUri(url: string): Promise<string> {
  const cached = fontDataUriCache.get(url);
  if (cached) return cached;
  try {
    const resp = await fetch(url);
    const blob = await resp.blob();
    const dataUri = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result ?? url));
      reader.readAsDataURL(blob);
    });
    fontDataUriCache.set(url, dataUri);
    return dataUri;
  } catch {
    return url;
  }
}

async function collectKatexCssWithFonts(): Promise<string> {
  if (cachedKatexCss !== null) return cachedKatexCss;
  const parts: string[] = [];

  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const isKatexSheet = Array.from(rules).some(
      (r) =>
        (r instanceof CSSFontFaceRule && r.cssText.includes("KaTeX_")) ||
        r.cssText.includes(".katex")
    );
    if (!isKatexSheet) continue;

    for (const rule of Array.from(rules)) {
      let cssText = rule.cssText;
      if (rule instanceof CSSFontFaceRule) {
        const matches = Array.from(cssText.matchAll(/url\(["']?([^"')]+)["']?\)/g));
        for (const m of matches) {
          const rawUrl = m[1];
          if (!rawUrl.startsWith("data:")) {
            const absUrl = new URL(rawUrl, sheet.href ?? window.location.href).href;
            const inlined = await urlToDataUri(absUrl);
            cssText = cssText.replace(rawUrl, inlined);
          }
        }
      }
      parts.push(cssText);
    }
  }

  cachedKatexCss = parts.join("\n");
  return cachedKatexCss;
}

export function getThemeStylesCss(theme: "light" | "dark"): {
  markdownCss: string;
  hljsCss: string;
} {
  return {
    markdownCss: theme === "dark" ? githubMarkdownDarkCss : githubMarkdownLightCss,
    hljsCss: theme === "dark" ? hljsDarkCss : hljsLightCss,
  };
}

export function collectThemeVariantCss(
  theme: "light" | "dark",
  colorScheme: ColorScheme = "github"
): string {
  const { markdownCss: mdCss, hljsCss: hlCss } = getThemeStylesCss(theme);
  const tokens = (COLOR_SCHEME_TOKENS[colorScheme] ?? COLOR_SCHEME_TOKENS.github)[theme];
  const varsCss = `:root { --bg-surface: ${tokens.bgSurface}; --bg-elevated: ${tokens.bgElevated}; --bg-hover: ${tokens.bgHover}; --border: ${tokens.border}; --border-light: ${tokens.borderLight}; --text-primary: ${tokens.textPrimary}; --text-secondary: ${tokens.textSecondary}; --text-muted: ${tokens.textMuted}; --accent: ${tokens.accent}; }`;
  const schemeOverrideCss =
    colorScheme !== "github"
      ? `.markdown-body { background-color: var(--bg-surface) !important; color: var(--text-primary) !important; --bgColor-default: var(--bg-surface); --bgColor-muted: var(--bg-elevated); --fgColor-default: var(--text-primary); --fgColor-muted: var(--text-secondary); --fgColor-accent: var(--accent); --borderColor-default: var(--border-light); --borderColor-muted: var(--border-light); } .markdown-body a { color: var(--accent) !important; } .markdown-body table tr { background-color: var(--bg-surface) !important; border-color: var(--border) !important; } .markdown-body table th, .markdown-body table td { border-color: var(--border) !important; color: var(--text-primary) !important; } .markdown-body pre, .markdown-body code, .markdown-body table tr:nth-child(2n) { background-color: var(--bg-elevated) !important; }`
      : "";
  return [varsCss, mdCss, hlCss, schemeOverrideCss].filter(Boolean).join("\n");
}

export async function collectExportBaseCss(includeKatex = true): Promise<string> {
  if (!includeKatex) {
    return previewCssRaw;
  }
  const katexCss = await collectKatexCssWithFonts();
  return [katexCss, previewCssRaw].join("\n");
}

/**
 * Build clean isolated CSS for standalone HTML / PDF / PNG export without leaking app shell layout rules.
 */
export async function collectExportStylesCss(
  theme: "light" | "dark",
  colorScheme: ColorScheme = "github",
  includeKatex = true
): Promise<string> {
  const base = await collectExportBaseCss(includeKatex);
  const customCss =
    typeof document !== "undefined"
      ? document.getElementById("lm-custom-css")?.textContent?.trim() ?? ""
      : "";
  return [collectThemeVariantCss(theme, colorScheme), base, customCss]
    .filter(Boolean)
    .join("\n");
}
