// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";

const { invokeMock, confirmMock, messageMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  confirmMock: vi.fn(),
  messageMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: confirmMock,
  message: messageMock,
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

import { TabStore } from "../src/state/tabStore";
import { findInlineExtMatches } from "../src/editor/livePreview";
import { renderMarkdownToSafeHtml } from "../src/preview/markdownEngine";
import { ContextMenuController } from "../src/ui/contextMenu";
import { NoteNavigationController } from "../src/ui/noteNavigation";
import { TabBarController } from "../src/ui/tabBarController";

describe("v1.2.0 End-to-End UI Flows (Tags Panel, Rename Link Sync, Pinned TabBar)", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = indexHtml;
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    confirmMock.mockReset();
    messageMock.mockReset();
    // jsdom lacks scrollIntoView
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("displays live #tags from open/unsaved tabs and disk workspace, expands hits on click, and toggles collapse", async () => {
    const store = new TabStore();
    const docText = "# Heading\nWorking on #架构 and #todo today\n```\n#ignored_code\n```\nColor #ff00aa";
    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    const view = new EditorView({
      parent: editorHost,
      state: EditorState.create({ doc: docText }),
    });

    const tab = {
      id: "tab-1",
      title: "draft.md",
      filePath: "C:\\ws\\draft.md",
      savedContent: "",
      isDirty: true,
      encoding: "UTF-8",
      lineEnding: "CRLF",
      viewMode: "wysiwyg" as const,
      editorState: view.state,
      externalModified: false,
      scrollTop: 0,
    };
    store.addTab(tab);

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "find_workspace_tags") {
        return [
          {
            tag: "release",
            count: 1,
            hits: [
              {
                path: "C:\\ws\\notes.md",
                relPath: "notes.md",
                line: 4,
                snippet: "Plan #release v1.2",
              },
            ],
          },
        ];
      }
      return [];
    });

    const openedTargets: Array<{ path: string; line?: number | null }> = [];
    const nav = new NoteNavigationController({
      store,
      getEditor: () => ({ view, jumpToLine: vi.fn() }) as any,
      getPreview: () => ({}) as any,
      getMountedTabId: () => tab.id,
      getWorkspaceDir: () => "C:\\ws",
      getCurrentCursorLine: () => 1,
      getCurrentHeadings: () => [],
      getTabText: () => view.state.doc.toString(),
      getDefaults: () => ({ encoding: "UTF-8", lineEnding: "CRLF" }),
      isTocVisible: () => true,
      openFilePath: async (path, opts) => {
        openedTargets.push({ path, line: opts?.line });
        return null;
      },
      activateTab: vi.fn(),
      refreshWorkspacePath: vi.fn(),
      scheduleDraftSave: vi.fn(),
      onTabsDirtyChanged: vi.fn(),
    });
    nav.bindEvents();
    nav.scheduleTagsRefresh(true);

    // Wait for async refresh timer (0ms) + microtasks
    await new Promise((r) => setTimeout(r, 25));

    const tagsList = document.getElementById("tags-list")!;
    const tagsCount = document.getElementById("tags-count")!;
    expect(tagsList.classList.contains("hidden")).toBe(false);
    expect(tagsCount.textContent).toBe("3"); // 架构, todo, release

    const chips = Array.from(tagsList.querySelectorAll<HTMLButtonElement>(".tag-chip"));
    expect(chips.map((c) => c.textContent)).toEqual(
      expect.arrayContaining(["#架构 (1)", "#todo (1)", "#release (1)"])
    );

    // Click #release chip -> reveals hit -> click hit opens file at line 4
    const releaseChip = chips.find((c) => c.textContent?.startsWith("#release"))!;
    releaseChip.click();
    const hitBtn = tagsList.querySelector<HTMLButtonElement>(".tag-hits-list .backlinks-item");
    expect(hitBtn).not.toBeNull();
    hitBtn!.click();
    expect(openedTargets).toEqual([{ path: "C:\\ws\\notes.md", line: 4 }]);

    // Toggle collapse hides #tags-list cleanly
    document.getElementById("btn-tags-toggle")!.click();
    expect(tagsList.classList.contains("hidden")).toBe(true);
    view.destroy();
  });

  it("prompts and rewrites links across BOTH unsaved open tabs and closed workspace files on note rename", async () => {
    const store = new TabStore();
    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    const initialDoc = "See [[spec|Design Spec]] and [guide](./spec.md#goals)";
    const view = new EditorView({
      parent: editorHost,
      state: EditorState.create({ doc: initialDoc }),
    });

    const tabIndex = {
      id: "tab-index",
      title: "index.md",
      filePath: "C:\\ws\\index.md",
      savedContent: "",
      isDirty: true,
      encoding: "UTF-8",
      lineEnding: "CRLF",
      viewMode: "wysiwyg" as const,
      editorState: view.state,
      externalModified: false,
      scrollTop: 0,
    };
    store.addTab(tabIndex);

    confirmMock.mockResolvedValue(true);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "find_workspace_backlinks") {
        return [
          {
            path: "C:\\ws\\closed.md",
            relPath: "closed.md",
            line: 2,
            snippet: "Link [[spec]]",
          },
        ];
      }
      if (cmd === "rewrite_workspace_note_links") {
        return { filesModified: 1, replacements: 1, modifiedPaths: ["C:\\ws\\closed.md"] };
      }
      return [];
    });

    const nav = new NoteNavigationController({
      store,
      getEditor: () => ({ view, jumpToLine: vi.fn() }) as any,
      getPreview: () => ({}) as any,
      getMountedTabId: () => tabIndex.id,
      getWorkspaceDir: () => "C:\\ws",
      getCurrentCursorLine: () => 1,
      getCurrentHeadings: () => [],
      getTabText: () => view.state.doc.toString(),
      getDefaults: () => ({ encoding: "UTF-8", lineEnding: "CRLF" }),
      isTocVisible: () => true,
      openFilePath: async () => null,
      activateTab: vi.fn(),
      refreshWorkspacePath: vi.fn(),
      scheduleDraftSave: vi.fn(),
      onTabsDirtyChanged: vi.fn(),
    });

    await nav.promptAndRewriteRenamedNoteLinks("C:\\ws\\spec.md", "C:\\ws\\design.md");

    // Confirm prompted with 3 total links across 2 files (2 in open tab + 1 in closed disk file)
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe(
      "See [[design|Design Spec]] and [guide](./design.md#goals)"
    );
    expect(invokeMock).toHaveBeenCalledWith(
      "rewrite_workspace_note_links",
      expect.objectContaining({
        rootPath: "C:\\ws",
        oldPath: "C:\\ws\\spec.md",
        newPath: "C:\\ws\\design.md",
      })
    );
    expect(messageMock).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it("renders pinned tabs in #pinned-tabs-container outside the scrollable #tabs-container", () => {
    const store = new TabStore();
    const makeTab = (id: string, pinned = false) => ({
      id,
      title: `${id}.md`,
      filePath: `C:\\ws\\${id}.md`,
      savedContent: "",
      isDirty: false,
      encoding: "UTF-8",
      lineEnding: "CRLF",
      viewMode: "wysiwyg" as const,
      editorState: EditorState.create({ doc: "" }),
      externalModified: false,
      pinned,
      scrollTop: 0,
    });
    store.addTab(makeTab("pinned-1", true));
    store.addTab(makeTab("normal-1", false));

    const tabBar = new TabBarController({
      store,
      contextMenu: new ContextMenuController(),
      getCloseShortcut: () => "Ctrl+W",
      getRenamingTabId: () => null,
      clearRenamingTabId: vi.fn(),
      getWorkspaceDir: () => "C:\\ws",
      getRelativePath: (p) => p,
      onActivateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onCloseMultipleTabs: vi.fn(),
      onStartRename: vi.fn(),
      onCommitRename: vi.fn(),
      onRevealInExplorer: vi.fn(),
      onTrashPath: vi.fn(),
      onTabsChanged: vi.fn(),
    });
    tabBar.render();

    const pinnedBox = document.getElementById("pinned-tabs-container")!;
    const normalBox = document.getElementById("tabs-container")!;
    expect(pinnedBox.querySelectorAll(".tab-item.is-pinned").length).toBe(1);
    expect(pinnedBox.querySelector(".tab-close")).toBeNull();
    expect(pinnedBox.querySelector(".tab-pin-icon")).not.toBeNull();
    expect(normalBox.querySelectorAll(".tab-item").length).toBe(1);
    expect(normalBox.querySelector(".tab-close")).not.toBeNull();
  });

  it("renders inline #tags as consistent pills in both Preview and WYSIWYG while ignoring headings and hex colors", () => {
    const html = renderMarkdownToSafeHtml("# Heading\nNote #架构 #project/v1 color #ff00aa `#code`");
    expect(html).toContain('<span class="lm-inline-tag">#架构</span>');
    expect(html).toContain('<span class="lm-inline-tag">#project/v1</span>');
    expect(html).not.toContain('class="lm-inline-tag">#ff00aa');
    expect(html).not.toContain('class="lm-inline-tag">#code');

    const matches = findInlineExtMatches("Note #架构 #project/v1 color #ff00aa", 0, []);
    expect(matches.filter((m) => m.kind === "tag").map((m) => m.inner)).toEqual([
      "架构",
      "project/v1",
    ]);
  });
});
