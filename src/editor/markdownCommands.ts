import { syntaxTree } from "@codemirror/language";
import { EditorSelection, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { t } from "../i18n";
import { FenceState, isFenceClose, matchFenceOpen } from "./fenceUtils";

export type AlertType = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

/**
 * Pure text transformation for toggling inline markers like `**`, `*`, `==`, `~~`, `` ` ``.
 */
export function computeToggleInlineWrap(
  docText: string,
  from: number,
  to: number,
  marker: string
): { from: number; to: number; insert: string; anchor: number; head: number } {
  const mLen = marker.length;
  const selected = docText.slice(from, to);

  // Case 1: Selected text itself starts and ends with marker
  if (selected.length >= mLen * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(mLen, selected.length - mLen);
    return {
      from,
      to,
      insert: inner,
      anchor: from,
      head: from + inner.length,
    };
  }

  // Case 2: Surrounding characters already contain marker
  const before = from >= mLen ? docText.slice(from - mLen, from) : "";
  const after = to + mLen <= docText.length ? docText.slice(to, to + mLen) : "";
  if (before === marker && after === marker) {
    // For single `*`, avoid unwrapping the inner `*` of bold `**word**` when toggling italic.
    let shouldUnwrap = true;
    if (marker === "*") {
      let leftStars = 0;
      while (from - 1 - leftStars >= 0 && docText[from - 1 - leftStars] === "*") leftStars++;
      let rightStars = 0;
      while (to + rightStars < docText.length && docText[to + rightStars] === "*") rightStars++;
      if (leftStars % 2 === 0 && rightStars % 2 === 0) {
        shouldUnwrap = false;
      }
    }
    if (shouldUnwrap) {
      return {
        from: from - mLen,
        to: to + mLen,
        insert: selected,
        anchor: from - mLen,
        head: from - mLen + selected.length,
      };
    }
  }

  // Case 3: Wrap selection (or empty cursor)
  const wrapped = `${marker}${selected}${marker}`;
  return {
    from,
    to,
    insert: wrapped,
    anchor: from + mLen,
    head: from + mLen + selected.length,
  };
}

export function toggleInlineWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const docText = state.doc.toString();
  const spec = state.changeByRange((range) => {
    const res = computeToggleInlineWrap(docText, range.from, range.to, marker);
    return {
      changes: { from: res.from, to: res.to, insert: res.insert },
      range: EditorSelection.range(res.anchor, res.head),
    };
  });
  view.dispatch(spec, { userEvent: "input" });
  view.focus();
  return true;
}

export function setHeadingLevel(view: EditorView, level: 0 | 1 | 2 | 3 | 4 | 5 | 6): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const line = state.doc.lineAt(state.selection.main.from);
  const text = line.text;
  const headingMatch = text.match(/^(#{1,6})\s+/);
  const existingLevel = headingMatch ? headingMatch[1].length : 0;
  const stripped = headingMatch ? text.slice(headingMatch[0].length) : text;

  const targetLevel = level === existingLevel ? 0 : level;
  const nextText = targetLevel > 0 ? `${"#".repeat(targetLevel)} ${stripped}` : stripped;

  view.dispatch({
    changes: { from: line.from, to: line.to, insert: nextText },
    selection: EditorSelection.cursor(line.from + nextText.length),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function toggleLinePrefixMode(
  view: EditorView,
  mode: "ul" | "ol" | "task" | "quote"
): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const startLine = state.doc.lineAt(from).number;
  const endLine = state.doc.lineAt(to).number;

  const changes: { from: number; to: number; insert: string }[] = [];
  let index = 1;

  for (let ln = startLine; ln <= endLine; ln++) {
    const line = state.doc.line(ln);
    const raw = line.text;
    let next = raw;

    if (mode === "ul") {
      if (/^\s*[-*+]\s+/.test(raw) && !/^\s*[-*+]\s+\[[ xX]\]\s+/.test(raw)) {
        next = raw.replace(/^(\s*)[-*+]\s+/, "$1");
      } else {
        next = `- ${raw.replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, "")}`;
      }
    } else if (mode === "ol") {
      if (/^\s*\d+\.\s+/.test(raw)) {
        next = raw.replace(/^(\s*)\d+\.\s+/, "$1");
      } else {
        const clean = raw.replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, "");
        next = `${index}. ${clean}`;
        index += 1;
      }
    } else if (mode === "task") {
      if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(raw)) {
        next = raw.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s+/, "$1");
      } else {
        const clean = raw.replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/, "");
        next = `- [ ] ${clean}`;
      }
    } else if (mode === "quote") {
      if (/^\s*>\s?/.test(raw)) {
        next = raw.replace(/^(\s*)>\s?/, "$1");
      } else {
        next = `> ${raw}`;
      }
    }

    if (next !== raw) {
      changes.push({ from: line.from, to: line.to, insert: next });
    }
  }

  if (changes.length > 0) {
    view.dispatch({ changes, userEvent: "input" });
  }
  view.focus();
  return true;
}

