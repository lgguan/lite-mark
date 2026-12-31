import MarkdownIt from "markdown-it";
import anchor from "markdown-it-anchor";
import { full as emoji } from "markdown-it-emoji";
import footnote from "markdown-it-footnote";
import mark from "markdown-it-mark";
import sub from "markdown-it-sub";
import sup from "markdown-it-sup";
import taskLists from "markdown-it-task-lists";
import texmath from "markdown-it-texmath";
import katex from "katex";
import hljs from "highlight.js/lib/common";
import yaml from "js-yaml";
import DOMPurify from "dompurify";
import { t } from "../i18n";
import { parseWikiLinkInner } from "../editor/noteLinks";

type AlertKind = "note" | "tip" | "important" | "warning" | "caution";

const ALERT_META: Record<AlertKind, { label: string; svg: string }> = {
  note: {
    label: "Note",
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  },
  tip: {
    label: "Tip",
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path></svg>',
  },
  important: {
    label: "Important",
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  },
  warning: {
    label: "Warning",
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  },
  caution: {
    label: "Caution",
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  },
};

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function extractFrontMatter(source: string): {
  frontMatterHtml: string;
  body: string;
  lineOffset: number;
} {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { frontMatterHtml: "", body: source, lineOffset: 0 };
  }

  const lineOffset = match[0].split(/\r?\n/).length - 1;
  const body = source.slice(match[0].length);
  try {
    const parsed = yaml.load(match[1], { schema: yaml.JSON_SCHEMA });
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rows = Object.entries(parsed as Record<string, unknown>)
        .map(([k, v]) => {
          let valStr =
            typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "");
          if (valStr.length > 4096) {
            valStr = `${valStr.slice(0, 4096)}…`;
          }
          return `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(valStr)}</td></tr>`;
        })
        .join("");
      const html = `<details class="lm-frontmatter" data-line-start="0" data-line-end="${lineOffset}"><summary>Front Matter</summary><table><tbody>${rows}</tbody></table></details>`;
      return { frontMatterHtml: html, body, lineOffset };
    }
  } catch {
    // Invalid YAML: fall through to standard markdown rendering
  }
  return { frontMatterHtml: "", body: source, lineOffset: 0 };
}

function githubAlertsPlugin(md: MarkdownIt): void {
  md.core.ruler.after("block", "github_alerts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "blockquote_open") continue;

      // Find matching blockquote_close at same nesting depth
      let depth = 0;
      let closeIdx = -1;
      for (let j = i; j < tokens.length; j++) {
        if (tokens[j].type === "blockquote_open") depth++;
        if (tokens[j].type === "blockquote_close") {
          depth--;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx === -1) continue;

      // Check first inline inside blockquote
      const firstPara = tokens[i + 1];
      const firstInline = tokens[i + 2];
      if (
        !firstPara ||
        firstPara.type !== "paragraph_open" ||
        !firstInline ||
        firstInline.type !== "inline"
      ) {
        continue;
      }

      const alertMatch = firstInline.content.match(
        /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\r?\n|$)([\s\S]*)$/i
      );
      if (!alertMatch) continue;

      const kind = alertMatch[1].toLowerCase() as AlertKind;
      const remainder = alertMatch[2];
      const meta = ALERT_META[kind];

      tokens[i].type = "github_alert_open";
      tokens[i].tag = "div";
      tokens[i].attrSet("class", `markdown-alert markdown-alert-${kind}`);
      tokens[i].meta = { kind, meta };

      tokens[closeIdx].type = "github_alert_close";
      tokens[closeIdx].tag = "div";

      if (remainder.trim().length > 0) {
        firstInline.content = remainder;
      } else {
        // Remove empty paragraph holding only [!NOTE]
        tokens.splice(i + 1, 3);
      }
    }
  });

  md.renderer.rules.github_alert_open = (tokens, idx) => {
    const token = tokens[idx];
    const lineAttr = token.attrGet("data-line-start");
    const lineEndAttr = token.attrGet("data-line-end");
    const lineStr = lineAttr ? ` data-line-start="${lineAttr}" data-line-end="${lineEndAttr ?? lineAttr}"` : "";
    const meta = token.meta?.meta as { label: string; svg: string } | undefined;
    const titleHtml = meta
      ? `<p class="markdown-alert-title">${meta.svg}<span>${meta.label}</span></p>`
      : "";
    return `<div class="${escapeHtml(token.attrGet("class") ?? "markdown-alert")}"${lineStr}>${titleHtml}`;
  };

  md.renderer.rules.github_alert_close = () => "</div>\n";
}

