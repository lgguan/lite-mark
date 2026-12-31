import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { search } from "@codemirror/search";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
  invoke: invokeMock,
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

import { renderMarkdownToSafeHtml } from "../src/preview/markdownEngine";
import {
  computeToggleInlineWrap,
  handleSmartEnter,
  setHeadingLevel,
  toggleInlineWrap,
  toggleLinePrefixMode,
} from "../src/editor/markdownCommands";
import {
  escapeTableCellValue,
  insertTableCommand,
  runTableMutation,
  updateTableCellText,
} from "../src/editor/tableCommands";
import { convertClipboardHtmlToMarkdown } from "../src/editor/htmlToMarkdown";
import { createSublimeSearchPanel, openSublimeSearch } from "../src/editor/searchPanel";
import { createLivePreviewExtension } from "../src/editor/livePreview";
import { ScrollSynchronizer } from "../src/preview/scrollSync";
import { SessionController } from "../src/state/sessionController";
import { TabStore } from "../src/state/tabStore";
import {
  defaultSettings,
  matchesKeyboardShortcut,
  toCodeMirrorKey,
} from "../src/state/settingsStore";
import { showSaveConfirmModal } from "../src/ui/confirmModal";
import { sanitizeMermaidSvg } from "../src/ui/tocOutlineController";
import { buildNewNotePath, rewriteNoteLinksInText } from "../src/editor/noteLinks";
import { resolveLocalImageFsPath, resolveMarkdownImageSrc } from "../src/preview/previewRenderer";
import { findMultiLineBlocks } from "../src/editor/livePreview";
import { compareSemver, computeDocStats } from "../src/ui/updateChecker";

function makeView(doc: string, readOnly = false, extraExts: any[] = []): EditorView {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return new EditorView({
    parent: host,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ extensions: [GFM] }),
        EditorState.readOnly.of(readOnly),
        ...extraExts,
      ],
    }),
  });
}

