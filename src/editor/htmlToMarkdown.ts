const SEMANTIC_HTML_RE =
  /<(?:h[1-6]|p|ul|ol|li|table|thead|tbody|tr|th|td|pre|blockquote|strong|b|em|i|del|s|strike|mark|sup|sub|code|a|img|hr)\b/i;
const SAFE_HREF_RE = /^(?:https?:|mailto:|tel:|#|\/(?!\/)|\.\/|\.\.\/)/i;

function collapseInlineSpaces(text: string): string {
  return text.replace(/[ \t\r\n]+/g, " ");
}

function wrapInlineMarker(raw: string, marker: string): string {
  if (!raw.trim()) return raw;
  const lead = raw.match(/^\s*/)?.[0] ?? "";
  const trail = raw.match(/\s*$/)?.[0] ?? "";
  const inner = raw.slice(lead.length, raw.length - trail.length);
  return `${lead}${marker}${inner}${marker}${trail}`;
}

function formatInlineCode(raw: string): string {
  const clean = raw.replace(/\r?\n/g, " ");
  if (!clean) return "";
  let fence = "`";
  while (clean.includes(fence)) {
    fence += "`";
  }
  const pad = clean.startsWith("`") || clean.endsWith("`") ? " " : "";
  return `${fence}${pad}${clean}${pad}${fence}`;
}

function formatFencedCode(raw: string, lang: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  let maxRun = 2;
  for (const m of normalized.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  return `\n\n${fence}${lang}\n${normalized}\n${fence}\n\n`;
}

function isEditorCodeHtml(doc: Document): boolean {
  const root = doc.body;
  if (!root) return false;
  if (root.querySelector("h1,h2,h3,h4,h5,h6,table,ul,ol,blockquote,a[href],img[src]")) {
    return false;
  }
  if (root.querySelector(".cm-line, .cm-content, [data-vscode-context], .view-lines")) {
    return true;
  }
  const children = Array.from(root.children);
  if (
    children.length === 1 &&
    children[0].tagName === "DIV" &&
    /white-space:\s*pre|font-family:[^;]*(?:Consolas|Cascadia|Menlo|monospace)/i.test(
      children[0].getAttribute("style") ?? ""
    ) &&
    !root.querySelector("p, strong, b, em, i, code, pre")
  ) {
    return true;
  }
  return false;
}

function serializeChildren(node: Node, inPre = false): string {
  let out = "";
  node.childNodes.forEach((child) => {
    out += serializeNode(child, 0, inPre);
  });
  return out;
}

function serializeList(listEl: Element, depth: number): string {
  const ordered = listEl.tagName.toLowerCase() === "ol";
  const startAttr = parseInt(listEl.getAttribute("start") ?? "1", 10);
  let index = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
  const indent = "  ".repeat(depth);
  const lines: string[] = [];

  for (const child of Array.from(listEl.children)) {
    if (child.tagName.toLowerCase() !== "li") continue;

    let checkboxPrefix = "";
    const firstInput = child.querySelector(
      ":scope > input[type='checkbox'], :scope > p > input[type='checkbox'], :scope > label > input[type='checkbox']"
    );
    if (firstInput) {
      const checked =
        firstInput.hasAttribute("checked") ||
        (firstInput as HTMLInputElement).checked === true;
      checkboxPrefix = checked ? "[x] " : "[ ] ";
    }

    const prefix = ordered && !checkboxPrefix ? `${index++}. ` : "- ";
    const inlineParts: string[] = [];
    const nestedLists: string[] = [];

    child.childNodes.forEach((liChild) => {
      if (liChild.nodeType === 1) {
        const el = liChild as Element;
        const tag = el.tagName.toLowerCase();
        if (tag === "input" && (el.getAttribute("type") ?? "").toLowerCase() === "checkbox") {
          return;
        }
        if (tag === "ul" || tag === "ol") {
          nestedLists.push(serializeList(el, depth + 1));
          return;
        }
      }
      inlineParts.push(serializeNode(liChild, depth, false));
    });

    const itemText = inlineParts
      .join("")
      .replace(/(?:\\\s*\r?\n)+\s*$/g, "")
      .replace(/^\n+|\n+$/g, "")
      .replace(/\n{2,}/g, "\n" + indent + "  ");
    lines.push(`${indent}${prefix}${checkboxPrefix}${itemText.trim()}`);
    for (const sub of nestedLists) {
      if (sub.trim()) lines.push(sub.replace(/\n+$/, ""));
    }
  }

  return depth === 0 ? `\n\n${lines.join("\n")}\n\n` : lines.join("\n");
}

function serializeTable(tableEl: Element): string {
  const rowEls = Array.from(tableEl.querySelectorAll("tr"));
  if (rowEls.length === 0) return "";

  const rows: string[][] = [];
  for (const tr of rowEls) {
    const cells = Array.from(tr.children).filter((el) => {
      const tag = el.tagName.toLowerCase();
      return tag === "th" || tag === "td";
    });
    if (cells.length === 0) continue;
    rows.push(
      cells.map((cell) => {
        const md = serializeChildren(cell)
          .replace(/\\\r?\n/g, " ")
          .replace(/\r?\n+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .replace(/\|/g, "\\|");
        return md;
      })
    );
  }

  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return "";

  const padRow = (r: string[]) => {
    const out = r.slice(0, colCount);
    while (out.length < colCount) out.push("");
    return `| ${out.join(" | ")} |`;
  };

  const header = padRow(rows[0]);
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map(padRow);
  return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
}

function serializeNode(node: Node, listDepth = 0, inPre = false): string {
  if (node.nodeType === 3) {
    const text = node.nodeValue ?? "";
    return inPre ? text : collapseInlineSpaces(text);
  }
  if (node.nodeType !== 1) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  switch (tag) {
    case "script":
    case "style":
    case "meta":
    case "link":
    case "title":
    case "svg":
    case "noscript":
      return "";
    case "input":
      return "";
    case "br":
      return inPre ? "\n" : "\\\n";
    case "hr":
      return "\n\n---\n\n";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number(tag[1]);
      const content = serializeChildren(el).replace(/\\\r?\n/g, " ").trim().replace(/\n+/g, " ");
      return content ? `\n\n${"#".repeat(level)} ${content}\n\n` : "";
    }
    case "p":
    case "section":
    case "article": {
      const content = serializeChildren(el).replace(/(?:\\\s*\r?\n)+\s*$/g, "").trim();
      return content ? `\n\n${content}\n\n` : "";
    }
    case "div": {
      const content = serializeChildren(el).replace(/(?:\\\s*\r?\n)+\s*$/g, "").trim();
      if (!content) return "";
      const hasBlockChild = el.querySelector(
        ":scope > p, :scope > div, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > ul, :scope > ol, :scope > pre, :scope > table, :scope > blockquote"
      );
      return hasBlockChild ? `\n\n${content}\n\n` : `\n${content}\n`;
    }
    case "strong":
    case "b":
      return wrapInlineMarker(serializeChildren(el), "**");
    case "em":
    case "i":
      return wrapInlineMarker(serializeChildren(el), "*");
    case "del":
    case "s":
    case "strike":
      return wrapInlineMarker(serializeChildren(el), "~~");
    case "mark":
      return wrapInlineMarker(serializeChildren(el), "==");
    case "sup": {
      const inner = serializeChildren(el).trim();
      return inner ? `^${inner}^` : "";
    }
    case "sub": {
      const inner = serializeChildren(el).trim();
      return inner ? `~${inner}~` : "";
    }
    case "code": {
      if (inPre) return serializeChildren(el, true);
      return formatInlineCode(el.textContent ?? "");
    }
    case "pre": {
      const codeEl = el.querySelector(":scope > code") ?? el;
      const cls = `${el.className ?? ""} ${codeEl.className ?? ""}`;
      const langMatch = cls.match(/(?:language|lang)-([a-zA-Z0-9_+-]+)/);
      const raw = serializeChildren(codeEl, true);
      return formatFencedCode(raw, langMatch?.[1] ?? "");
    }
    case "blockquote": {
      const inner = serializeChildren(el).trim();
      if (!inner) return "";
      const quoted = inner
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }
    case "ul":
    case "ol":
      return serializeList(el, listDepth);
    case "table":
      return serializeTable(el);
    case "a": {
      const href = (el.getAttribute("href") ?? "").trim();
      const label = serializeChildren(el).trim() || href;
      if (!href || !SAFE_HREF_RE.test(href)) return label;
      const wrappedHref = /[\s()]/.test(href) ? `<${href}>` : href;
      return `[${label.replace(/([[\]])/g, "\\$1")}](${wrappedHref})`;
    }
    case "img": {
      const src = (el.getAttribute("src") ?? "").trim();
      if (!src) return "";
      if (el.getAttribute("width") === "1" && el.getAttribute("height") === "1") {
        return "";
      }
      const alt = (el.getAttribute("alt") ?? "").trim().replace(/([[\]])/g, "\\$1");
      const wrappedSrc = /[\s()]/.test(src) ? `<${src}>` : src;
      return `![${alt}](${wrappedSrc})`;
    }
    default:
      return serializeChildren(el, inPre);
  }
}

/**
 * Convert structured clipboard HTML (browser, Word, Excel, Feishu, Notion) to GFM Markdown.
 * Returns null when the payload has no semantic formatting or comes from an editor code highlight.
 */
export function convertClipboardHtmlToMarkdown(html: string): string | null {
  if (!html || !SEMANTIC_HTML_RE.test(html)) {
    return null;
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  if (!doc.body || isEditorCodeHtml(doc)) {
    return null;
  }

  const raw = serializeChildren(doc.body);
  const cleaned = raw
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}
