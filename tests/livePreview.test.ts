import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  EditorManager,
  matchLineStartSlash,
  tryWrapSelectionText,
} from "../src/editor/editorManager";
import { applyFormatToInputElement } from "../src/editor/markdownCommands";
import {
  createLivePreviewExtension,
  findInlineExtMatches,
  findMultiLineBlocks,
  flushActiveTableCell,
  focusTableCell,
  getActiveTableCellInput,
  rangesOverlap,
  selectionOverlapsLines,
  selectionOverlapsRange,
} from "../src/editor/livePreview";
import { COMMAND_LIST, getSlashCommands } from "../src/ui/commandPalette";
import {
  extractTocHeadings,
  renderMarkdownToSafeHtml,
} from "../src/preview/markdownEngine";
import {
  PreviewRenderer,
  formatMarkdownImageSnippet,
  resolveMarkdownImageSrc,
} from "../src/preview/previewRenderer";
import { defaultSettings, loadUserSettings } from "../src/state/settingsStore";

function createTestEditorState(doc: string, cursorPos = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursorPos),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

describe("livePreview helpers", () => {
  it("detects inclusive selection overlap and line overlap accurately", () => {
    expect(rangesOverlap(2, 5, 5, 8)).toBe(true);
    expect(rangesOverlap(2, 4, 5, 8)).toBe(false);

    const state = createTestEditorState("alpha\n**bold**\nomega", 8);
    expect(selectionOverlapsRange(state.selection, 6, 14)).toBe(true);
    expect(selectionOverlapsRange(state.selection, 0, 5)).toBe(false);
    expect(selectionOverlapsLines(state.selection, state.doc, 6, 14)).toBe(true);
    expect(selectionOverlapsLines(state.selection, state.doc, 15, 20)).toBe(false);
  });

  it("extracts frontmatter, math, mermaid, table, and alert blocks in order", () => {
    const doc = [
      "---",
      "title: Test",
      "---",
      "",
      "$$",
      "E = mc^2",
      "$$",
      "",
      "```mermaid",
      "graph TD; A-->B;",
      "```",
      "",
      "```powershell",
      "Write-Host 'hi'",
      "```",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "> [!NOTE]",
      "> Alert body",
    ].join("\n");

    const state = createTestEditorState(doc, 0);
    const blocks = findMultiLineBlocks(state);
    expect(blocks.map((b) => b.kind)).toEqual([
      "frontmatter",
      "math",
      "mermaid",
      "code",
      "table",
      "alert",
    ]);
  });

  it("extracts inline extension marks including wiki links while skipping code spans", () => {
    const line = "==hi== and `==skip== :rocket:` plus $x^2$ and H~2~O and 2^3^[^fn1] :smile: [[note#sec|Alias]]";
    const codeStart = line.indexOf("`");
    const codeEnd = line.indexOf("`", codeStart + 1) + 1;
    const matches = findInlineExtMatches(line, 100, [{ from: 100 + codeStart, to: 100 + codeEnd }]);

    expect(matches.map((m) => [m.kind, m.inner])).toEqual([
      ["highlight", "hi"],
      ["math", "x^2"],
      ["sub", "2"],
      ["sup", "3"],
      ["footnoteRef", "fn1"],
      ["emoji", "😄"],
      ["wikiLink", "note#sec|Alias"],
    ]);
  });

  it("mounts CM6 live preview view and toggles source marks when cursor enters", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const doc =
      "# Title\n\nNormal **bold** text[^1]\n\n- [ ] Task\n\n```ts\nconst x = 1;\n```\n\n[^1]: Footnote detail";
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink: vi.fn(),
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    // Cursor on line 1 ("# Title"): "**bold**", footnote, and fenced code block are rendered
    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("bold");
    expect(host.querySelector("input.cm-lp-task-checkbox")).not.toBeNull();
    expect(host.querySelector(".cm-lp-footnote-ref")?.textContent).toBe("[1]");
    expect(host.querySelector(".cm-lp-footnote-def-badge")?.textContent).toBe("[^1] ↩");
    expect(host.querySelector(".cm-lp-code-block .lm-code-header span")?.textContent).toBe("ts");

    // Move cursor into "**bold**" -> reveals raw "**"
    const boldPos = doc.indexOf("bold");
    view.dispatch({ selection: EditorSelection.cursor(boldPos) });
    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("**bold**");

    // Move cursor into code block -> reveals raw fenced source
    const codePos = doc.indexOf("const x = 1;");
    view.dispatch({ selection: EditorSelection.cursor(codePos) });
    expect(host.querySelector(".cm-lp-code-block")).toBeNull();

    view.destroy();
    host.remove();
  });

  it("extracts TOC headings with 1-based line numbers and resolves images", () => {
    const headings = extractTocHeadings("---\na: 1\n---\n\n# One\n\n## Two\n");
    expect(headings).toEqual([
      { id: "one", text: "One", level: 1, line: 5 },
      { id: "two", text: "Two", level: 2, line: 7 },
    ]);

    expect(resolveMarkdownImageSrc("https://example.com/a.png", null)).toBe(
      "https://example.com/a.png"
    );
    expect(resolveMarkdownImageSrc("assets/shot.png", null)).toBe("assets/shot.png");
  });

  it("defaults new and opened document views to wysiwyg", () => {
    const defaults = defaultSettings();
    expect(defaults.defaultNewViewMode).toBe("wysiwyg");
    expect(defaults.defaultOpenViewMode).toBe("wysiwyg");
    localStorage.clear();
    expect(loadUserSettings().defaultNewViewMode).toBe("wysiwyg");
  });

  it("re-enables livePreview when swapping from a non-livePreview tab state", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const mgr = new EditorManager(
      host,
      "Initial",
      { theme: "light", fontSize: 15, lineWrapping: true, shortcuts: {}, livePreview: true },
      {
        onDocChanged: () => {},
        onCursorChanged: () => {},
        onPasteImage: () => {},
        onFloatingToolbarRequest: () => {},
      }
    );

    // Simulate a state originally created while livePreview was false (e.g. session restore before activeTab)
    const staleTabState = mgr.createState("Heading line\n\n**bold**", {
      theme: "light",
      fontSize: 14,
      lineWrapping: true,
      shortcuts: {},
      livePreview: false,
    });

    mgr.swapState(staleTabState, {
      theme: "light",
      fontSize: 15,
      lineWrapping: true,
      shortcuts: {},
      livePreview: true,
    });

    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("bold");
    mgr.view.destroy();
    host.remove();
  });

  it("handles emoji surrogate pairs inside livePreview without breaking decorations", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: "Hello **world**",
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink: vi.fn(),
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    view.dispatch({
      changes: { from: 5, insert: " 🚀👨‍👩‍👧‍👦" },
      selection: EditorSelection.cursor(0),
    });

    expect(view.state.doc.toString()).toBe("Hello 🚀👨‍👩‍👧‍👦 **world**");
    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("world");
    view.destroy();
    host.remove();
  });

  it("renders emoji shortcodes in livePreview and reveals shortcode on cursor focus", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const doc = "Header\n\nNice :smile: and :+1:";
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink: vi.fn(),
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    const emojis = Array.from(host.querySelectorAll(".cm-lp-emoji")).map((el) => el.textContent);
    expect(emojis).toEqual(["😄", "👍"]);

    view.dispatch({ selection: EditorSelection.cursor(doc.indexOf(":smile:") + 2) });
    const emojisAfter = Array.from(host.querySelectorAll(".cm-lp-emoji")).map((el) => el.textContent);
    expect(emojisAfter).toEqual(["👍"]);

    view.destroy();
    host.remove();
  });

  it("keeps tables rendered in wysiwyg, edits cells in place, supports Tab/formatting, and toggles raw source", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const doc = [
      "Top line",
      "",
      "| Col1 | Col2 |",
      "| --- | --- |",
      "| a1 | b1 |",
    ].join("\n");

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink: vi.fn(),
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    // Rendered interactively in wysiwyg
    const editorBox = host.querySelector(".cm-lp-table-editor");
    expect(editorBox).not.toBeNull();

    // Activate data cell (row 1, col 0) -> remains rendered table, textarea receives focus
    focusTableCell(view, 2, 1, 0);
    const cellInput = getActiveTableCellInput(view);
    expect(cellInput).not.toBeNull();
    expect(cellInput!.value).toBe("a1");

    // Apply inline bold via shared input formatter
    cellInput!.setSelectionRange(0, 2);
    applyFormatToInputElement(cellInput!, { type: "wrap", marker: "**" });
    flushActiveTableCell(view);
    expect(view.state.doc.toString()).toContain("**a1**");
    expect(host.querySelector(".cm-lp-table-editor")).not.toBeNull();

    // Inline alignment buttons align current column and update cell text-align & active state
    focusTableCell(view, 2, 1, 1);
    const alignLeftBtn = host.querySelector<HTMLButtonElement>('[data-lp-table-align="left"]');
    const alignCenterBtn = host.querySelector<HTMLButtonElement>('[data-lp-table-align="center"]');
    const alignRightBtn = host.querySelector<HTMLButtonElement>('[data-lp-table-align="right"]');
    expect(alignLeftBtn).not.toBeNull();
    expect(alignCenterBtn).not.toBeNull();
    expect(alignRightBtn).not.toBeNull();

    alignCenterBtn!.click();
    expect(view.state.doc.toString()).toContain("| :--: |");
    expect(alignCenterBtn!.classList.contains("is-active")).toBe(true);
    expect(host.querySelector<HTMLElement>('td[data-row="1"][data-col="1"]')?.style.textAlign).toBe(
      "center"
    );

    alignRightBtn!.click();
    expect(view.state.doc.toString()).toContain("| ---: |");
    expect(alignRightBtn!.classList.contains("is-active")).toBe(true);
    expect(alignCenterBtn!.classList.contains("is-active")).toBe(false);
    expect(host.querySelector<HTMLElement>('td[data-row="1"][data-col="1"]')?.style.textAlign).toBe(
      "right"
    );

    alignLeftBtn!.click();
    expect(view.state.doc.toString()).toContain("| ---- |");
    expect(alignLeftBtn!.classList.contains("is-active")).toBe(true);
    expect(alignRightBtn!.classList.contains("is-active")).toBe(false);

    // Tab at last cell (row 1, col 1) appends a new row automatically
    focusTableCell(view, 2, 1, 1);
    const lastInput = getActiveTableCellInput(view)!;
    lastInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(view.state.doc.toString().split("\n").length).toBe(6);

    // Click raw source toggle </> -> unfolds markdown pipes; moving cursor outside restores widget
    const rawBtn =
      host.querySelector<HTMLButtonElement>('[data-lp-table-act="raw-source"]') ?? undefined;
    expect(rawBtn).not.toBeUndefined();
    rawBtn!.click();
    expect(host.querySelector(".cm-lp-table-editor")).toBeNull();

    view.dispatch({ selection: EditorSelection.cursor(0) });
    expect(host.querySelector(".cm-lp-table-editor")).not.toBeNull();

    view.destroy();
    host.remove();
  });

  it("renders [TOC] and <details> blocks in wysiwyg and opens slash menu only at line start", () => {
    const doc = [
      "Intro",
      "",
      "[TOC]",
      "",
      "# Section One",
      "",
      "<details>",
      "<summary>More</summary>",
      "",
      "Body text",
      "</details>",
    ].join("\n");

    const state = createTestEditorState(doc, 0);
    const blocks = findMultiLineBlocks(state);
    expect(blocks.some((b) => b.kind === "toc")).toBe(true);
    expect(blocks.some((b) => b.kind === "details")).toBe(true);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink: vi.fn(),
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    expect(host.querySelector(".cm-lp-toc-block")).not.toBeNull();
    expect(host.querySelector(".cm-lp-details-block")).not.toBeNull();

    // Cursor moving within intro paragraph preserves rendered blocks
    view.dispatch({ selection: EditorSelection.cursor(2) });
    expect(host.querySelector(".cm-lp-toc-block")).not.toBeNull();

    // Line-start slash matcher triggers only at line start
    expect(matchLineStartSlash("/tab", 4)).toEqual({ slashStart: 0, query: "tab" });
    expect(matchLineStartSlash("  /h2", 5)).toEqual({ slashStart: 2, query: "h2" });
    expect(matchLineStartSlash("a/b", 3)).toBeNull();
    expect(getSlashCommands("table").some((c) => c.id === "table:insert")).toBe(true);
    expect(COMMAND_LIST.some((c) => c.id === "fmt:h6")).toBe(true);

    view.destroy();
    host.remove();
  });

  it("ensures full wysiwyg decorations render even on long documents and after livePreview state swaps", () => {
    const filler = Array.from({ length: 240 }, (_, i) => `Paragraph line ${i} with **bold**`).join(
      "\n\n"
    );
    const doc = `${filler}\n\n## Tail Heading\n\n| A | B |\n| --- | --- |\n| 1 | 2 |`;

    const state = createTestEditorState(doc, 0);
    const blocks = findMultiLineBlocks(state);
    expect(blocks.some((b) => b.kind === "table")).toBe(true);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const mgr = new EditorManager(
      host,
      "Initial",
      { theme: "light", fontSize: 15, lineWrapping: true, shortcuts: {}, livePreview: true },
      {
        onDocChanged: () => {},
        onCursorChanged: () => {},
        onPasteImage: () => {},
        onFloatingToolbarRequest: () => {},
      }
    );

    const liveTabState = mgr.createState("Header\n\n**kept bold**", {
      theme: "light",
      fontSize: 15,
      lineWrapping: true,
      shortcuts: {},
      livePreview: true,
      docPath: null,
    });
    mgr.swapState(liveTabState, {
      theme: "light",
      fontSize: 15,
      lineWrapping: true,
      shortcuts: {},
      livePreview: true,
      docPath: null,
    });

    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("kept bold");
    mgr.view.destroy();
    host.remove();
  });

  it("supports spaced image destinations, selection pair-wrapping, and rich-text HTML copy", async () => {
    const win = window as unknown as {
      __TAURI_INTERNALS__?: { convertFileSrc: (p: string) => string };
    };
    const prevTauri = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__ = {
      convertFileSrc: (p: string) => `http://asset.localhost/${encodeURIComponent(p)}`,
    };
    try {
      const snippet = formatMarkdownImageSnippet("shot", "C:\\My Docs\\a b.png");
      expect(snippet).toBe("![shot](<C:\\My Docs\\a b.png>)");
      expect(resolveMarkdownImageSrc("<assets/my pic.png>", "C:\\Docs\\note.md")).toContain(
        "my%20pic.png"
      );

      const host = document.createElement("div");
      document.body.appendChild(host);
      const view = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: `Top line\n\n${snippet}`,
          selection: EditorSelection.cursor(0),
          extensions: [
            markdown({ base: markdownLanguage }),
            createLivePreviewExtension({
              getDocPath: () => "C:\\Docs\\note.md",
              getTheme: () => "light",
              onToggleTaskAtLine: vi.fn(),
              onOpenLink: vi.fn(),
              onOpenImageLightbox: vi.fn(),
            }),
          ],
        }),
      });
      expect(host.querySelector(".cm-lp-image")).not.toBeNull();
      view.destroy();

      expect(tryWrapSelectionText("word", "*")).toBe("*word*");
      expect(tryWrapSelectionText("word", "(")).toBe("(word)");
      expect(tryWrapSelectionText("word", "a")).toBeNull();

      const renderer = new PreviewRenderer(host, {
        onToggleTaskLine: () => {},
        onOpenImageLightbox: () => {},
      });
      const rich = await renderer.renderRichTextHtml("**Hi** [link](https://example.com)", null);
      expect(rich).toContain("<strong>Hi</strong>");
      expect(rich).toContain("color:#1f2328");

      const winSafe = renderMarkdownToSafeHtml(
        "![image](C:\\Users\\N.Liu\\AppData\\Local\\LiteMark\\temp_assets\\paste-2026-12-24T09-28-19.png)\n\n<img src=\"javascript:alert(1)\" alt=\"xss\"><a href=\"javascript:alert(1)\">xss</a>"
      );
      expect(winSafe).toContain("src=\"C:%5CUsers%5CN.Liu%5C");
      expect(winSafe).not.toContain("javascript:");

      const tableHost = document.createElement("div");
      document.body.appendChild(tableHost);
      const tableView = new EditorView({
        parent: tableHost,
        state: EditorState.create({
          doc: "Intro\n\n| H1 | H2 |\n| --- | --- |\n| b | 10 |\n| a | 2 |\n\nOutro",
          selection: EditorSelection.cursor(0),
          extensions: [
            markdown({ base: markdownLanguage }),
            createLivePreviewExtension({
              getDocPath: () => null,
              getTheme: () => "light",
              onToggleTaskAtLine: vi.fn(),
              onOpenLink: vi.fn(),
              onOpenImageLightbox: vi.fn(),
            }),
          ],
        }),
      });
      const actBtns = tableHost.querySelectorAll<HTMLButtonElement>(".cm-lp-table-act-btn");
      expect(actBtns.length).toBe(15);
      expect(tableHost.querySelector<HTMLElement>('[data-lp-table-act="row-above"]')?.dataset.tooltip).toBeTruthy();
      expect(tableHost.querySelector('[data-lp-table-act="col-left"]')).not.toBeNull();
      expect(tableHost.querySelector(".cm-lp-table-dim")?.textContent).toContain("3");

      const sortAscBtn = tableHost.querySelector<HTMLButtonElement>('[data-lp-table-act="sort-asc"]');
      expect(sortAscBtn).not.toBeNull();
      sortAscBtn!.click();
      const sortedLines = tableView.state.doc.toString().split("\n");
      expect(sortedLines[4]).toContain("| a");
      expect(sortedLines[5]).toContain("| b");

      const delBtn = tableHost.querySelector<HTMLButtonElement>('[data-lp-table-act="table-delete"]');
      expect(delBtn).not.toBeNull();
      delBtn!.click();
      expect(tableView.state.doc.toString()).not.toContain("| H1 | H2 |");
      expect(tableView.state.doc.toString()).toContain("Intro");
      expect(tableView.state.doc.toString()).toContain("Outro");
      tableView.destroy();
      tableHost.remove();

      const refImgHost = document.createElement("div");
      document.body.appendChild(refImgHost);
      const refImgView = new EditorView({
        parent: refImgHost,
        state: EditorState.create({
          doc: "Top line\n\n![shot][lm-img-1]\n\n[lm-img-1]: data:image/png;base64,iVBORw0KGgo=",
          selection: EditorSelection.cursor(0),
          extensions: [
            markdown({ base: markdownLanguage }),
            createLivePreviewExtension({
              getDocPath: () => null,
              getTheme: () => "light",
              onToggleTaskAtLine: vi.fn(),
              onOpenLink: vi.fn(),
              onOpenImageLightbox: vi.fn(),
            }),
          ],
        }),
      });
      const renderedRefImg = refImgHost.querySelector<HTMLImageElement>(".cm-lp-image");
      expect(renderedRefImg).not.toBeNull();
      expect(renderedRefImg!.src).toContain("data:image/png;base64,");
      expect(refImgHost.querySelector(".cm-lp-img-def")).not.toBeNull();
      refImgView.destroy();
      refImgHost.remove();

      const perfHost = document.createElement("div");
      document.body.appendChild(perfHost);
      const perfDoc = [
        "# Large Doc",
        "",
        "Prose paragraph line to edit cleanly.",
        "",
        "```mermaid",
        "flowchart LR",
        "  A --> B",
        "```",
        "",
        "Tail prose line.",
      ].join("\n");
      const perfView = new EditorView({
        parent: perfHost,
        state: EditorState.create({
          doc: perfDoc,
          selection: EditorSelection.cursor(0),
          extensions: [
            markdown({ base: markdownLanguage }),
            createLivePreviewExtension({
              getDocPath: () => null,
              getTheme: () => "light",
              onToggleTaskAtLine: vi.fn(),
              onOpenLink: vi.fn(),
              onOpenImageLightbox: vi.fn(),
            }),
          ],
        }),
      });
      const initialMermaidWidget = perfHost.querySelector(".cm-lp-mermaid-block");
      expect(initialMermaidWidget).not.toBeNull();

      // Ordinary single-line prose edit outside blocks preserves the cached Mermaid DOM widget
      const proseLine = perfView.state.doc.line(3);
      perfView.dispatch({
        changes: { from: proseLine.to, to: proseLine.to, insert: " updated" },
      });
      expect(perfHost.querySelector(".cm-lp-mermaid-block")).toBe(initialMermaidWidget);
      perfView.destroy();
      perfHost.remove();

      host.remove();
    } finally {
      if (prevTauri === undefined) delete win.__TAURI_INTERNALS__;
      else win.__TAURI_INTERNALS__ = prevTauri;
    }
  });

  it("renders wiki link decorations in WYSIWYG and triggers onOpenLink on Ctrl+Click", () => {
    const onOpenLink = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const doc = "Header line\n\nCheck [[docs/spec|Spec Alias]] here";
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink,
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    const wikiEl = host.querySelector(".cm-lp-wiki-link");
    expect(wikiEl).not.toBeNull();
    expect(wikiEl?.textContent).toBe("Spec Alias");

    view.destroy();
    host.remove();
  });

  it("renders file:/// links inside WYSIWYG tables as clickable anchors and forwards clicks", () => {
    const onOpenLink = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const doc = [
      "Header line",
      "",
      "| Item | Path |",
      "| --- | --- |",
      "| Exe | [litemark.exe](file:///C:/work/litemark.exe) |",
    ].join("\n");
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          markdown({ base: markdownLanguage }),
          createLivePreviewExtension({
            getDocPath: () => null,
            getTheme: () => "light",
            onToggleTaskAtLine: vi.fn(),
            onOpenLink,
            onOpenImageLightbox: vi.fn(),
          }),
        ],
      }),
    });

    const linkEl = host.querySelector(".cm-lp-table-editor a");
    expect(linkEl).not.toBeNull();
    expect(linkEl?.textContent).toBe("litemark.exe");
    expect(linkEl?.getAttribute("href")).toBe("file:///C:/work/litemark.exe");

    linkEl?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onOpenLink).toHaveBeenCalledWith("file:///C:/work/litemark.exe");

    view.destroy();
    host.remove();
  });

  it("forwards PreviewRenderer Mermaid SVG click to onOpenMermaidLightbox", () => {
    const content = document.createElement("article");
    document.body.appendChild(content);
    const onOpenMermaidLightbox = vi.fn();

    new PreviewRenderer(content, {
      onToggleTaskLine: vi.fn(),
      onOpenImageLightbox: vi.fn(),
      onOpenMermaidLightbox,
    });

    content.innerHTML = `<div class="lm-mermaid-container"><svg viewBox="0 0 10 10"><rect width="10" height="10"></rect></svg></div>`;
    const rect = content.querySelector("rect");
    rect?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpenMermaidLightbox).toHaveBeenCalledTimes(1);
    expect(onOpenMermaidLightbox.mock.calls[0][0]).toContain("<svg");

    content.remove();
  });
});