export function insertLinkCommand(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const label = selected || t("snippet.linkText");
  const snippet = `[${label}](https://)`;
  const urlStart = from + label.length + 3;
  const urlEnd = urlStart + "https://".length;

  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: EditorSelection.range(urlStart, urlEnd),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function insertCodeBlockCommand(view: EditorView, lang = ""): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const header = `\`\`\`${lang}\n`;
  const footer = `\n\`\`\``;
  const body = selected || "";
  const insert = `${header}${body}${footer}`;

  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + header.length + body.length),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function insertSnippetAtCursor(view: EditorView, snippet: string, cursorOffset?: number): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const pos = cursorOffset !== undefined ? from + cursorOffset : from + snippet.length;
  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: EditorSelection.cursor(pos),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function insertAlertBlock(view: EditorView, type: AlertType): boolean {
  const snippet = `> [!${type}]\n> ${t("snippet.alertBody")}\n`;
  return insertSnippetAtCursor(view, snippet, `> [!${type}]\n> `.length);
}

export function insertMathBlock(view: EditorView): boolean {
  const snippet = "$$\n\\sum_{i=1}^{n} x_i\n$$\n";
  return insertSnippetAtCursor(view, snippet, 3);
}

export function toggleHtmlTagWrap(view: EditorView, tag: string): boolean {
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;
  const { state } = view;
  if (state.readOnly) return false;
  const docText = state.doc.toString();

  const spec = state.changeByRange((range) => {
    const selected = docText.slice(range.from, range.to);
    if (selected.startsWith(openTag) && selected.endsWith(closeTag)) {
      const inner = selected.slice(openTag.length, selected.length - closeTag.length);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: EditorSelection.range(range.from, range.from + inner.length),
      };
    }
    const before = range.from >= openTag.length ? docText.slice(range.from - openTag.length, range.from) : "";
    const after =
      range.to + closeTag.length <= docText.length
        ? docText.slice(range.to, range.to + closeTag.length)
        : "";
    if (before === openTag && after === closeTag) {
      return {
        changes: {
          from: range.from - openTag.length,
          to: range.to + closeTag.length,
          insert: selected,
        },
        range: EditorSelection.range(
          range.from - openTag.length,
          range.from - openTag.length + selected.length
        ),
      };
    }
    const wrapped = `${openTag}${selected}${closeTag}`;
    return {
      changes: { from: range.from, to: range.to, insert: wrapped },
      range: EditorSelection.range(
        range.from + openTag.length,
        range.from + openTag.length + selected.length
      ),
    };
  });

  view.dispatch(spec, { userEvent: "input" });
  view.focus();
  return true;
}

export function stripInlineFormattingText(text: string): string {
  return text
    .replace(/<\/?(?:u|mark|sup|sub|s|del|strong|em|b|i)>/gi, "")
    .replace(/\*\*\*([\s\S]*?)\*\*\*/g, "$1")
    .replace(/\*\*([\s\S]*?)\*\*/g, "$1")
    .replace(/__([\s\S]*?)__/g, "$1")
    .replace(/\*([\s\S]*?)\*/g, "$1")
    .replace(/==([\s\S]*?)==/g, "$1")
    .replace(/~~([\s\S]*?)~~/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\^([^^\s]+)\^/g, "$1")
    .replace(/~([^~\s]+)~/g, "$1");
}

export function clearInlineFormatting(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const spec = state.changeByRange((range) => {
    if (range.empty) return { range };
    const selected = state.doc.sliceString(range.from, range.to);
    const cleaned = stripInlineFormattingText(selected);
    return {
      changes: { from: range.from, to: range.to, insert: cleaned },
      range: EditorSelection.range(range.from, range.from + cleaned.length),
    };
  });
  view.dispatch(spec, { userEvent: "input" });
  view.focus();
  return true;
}

export type InputFormatAction =
  | { type: "wrap"; marker: string }
  | { type: "tag"; tag: string }
  | { type: "link" }
  | { type: "clear" }
  | { type: "snippet"; text: string };

/**
 * Apply inline Markdown formatting inside a standalone text input/textarea (e.g. WYSIWYG table cell).
 */