function extractInlineHeadingText(
  inlineTok:
    | { type: string; content: string; children: { type: string; content: string }[] | null }
    | undefined
): string {
  if (!inlineTok || inlineTok.type !== "inline") return "";
  const joined = (inlineTok.children ?? [])
    .map((c) =>
      c.type === "text" ||
      c.type === "code_inline" ||
      c.type === "emoji" ||
      c.type === "math_inline"
        ? c.content
        : ""
    )
    .join("")
    .trim();
  return joined || inlineTok.content.trim();
}

function tocPlugin(md: MarkdownIt): void {
  md.core.ruler.push("litemark_toc", (state) => {
    const tokens = state.tokens;
    const headings: { id: string; text: string; level: number }[] = [];

    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type === "heading_open") {
        const level = parseInt(tokens[i].tag.slice(1), 10) || 1;
        const id = tokens[i].attrGet("id") ?? "";
        const text = extractInlineHeadingText(tokens[i + 1]);
        if (id && text) {
          headings.push({ id, text, level });
        }
      }
    }

    for (let i = 0; i < tokens.length - 2; i++) {
      if (
        tokens[i].type === "paragraph_open" &&
        tokens[i + 1].type === "inline" &&
        tokens[i + 2].type === "paragraph_close"
      ) {
        const raw = tokens[i + 1].content.trim();
        if (/^\[\[?toc\]\]?$/i.test(raw)) {
          const lineStart = tokens[i].attrGet("data-line-start") ?? "";
          const lineEnd = tokens[i].attrGet("data-line-end") ?? "";
          const lineAttr = lineStart
            ? ` data-line-start="${lineStart}" data-line-end="${lineEnd}"`
            : "";

          const htmlBlock = new state.Token("html_block", "", 0);
          const tocTitle = escapeHtml(t("toc.blockTitle"));
          if (headings.length === 0) {
            htmlBlock.content = `<nav class="lm-toc"${lineAttr}><div class="lm-toc-title">${tocTitle}</div><div class="lm-toc-empty">${escapeHtml(t("toc.blockEmpty"))}</div></nav>\n`;
          } else {
            const minLevel = Math.min(...headings.map((h) => h.level));
            const itemsHtml = headings
              .map((h) => {
                const indent = (h.level - minLevel) * 16;
                return `<li style="margin-left:${indent}px"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`;
              })
              .join("");
            htmlBlock.content = `<nav class="lm-toc"${lineAttr}><div class="lm-toc-title">${tocTitle}</div><ul>${itemsHtml}</ul></nav>\n`;
          }
          tokens.splice(i, 3, htmlBlock);
        }
      }
    }
  });
}

function wikiLinkPlugin(md: MarkdownIt): void {
  md.inline.ruler.before("link", "wiki_link", (state, silent) => {
    const start = state.pos;
    if (
      state.src.charCodeAt(start) !== 0x5b ||
      state.src.charCodeAt(start + 1) !== 0x5b
    ) {
      return false;
    }

    const closeIdx = state.src.indexOf("]]", start + 2);
    if (closeIdx === -1) return false;

    const inner = state.src.slice(start + 2, closeIdx);
    if (!inner || inner.includes("\n") || inner.includes("[")) return false;
    if (inner.trim().toLowerCase() === "toc") return false;

    if (!silent) {
      const pipeIdx = inner.indexOf("|");
      const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const parsed = parseWikiLinkInner(inner);
      const hrefValue = parsed.anchor
        ? parsed.target
          ? `${parsed.target}#${parsed.anchor}`
          : `#${parsed.anchor}`
        : parsed.target;

      const tokenOpen = state.push("wiki_link_open", "a", 1);
      tokenOpen.attrSet("class", "lm-wiki-link");
      tokenOpen.attrSet("href", hrefValue || "#");
      tokenOpen.attrSet("data-wiki-target", rawTarget);

      const textToken = state.push("text", "", 0);
      textToken.content = parsed.alias;

      state.push("wiki_link_close", "a", -1);
    }

    state.pos = closeIdx + 2;
    return true;
  });
}