describe("Audit regressions: security, read-only, editor, scroll sync, and hot exit", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    invokeMock.mockReset();
    localStorage.clear();
  });

  it("strips <style> and form controls from untrusted Markdown and rejects UNC file:// links", () => {
    const html = renderMarkdownToSafeHtml(
      `<style>body{display:none!important}</style>\n\n<select id="exp-pdf-theme"><option>x</option></select>\n\n[UNC](file://attacker.com/share/a.exe) [Local](file:///C:/notes/a.md)`
    );
    expect(html).not.toContain("<style");
    expect(html).not.toContain("<select");
    expect(html).not.toContain('href="file://attacker.com');
    expect(html).toContain('href="file:///C:/notes/a.md"');
  });

  it("blocks Markdown shortcuts, Smart Enter, and table mutations when readOnly is enabled", () => {
    const view = makeView("| A | B |\n| --- | --- |\n| 1 | 2 |\n- item", true);
    view.dispatch({ selection: EditorSelection.range(2, 3) });

    expect(toggleInlineWrap(view, "**")).toBe(false);
    expect(setHeadingLevel(view, 2)).toBe(false);
    expect(toggleLinePrefixMode(view, "task")).toBe(false);
    expect(insertTableCommand(view, 2, 2)).toBe(false);
    expect(runTableMutation(view, { type: "add-row", above: false })).toBeNull();

    const end = view.state.doc.length;
    view.dispatch({ selection: EditorSelection.cursor(end) });
    expect(handleSmartEnter(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\n- item");
    view.destroy();
  });

  it("intercepts link clicks inside read-only HtmlBlockWidget without navigating the WebView", () => {
    const onOpenLink = vi.fn();
    const view = makeView("> [!NOTE]\n> [Docs](https://example.com/guide)\n\nTail", true, [
      createLivePreviewExtension({
        getDocPath: () => null,
        getTheme: () => "light",
        onToggleTaskAtLine: () => {},
        onOpenLink,
        onOpenImageLightbox: () => {},
      }),
    ]);

    const link = view.dom.querySelector<HTMLAnchorElement>(".cm-lp-alert-block a");
    expect(link).not.toBeNull();
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    link!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com/guide");
    view.destroy();
  });

  it("escapes consecutive pipes || in table cells without splitting columns", () => {
    expect(escapeTableCellValue("x || y")).toBe("x \\|\\| y");
    const table = "| Expr | Result |\n| --- | --- |\n| a | true |";
    const updated = updateTableCellText(table, 0, 1, 0, "x || y");
    expect(updated).not.toBeNull();
    expect(updated!.tableText).toContain("x \\|\\| y");
    const bodyLine = updated!.tableText.split("\n")[2];
    expect(bodyLine.match(/(?<!\\)\|/g)?.length).toBe(3);
  });

  it("wraps bold text with italic (**word** -> ***word***) instead of unwrapping bold", () => {
    const res = computeToggleInlineWrap("**word**", 2, 6, "*");
    expect(res.insert).toBe("*word*");
    const next = `**word**`.slice(0, res.from) + res.insert + `**word**`.slice(res.to);
    expect(next).toBe("***word***");
  });

  it("preserves <br> hard breaks and LiteMark Preview label checkboxes when pasting HTML", () => {
    const brMd = convertClipboardHtmlToMarkdown("<p>Line 1<br>Line 2</p>");
    expect(brMd).toBe("Line 1\\\nLine 2");

    const taskMd = convertClipboardHtmlToMarkdown(
      '<ul><li><label><input type="checkbox" checked> Done task</label></li><li><label><input type="checkbox"> Todo task</label></li></ul>'
    );
    expect(taskMd).toBe("- [x] Done task\n- [ ] Todo task");
  });

  it("keeps In Selection search scope accurate across growing replacements and does not freeze on non-wrap ^ regex", async () => {
    const view = makeView("foo\nfoo\nfoo\noutside foo", false, [
      search({ top: false, createPanel: createSublimeSearchPanel }),
    ]);
    // Select the first 3 lines ("foo\nfoo\nfoo")
    view.dispatch({ selection: EditorSelection.range(0, 11) });
    openSublimeSearch(view, true);

    const findInput = view.dom.querySelector<HTMLInputElement>('input[name="search"]')!;
    const replaceInput = view.dom.querySelector<HTMLInputElement>('input[name="replace"]')!;
    const btnInSel = view.dom.querySelector<HTMLButtonElement>('[data-flag="in-selection"]')!;
    const btnWrap = view.dom.querySelector<HTMLButtonElement>('[data-flag="wrap"]')!;
    const btnRegex = view.dom.querySelector<HTMLButtonElement>('[data-flag="regexp"]')!;
    const btnReplace = view.dom.querySelector<HTMLButtonElement>('[data-action="replace"]')!;
    const btnFindNext = view.dom.querySelector<HTMLButtonElement>('[data-action="next"]')!;

    findInput.value = "foo";
    findInput.dispatchEvent(new Event("input"));
    replaceInput.value = "LONGER_WORD";
    replaceInput.dispatchEvent(new Event("input"));
    btnInSel.click();

    // Replace all 3 occurrences inside selection one by one via Replace button
    btnFindNext.click();
    btnReplace.click();
    await Promise.resolve();
    btnReplace.click();
    await Promise.resolve();
    btnReplace.click();
    await Promise.resolve();

    expect(view.state.doc.toString()).toBe("LONGER_WORD\nLONGER_WORD\nLONGER_WORD\noutside foo");

    // Non-wrap zero-width regex `^` must advance across lines without freezing at offset 0
    btnInSel.click(); // disable In Selection
    btnWrap.click(); // disable Wrap Around
    btnRegex.click(); // enable Regex
    findInput.value = "^";
    findInput.dispatchEvent(new Event("input"));
    view.dispatch({ selection: EditorSelection.cursor(0) });
    btnFindNext.click();
    expect(view.state.selection.main.from).toBeGreaterThan(0);

    view.destroy();
  });

  it("clamps ScrollSynchronizer at bottom when DPI fractional scrollTop exceeds maxScroll", () => {
    const view = makeView("Line 1\nLine 2\nLine 3\nLine 4\nLine 5");
    const previewPane = document.createElement("div");
    const previewContent = document.createElement("div");
    previewPane.appendChild(previewContent);
    document.body.appendChild(previewPane);

    Object.defineProperty(previewPane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(previewPane, "scrollHeight", { value: 1600, configurable: true });
    Object.defineProperty(view.scrollDOM, "clientHeight", { value: 400, configurable: true });

    previewContent.innerHTML = `<p data-line-start="0">A</p><p data-line-start="4">B</p>`;
    const sync = new ScrollSynchronizer(view, previewPane, previewContent);
    // Simulate Windows 125% DPI fractional scrollTop slightly greater than integer maxScroll (1200)
    previewPane.scrollTop = 1200.4;
    let scrolledToTop = -1;
    Object.defineProperty(view.scrollDOM, "scrollTop", {
      get: () => scrolledToTop,
      set: (v: number) => {
        scrolledToTop = v;
      },
      configurable: true,
    });
    const lineBlockSpy = vi.spyOn(view, "lineBlockAt").mockImplementation((pos) => ({
      from: pos,
      to: pos,
      top: pos * 10,
      bottom: pos * 10 + 20,
      height: 20,
      length: 0,
      type: 0,
      widget: null,
      widgetLineBreaks: 0,
    }) as any);

    sync.syncFromPreview();
    const lastLineStart = view.state.doc.line(5).from;
    expect(lineBlockSpy).toHaveBeenCalledWith(lastLineStart);
    expect(scrolledToTop).toBe(lastLineStart * 10);
    view.destroy();
  });

  it("skips clean disk files in flushAllDrafts and persists merged dirty drafts under new tabId before pruning", async () => {
    const store = new TabStore();
    const cleanState = EditorState.create({ doc: "Clean Disk" });
    const dirtyState = EditorState.create({ doc: "Dirty Edit" });
    store.addTab({
      id: "tab-clean",
      title: "clean.md",
      filePath: "C:\\notes\\clean.md",
      savedContent: "Clean Disk",
      isDirty: false,
      encoding: "UTF-8",
      lineEnding: "LF",
      viewMode: "wysiwyg",
      editorState: cleanState,
      externalModified: false,
      scrollTop: 0,
    });
    store.addTab({
      id: "tab-dirty",
      title: "dirty.md",
      filePath: "C:\\notes\\dirty.md",
      savedContent: "Old Disk",
      isDirty: true,
      encoding: "UTF-8",
      lineEnding: "LF",
      viewMode: "wysiwyg",
      editorState: dirtyState,
      externalModified: false,
      scrollTop: 0,
    });

    const savedCalls: Array<{ cmd: string; args: any }> = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      savedCalls.push({ cmd, args });
      if (cmd === "load_drafts") {
        return [
          {
            tabId: "old-tab-1",
            filePath: "C:\\notes\\a.md",
            title: "a.md",
            content: "Restored Dirty Content",
            encoding: "GBK",
            lineEnding: "CRLF",
            isDirty: true,
            updatedAt: 100,
          },
        ];
      }
      return undefined;
    });

    const settings = { ...defaultSettings(), hotExit: true, restoreLastSession: true };
    const session = new SessionController({
      store,
      getSettings: () => settings,
      getEditor: () => ({ createState: (doc: string) => EditorState.create({ doc }) }) as any,
      getMountedTabId: () => null,
      getPreviewScrollTop: () => 0,
      getTabText: (tab) => tab.editorState.doc.toString(),
      getEditorAppearance: () => ({}) as any,
      openFilePath: async (p) => {
        const tab = {
          id: "new-tab-2",
          title: "a.md",
          filePath: p,
          savedContent: "On Disk",
          isDirty: false,
          encoding: "UTF-8",
          lineEnding: "LF",
          viewMode: "wysiwyg" as const,
          editorState: EditorState.create({ doc: "On Disk" }),
          externalModified: false,
          scrollTop: 0,
        };
        store.addTab(tab);
        return tab;
      },
      createTab: (opts) => {
        const tab = {
          id: opts.id ?? "created",
          title: opts.title ?? "Untitled",
          filePath: opts.filePath ?? null,
          savedContent: opts.savedContent ?? "",
          isDirty: opts.isDirty ?? false,
          encoding: opts.encoding ?? "UTF-8",
          lineEnding: opts.lineEnding ?? "LF",
          viewMode: opts.viewMode ?? "wysiwyg",
          editorState: EditorState.create({ doc: opts.content ?? "" }),
          externalModified: false,
          scrollTop: 0,
        };
        store.addTab(tab);
        return tab;
      },
      activateTab: () => {},
    });

    // 1. flushAllDrafts must skip clean disk-backed tabs
    await session.flushAllDrafts();
    const draftSaves = savedCalls.filter((c) => c.cmd === "save_draft");
    expect(draftSaves.map((c) => c.args.entry.tabId)).toEqual(["tab-dirty"]);

    // 2. Restore merges dirty draft into session-opened tab (new-tab-2) and re-saves under new-tab-2
    store.tabs = [];
    savedCalls.length = 0;
    localStorage.setItem(
      "litemark:session:v1",
      JSON.stringify({
        tabs: [{ filePath: "C:\\notes\\a.md", viewMode: "wysiwyg", scrollTop: 0 }],
        activeFilePath: "C:\\notes\\a.md",
        activeTabId: "old-tab-1",
      })
    );
    await session.restoreSavedTabsAndDrafts();
    const merged = store.findByPath("C:\\notes\\a.md")!;
    expect(merged.id).toBe("new-tab-2");
    expect(merged.isDirty).toBe(true);
    expect(merged.encoding).toBe("GBK");
    expect(merged.lineEnding).toBe("CRLF");
    expect(
      savedCalls.some((c) => c.cmd === "save_draft" && c.args.entry.tabId === "new-tab-2")
    ).toBe(true);
  });

  it("treats Escape on the 3-button save confirmation modal as cancel rather than discard", async () => {
    document.body.innerHTML = `
      <div id="confirm-modal" class="modal-overlay hidden">
        <p id="confirm-modal-msg"></p>
        <button id="btn-confirm-cancel"></button>
        <button id="btn-confirm-discard"></button>
        <button id="btn-confirm-save"></button>
      </div>
    `;
    const promise = showSaveConfirmModal({
      messageText: "Save?",
      saveLabel: "Save & Close",
    });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(promise).resolves.toBe("cancel");
  });

  it("preserves Mermaid v11 <foreignObject> labels while stripping dangerous SVG scripts", () => {
    const mermaidSvg = `<svg viewBox="0 0 120 40"><g><foreignObject width="100" height="30"><div xmlns="http://www.w3.org/1999/xhtml"><span class="nodeLabel">审批通过</span></div></foreignObject><script>alert(1)</script></g></svg>`;
    const safe = sanitizeMermaidSvg(mermaidSvg);
    expect(safe).toContain("审批通过");
    expect(safe.toLowerCase()).toContain("foreignobject");
    expect(safe).not.toContain("<script");
  });

  it("blocks raw HTML SMB/UNC src, position:fixed overlays, and app-shell ID clobbering", () => {
    const html = renderMarkdownToSafeHtml(
      `# Safe Heading\n\n<img src="//attacker.com/share/x.png"><a href="file://attacker.com/a">x</a><div id="confirm-modal" style="position:fixed;inset:0">spoof</div><div id="recent-overlay">spoof2</div>`
    );
    expect(html).not.toContain("//attacker.com");
    expect(html).not.toContain("file://attacker.com");
    expect(html).not.toContain("position:fixed");
    expect(html).not.toContain('id="confirm-modal"');
    expect(html).not.toContain('id="recent-overlay"');
    expect(html).toContain('id="safe-heading"');
  });

  it("rejects path traversal in buildNewNotePath and decodes percent-encoded names", () => {
    expect(
      buildNewNotePath("../../../../Users/Public/pwn", "C:\\notes\\sub\\a.md", "C:\\notes")
    ).toBeNull();
    expect(buildNewNotePath("C:\\Windows\\win.ini", "C:\\notes\\a.md", "C:\\notes")).toBeNull();
    expect(buildNewNotePath("my%20note", "C:\\notes\\a.md", "C:\\notes")).toBe(
      "C:/notes/my note.md"
    );
  });

  it("handles even backslashes before pipe in table cells and Ctrl++ shortcut matching", () => {
    expect(escapeTableCellValue("a\\\\|b")).toBe("a\\\\\\|b");
    expect(escapeTableCellValue("a\\|b")).toBe("a\\|b");
    expect(
      matchesKeyboardShortcut(
        new KeyboardEvent("keydown", { key: "+", ctrlKey: true }),
        "Ctrl++"
      )
    ).toBe(true);
  });

  it("does not leave stray backslashes from <br> in pasted HTML tables or trailing paragraphs", () => {
    const tableMd = convertClipboardHtmlToMarkdown(
      "<table><tr><th>Col</th></tr><tr><td>line1<br>line2</td></tr></table>"
    );
    expect(tableMd).not.toContain("\\");
    const pMd = convertClipboardHtmlToMarkdown("<p>Hello<br></p>");
    expect(pMd).toBe("Hello");
    const liMd = convertClipboardHtmlToMarkdown("<ul><li>Hello<br></li></ul>");
    expect(liMd).toBe("- Hello");
    const protoRel = convertClipboardHtmlToMarkdown('<a href="//evil.com/x">click</a>');
    expect(protoRel).toBe("click");
  });

  it("blocks file: backslash/extra-slash UNC variants and CSS url(//...) / commented position:fixed", () => {
    const html = renderMarkdownToSafeHtml(
      `<img src="file:\\\\10.0.0.1\\share\\x.png"><img src="file:////10.0.0.1/share/x.png"><div style="background:url(//10.0.0.1/x.png);position:/*x*/fixed">box</div>`
    );
    expect(html).not.toContain("10.0.0.1");
    expect(html).not.toMatch(/position\s*:\s*fixed/i);
  });

  it("resolves file:///C:/... and file://localhost/C:/... image URLs even when docPath is set and supports toCodeMirrorKey('Ctrl+Shift++')", () => {
    expect(resolveMarkdownImageSrc("file:///C:/Users/me/a.png", "D:\\docs\\note.md")).toBe(
      "asset://localhost/C%3A%2FUsers%2Fme%2Fa.png"
    );
    expect(resolveMarkdownImageSrc("file://localhost/C:/Users/me/a.png", "D:\\docs\\note.md")).toBe(
      "asset://localhost/C%3A%2FUsers%2Fme%2Fa.png"
    );
    expect(toCodeMirrorKey("Ctrl+Shift++")).toBe("Mod-Shift-+");
  });

  it("skips blockquoted tables, ignores unpaired $$ inside code fences, extracts non-EOF math cleanly, and disables Smart Enter in code blocks", () => {
    const doc = [
      "> | A | B |",
      "> | --- | --- |",
      "> | 1 | 2 |",
      "",
      "```markdown",
      "$$",
      "- item inside code",
      "```",
      "",
      "$$",
      "y = 2",
      "$$",
      "",
      "Trailing paragraph",
    ].join("\n");
    const view = makeView(doc);
    const blocks = findMultiLineBlocks(view.state);
    expect(blocks.some((b) => b.kind === "table")).toBe(false);
    const mathBlocks = blocks.filter((b) => b.kind === "math");
    expect(mathBlocks).toHaveLength(1);
    expect(mathBlocks[0].raw.trim()).toBe("y = 2");

    // Put cursor at end of `- item inside code` inside fenced code block
    const codeLine = view.state.doc.line(7);
    view.dispatch({ selection: EditorSelection.cursor(codeLine.to) });
    expect(handleSmartEnter(view)).toBe(false);
    view.destroy();
  });

  it("supports pinned tab partitioning, detailed doc stats, and semver update comparison (v1.1.0)", () => {
    const store = new TabStore();
    const makeTab = (id: string) => ({
      id,
      title: `${id}.md`,
      filePath: null,
      savedContent: "",
      isDirty: false,
      encoding: "UTF-8",
      lineEnding: "CRLF",
      viewMode: "wysiwyg" as const,
      editorState: EditorState.create({ doc: "" }),
      externalModified: false,
      scrollTop: 0,
    });
    store.addTab(makeTab("a"));
    store.addTab(makeTab("b"));
    store.addTab(makeTab("c"));
    expect(store.togglePinTab("c")).toBe(true);
    expect(store.tabs.map((t) => t.id)).toEqual(["c", "a", "b"]);
    // Cross-partition drag is rejected
    expect(store.reorderTab("c", "b", true)).toBe(false);
    // Same-partition drag succeeds
    expect(store.reorderTab("b", "a", false)).toBe(true);
    expect(store.tabs.map((t) => t.id)).toEqual(["c", "b", "a"]);

    const stats = computeDocStats("你好世界 Hello world\n\n第二段 test123");
    expect(stats.cjkChars).toBe(7);
    expect(stats.latinWords).toBe(3);
    expect(stats.paragraphs).toBe(2);
    expect(stats.lines).toBe(3);
    expect(stats.readMinutes).toBe(1);

    expect(compareSemver("v1.1.0", "1.0.0")).toBeGreaterThan(0);
    expect(compareSemver("1.10.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareSemver("v1.1.0", "1.1.0")).toBe(0);
    expect(compareSemver("1.0.9", "1.1.0")).toBeLessThan(0);
  });

  it("rewrites Wiki and relative Markdown links on note rename while skipping code fences (v1.2.0)", () => {
    const src = [
      "See [[spec|Design]] and [[spec#goals]]",
      "And [doc](./spec.md#s1) plus [remote](https://example.com/spec.md)",
      "```markdown",
      "[[spec]] [code](./spec.md)",
      "```",
    ].join("\n");
    const { nextText, count } = rewriteNoteLinksInText(
      src,
      "C:\\ws\\docs\\spec.md",
      "C:\\ws\\docs\\design.md",
      "C:\\ws"
    );
    expect(count).toBe(3);
    expect(nextText).toContain("[[design|Design]]");
    expect(nextText).toContain("[[design#goals]]");
    expect(nextText).toContain("[doc](./design.md#s1)");
    expect(nextText).toContain("https://example.com/spec.md");
    expect(nextText).toContain("```markdown\n[[spec]] [code](./spec.md)\n```");

    expect(resolveLocalImageFsPath("./assets/shot.png", "C:\\ws\\docs\\a.md")).toBe(
      "C:\\ws\\docs\\assets\\shot.png"
    );
    expect(resolveLocalImageFsPath("https://example.com/a.png", "C:\\ws\\docs\\a.md")).toBeNull();
  });
});