export function applyFormatToInputElement(
  el: HTMLInputElement | HTMLTextAreaElement,
  action: InputFormatAction
): boolean {
  const value = el.value;
  const from = el.selectionStart ?? value.length;
  const to = el.selectionEnd ?? from;
  let nextValue = value;
  let nextStart = from;
  let nextEnd = to;

  if (action.type === "wrap") {
    const res = computeToggleInlineWrap(value, from, to, action.marker);
    nextValue = `${value.slice(0, res.from)}${res.insert}${value.slice(res.to)}`;
    nextStart = res.anchor;
    nextEnd = res.head;
  } else if (action.type === "tag") {
    const open = `<${action.tag}>`;
    const close = `</${action.tag}>`;
    const sel = value.slice(from, to);
    if (sel.startsWith(open) && sel.endsWith(close)) {
      const inner = sel.slice(open.length, sel.length - close.length);
      nextValue = `${value.slice(0, from)}${inner}${value.slice(to)}`;
      nextStart = from;
      nextEnd = from + inner.length;
    } else if (
      from >= open.length &&
      value.slice(from - open.length, from) === open &&
      value.slice(to, to + close.length) === close
    ) {
      nextValue = `${value.slice(0, from - open.length)}${sel}${value.slice(to + close.length)}`;
      nextStart = from - open.length;
      nextEnd = nextStart + sel.length;
    } else {
      const wrapped = `${open}${sel}${close}`;
      nextValue = `${value.slice(0, from)}${wrapped}${value.slice(to)}`;
      nextStart = from + open.length;
      nextEnd = nextStart + sel.length;
    }
  } else if (action.type === "link") {
    const label = value.slice(from, to) || t("snippet.linkText");
    const snippet = `[${label}](https://)`;
    nextValue = `${value.slice(0, from)}${snippet}${value.slice(to)}`;
    nextStart = from + label.length + 3;
    nextEnd = nextStart + "https://".length;
  } else if (action.type === "clear") {
    if (from === to) return false;
    const cleaned = stripInlineFormattingText(value.slice(from, to));
    nextValue = `${value.slice(0, from)}${cleaned}${value.slice(to)}`;
    nextStart = from;
    nextEnd = from + cleaned.length;
  } else {
    nextValue = `${value.slice(0, from)}${action.text}${value.slice(to)}`;
    nextStart = nextEnd = from + action.text.length;
  }

  el.value = nextValue;
  el.setSelectionRange(nextStart, nextEnd);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  return true;
}

export function insertDetailsTemplate(view: EditorView): boolean {
  const snippet = `<details>\n<summary>${t("snippet.detailsSummary")}</summary>\n\n${t("snippet.detailsBody")}\n\n</details>\n`;
  return insertSnippetAtCursor(view, snippet, "<details>\n<summary>".length);
}

export function insertFrontMatterTemplate(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const docText = view.state.doc.toString();
  if (docText.startsWith("---\n") || docText.startsWith("---\r\n")) {
    view.focus();
    return false;
  }
  const today = new Date().toISOString().slice(0, 10);
  const snippet = `---\ntitle: ${t("snippet.fmTitle")}\nauthor: LiteMark\ndate: ${today}\n---\n\n`;
  view.dispatch({
    changes: { from: 0, to: 0, insert: snippet },
    selection: EditorSelection.cursor(11),
    userEvent: "input",
  });
  view.focus();
  return true;
}

export function insertMermaidTemplate(view: EditorView, kind: "flowchart" | "sequence" | "gantt"): boolean {
  const snippet =
    kind === "flowchart"
      ? `\`\`\`mermaid\nflowchart TD\n    A[${t("snippet.mermaidStart")}] --> B{${t("snippet.mermaidCond")}}\n    B -->|${t("snippet.mermaidYes")}| C[${t("snippet.mermaidAction")}]\n    B -->|${t("snippet.mermaidNo")}| D[${t("snippet.mermaidEnd")}]\n\`\`\`\n`
      : kind === "sequence"
      ? `\`\`\`mermaid\nsequenceDiagram\n    participant ${t("snippet.mermaidUser")}\n    participant LiteMark\n    ${t("snippet.mermaidUser")}->>LiteMark: ${t("snippet.mermaidOpen")}\n    LiteMark-->>${t("snippet.mermaidUser")}: ${t("snippet.mermaidRender")}\n\`\`\`\n`
      : `\`\`\`mermaid\ngantt\n    title ${t("snippet.mermaidPlan")}\n    dateFormat YYYY-MM-DD\n    section ${t("snippet.mermaidPhase1")}\n    ${t("snippet.mermaidTask1")} :a1, 2026-12-01, 5d\n    ${t("snippet.mermaidTask2")} :after a1, 7d\n\`\`\`\n`;
  return insertSnippetAtCursor(view, snippet);
}