function inlineTagPlugin(md: MarkdownIt): void {
  md.inline.ruler.after("wiki_link", "lm_inline_tag", (state, silent) => {
    const start = state.pos;
    if (state.src.charCodeAt(start) !== 0x23) return false; // '#'
    if (start > 0) {
      const prev = state.src[start - 1];
      if (!/[\s([（【,，、;；]/.test(prev)) return false;
    }

    const rest = state.src.slice(start + 1);
    const m = rest.match(/^([^\s#`()[\]{}<>,，。、;；:：!?！？"'\\]+)/);
    if (!m) return false;
    const raw = m[1].replace(/[/-]+$/, "");
    if (!raw) return false;
    if (!/[\p{L}]/u.test(raw)) return false;
    if (/^[0-9a-f]{3}$|^[0-9a-f]{4}$|^[0-9a-f]{6}$|^[0-9a-f]{8}$/i.test(raw)) return false;

    if (!silent) {
      const open = state.push("lm_inline_tag_open", "span", 1);
      open.attrSet("class", "lm-inline-tag");
      const text = state.push("text", "", 0);
      text.content = `#${raw}`;
      state.push("lm_inline_tag_close", "span", -1);
    }

    state.pos = start + 1 + raw.length;
    return true;
  });
}

function lineMappingPlugin(md: MarkdownIt): void {
  md.core.ruler.push("inject_line_numbers", (state) => {
    const offset = typeof state.env?.lineOffset === "number" ? state.env.lineOffset : 0;
    for (const token of state.tokens) {
      if (token.map && token.nesting >= 0) {
        token.attrSet("data-line-start", String(token.map[0] + offset));
        token.attrSet("data-line-end", String(token.map[1] + offset));
      }
    }
  });
}

function createMarkdownIt(): MarkdownIt {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false,
    breaks: false,
  });

  const defaultValidateLink = md.validateLink.bind(md);
  md.validateLink = (url: string): boolean => {
    const trimmed = url.trim();
    // Allow local file:/// links only; reject UNC/remote host file://host/... links.
    if (/^file:\/\/\/[a-z]:[\\/]/i.test(trimmed)) return true;
    return defaultValidateLink(url);
  };

  md.use(taskLists, { enabled: true, label: true });
  md.use(footnote);
  md.use(mark);
  md.use(sub);
  md.use(sup);
  md.use(emoji);
  md.use(anchor, {
    slugify: (s: string) =>
      s
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s+/g, "-"),
  });
  md.use(texmath, {
    engine: katex,
    delimiters: ["dollars", "brackets"],
    katexOptions: { throwOnError: false, strict: false },
  });
  md.use(githubAlertsPlugin);
  md.use(wikiLinkPlugin);
  md.use(inlineTagPlugin);
  md.use(lineMappingPlugin);
  md.use(tocPlugin);

  // Wrap fenced code blocks (mermaid / math / highlighted code)
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const info = token.info.trim();
    const lang = info.split(/\s+/)[0].toLowerCase();
    const lineStart = token.attrGet("data-line-start") ?? "";
    const lineEnd = token.attrGet("data-line-end") ?? "";
    const lineAttrs = lineStart ? ` data-line-start="${lineStart}" data-line-end="${lineEnd}"` : "";

    if (lang === "mermaid") {
      const encoded = encodeURIComponent(token.content);
      return `<div class="lm-mermaid-container" data-mermaid="${encoded}"${lineAttrs}><pre class="mermaid-source"><code>${escapeHtml(token.content)}</code></pre></div>\n`;
    }

    if (lang === "math" || lang === "katex") {
      try {
        const rendered = katex.renderToString(token.content, {
          displayMode: true,
          throwOnError: false,
          strict: false,
        });
        return `<div class="lm-math-block"${lineAttrs}>${rendered}</div>\n`;
      } catch {
        // Fallback below
      }
    }

    let highlighted: string;
    if (lang && hljs.getLanguage(lang)) {
      highlighted = hljs.highlight(token.content, { language: lang, ignoreIllegals: true }).value;
    } else if (!lang && token.content.length < 2000) {
      highlighted = hljs.highlightAuto(token.content).value;
    } else {
      highlighted = escapeHtml(token.content);
    }

    const langLabel = lang || "text";
    return `<div class="lm-code-wrapper"${lineAttrs}><div class="lm-code-header"><span>${escapeHtml(langLabel)}</span><button type="button" class="lm-copy-btn">${escapeHtml(t("preview.copy"))}</button></div><pre><code class="hljs language-${escapeHtml(langLabel)}">${highlighted}</code></pre></div>\n`;
  };

  return md;
}

const mdInstance = createMarkdownIt();

let domPurifyHooksRegistered = false;
function ensureDomPurifyHooks(): void {
  if (domPurifyHooksRegistered) return;
  domPurifyHooksRegistered = true;

  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    const attr = data.attrName.toLowerCase();
    if (attr === "src" || attr === "href") {
      const val = (data.attrValue || "").trim();
      const lower = val.toLowerCase();
      // Block protocol-relative URLs, UNC network paths, and non-localhost file:// URLs (prevents SMB/NTLMv2 leaks)
      if (
        val.startsWith("//") ||
        val.startsWith("\\\\") ||
        val.startsWith("/\\") ||
        val.startsWith("\\/")
      ) {
        data.keepAttr = false;
        return;
      }
      if (lower.startsWith("file:")) {
        const normalizedFileUrl = lower.replace(/\\/g, "/");
        // Only allow local drive-letter file:///C:/... or file://localhost/C:/... URLs; block UNC/SMB variants
        if (
          !/^file:\/\/\/[a-z]:\//i.test(normalizedFileUrl) &&
          !/^file:\/\/localhost\/[a-z]:\//i.test(normalizedFileUrl)
        ) {
          data.keepAttr = false;
          return;
        }
      }
    } else if (attr === "style") {
      const stripped = data.attrValue.replace(/\/\*[\s\S]*?\*\//g, "");
      let nextStyle = stripped;
      if (/\bposition\s*:\s*fixed\b/i.test(nextStyle)) {
        nextStyle = nextStyle.replace(/\bposition\s*:\s*fixed\b/gi, "position: static");
      }
      if (/(?:url|image-set)\s*\([^)]*(?:\/\/|\\\\|file:)/i.test(nextStyle)) {
        nextStyle = nextStyle.replace(
          /(?:url|image-set)\s*\([^)]*(?:\/\/|\\\\|file:)[^)]*\)/gi,
          "none"
        );
      }
      data.attrValue = nextStyle;
    } else if (attr === "id") {
      const tag = node.nodeName.toUpperCase();
      const isHeadingOrFootnote = /^H[1-6]$/.test(tag) || /^fn\d|^fnref\d/i.test(data.attrValue);
      if (!isHeadingOrFootnote) {
        // Prevent raw HTML from clobbering app-shell DOM IDs like #confirm-modal or #toolbar
        if (
          /^(confirm-modal|settings-overlay|lightbox|palette-overlay|export-modal|recent-overlay|toolbar|titlebar|btn-|app-|editor-|preview-|status-|tab-)/i.test(
            data.attrValue
          )
        ) {
          data.keepAttr = false;
        }
      }
    }
  });
}

export function renderMarkdownToSafeHtml(source: string): string {
  ensureDomPurifyHooks();
  const { frontMatterHtml, body, lineOffset } = extractFrontMatter(source);
  const rawHtml = mdInstance.render(body, { lineOffset });
  const combined = `${frontMatterHtml}${rawHtml}`;

  return DOMPurify.sanitize(combined, {
    ADD_TAGS: [
      "nav",
      "u",
      "details",
      "summary",
      "kbd",
      "mark",
      "input",
      "math",
      "semantics",
      "mrow",
      "mi",
      "mo",
      "mn",
      "msup",
      "msub",
      "msubsup",
      "mfrac",
      "msqrt",
      "mroot",
      "mtable",
      "mtr",
      "mtd",
      "mtext",
      "annotation",
      "svg",
      "path",
    ],
    ADD_ATTR: [
      "data-line-start",
      "data-line-end",
      "data-mermaid",
      "data-wiki-target",
      "type",
      "checked",
      "disabled",
      "open",
      "viewBox",
      "width",
      "height",
      "d",
      "aria-hidden",
      "xmlns",
      "encoding",
      "style",
      "class",
      "id",
      "target",
      "align",
    ],
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "select", "textarea", "option"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
    ALLOWED_URI_REGEXP:
      /^(?:(?:(?:f|ht)tps?|file|mailto|tel|callto|sms|cid|xmpp|matrix|data|asset|blob):|(?:[a-z]:(?:\/|\\|%2f|%5c))|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });
}

export interface ExtractedTocHeading {
  id: string;
  text: string;
  level: number;
  line: number;
}

export function extractTocHeadings(source: string): ExtractedTocHeading[] {
  const { body, lineOffset } = extractFrontMatter(source);
  const env: Record<string, unknown> = { lineOffset };
  const tokens = mdInstance.parse(body, env);
  const headings: ExtractedTocHeading[] = [];

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === "heading_open") {
      const level = parseInt(tokens[i].tag.slice(1), 10) || 1;
      const id = tokens[i].attrGet("id") ?? "";
      const text = extractInlineHeadingText(tokens[i + 1]);
      const rawLine = tokens[i].attrGet("data-line-start");
      const zeroLine = rawLine !== null ? parseInt(rawLine, 10) : 0;
      const line = Number.isNaN(zeroLine) ? 1 : zeroLine + 1;
      if (id && text) {
        headings.push({ id, text, level, line });
      }
    }
  }

  return headings;
}

export function generateStaticMarkdownToc(source: string): string {
  const headings = extractTocHeadings(source);
  if (headings.length === 0) {
    return t("toc.staticEmpty");
  }

  const minLevel = Math.min(...headings.map((h) => h.level));
  const lines = headings.map((h) => {
    const indent = "  ".repeat(Math.max(0, h.level - minLevel));
    return `${indent}- [${h.text}](#${h.id})`;
  });
  return `${t("toc.staticHeading")}\n\n${lines.join("\n")}\n`;
}