export function insertHorizontalRule(view: EditorView): boolean {
  return insertSnippetAtCursor(view, "\n---\n");
}

/**
 * Smart list / quote continuation on Enter. Returns false if default Enter should run.
 */
export function handleSmartEnter(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) {
    return false;
  }

  // Never auto-continue Markdown list/quote prefixes inside fenced or indented code blocks
  let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(
    state
  ).resolveInner(sel.from, -1);
  while (node) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") {
      return false;
    }
    node = node.parent;
  }

  const line = state.doc.lineAt(sel.from);
  if (sel.from !== line.to) {
    return false;
  }

  const text = line.text;
  // Task list
  const taskMatch = text.match(/^(\s*[-*+]\s+)\[[ xX]\]\s+(.*)$/);
  if (taskMatch) {
    const [, prefix, body] = taskMatch;
    if (body.trim() === "") {
      return clearPrefixLine(view, line.from, line.to);
    }
    return insertNewLineWithPrefix(view, sel.from, `${prefix}[ ] `);
  }

  // Bullet list
  const bulletMatch = text.match(/^(\s*[-*+]\s+)(.*)$/);
  if (bulletMatch) {
    const [, prefix, body] = bulletMatch;
    if (body.trim() === "") {
      return clearPrefixLine(view, line.from, line.to);
    }
    return insertNewLineWithPrefix(view, sel.from, prefix);
  }

  // Ordered list (auto-renumber subsequent sibling items in the same list)
  const orderedMatch = text.match(/^(\s*)(\d+)\.\s+(.*)$/);
  if (orderedMatch) {
    const [, indent, numStr, body] = orderedMatch;
    if (body.trim() === "") {
      return clearPrefixLine(view, line.from, line.to);
    }
    const nextNum = parseInt(numStr, 10) + 1;
    const insert = `\n${indent}${nextNum}. `;
    const changes: Array<{ from: number; to: number; insert: string }> = [
      { from: sel.from, to: sel.from, insert },
    ];
    let expected = nextNum + 1;
    let activeFence: FenceState | null = null;
    for (let ln = line.number + 1; ln <= state.doc.lines; ln++) {
      const cur = state.doc.line(ln);
      if (activeFence) {
        if (isFenceClose(cur.text, activeFence)) activeFence = null;
        continue;
      }
      const openedFence = matchFenceOpen(cur.text);
      if (openedFence) {
        activeFence = openedFence;
        continue;
      }
      if (cur.text.trim() === "") break;
      const m = cur.text.match(/^(\s*)(\d+)\.\s+/);
      if (m && m[1] === indent) {
        if (parseInt(m[2], 10) !== expected) {
          const numFrom = cur.from + indent.length;
          changes.push({
            from: numFrom,
            to: numFrom + m[2].length,
            insert: String(expected),
          });
        }
        expected++;
      } else if (cur.text.startsWith(indent) && cur.text.length > indent.length && /^\s/.test(cur.text[indent.length])) {
        // Deeper-indented nested list item or continuation line: keep scanning
        continue;
      } else {
        break;
      }
    }
    view.dispatch({
      changes,
      selection: EditorSelection.cursor(sel.from + insert.length),
      userEvent: "input",
    });
    return true;
  }

  // Blockquote
  const quoteMatch = text.match(/^(\s*>\s?)(.*)$/);
  if (quoteMatch) {
    const [, prefix, body] = quoteMatch;
    if (body.trim() === "") {
      return clearPrefixLine(view, line.from, line.to);
    }
    return insertNewLineWithPrefix(view, sel.from, prefix.endsWith(" ") ? prefix : `${prefix} `);
  }

  return false;
}

function clearPrefixLine(view: EditorView, from: number, to: number): boolean {
  const spec: TransactionSpec = {
    changes: { from, to, insert: "" },
    selection: EditorSelection.cursor(from),
    userEvent: "input",
  };
  view.dispatch(spec);
  return true;
}

function insertNewLineWithPrefix(view: EditorView, pos: number, prefix: string): boolean {
  const insert = `\n${prefix}`;
  view.dispatch({
    changes: { from: pos, to: pos, insert },
    selection: EditorSelection.cursor(pos + insert.length),
    userEvent: "input",
  });
  return true;
}
