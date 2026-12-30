import { describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { SearchQuery } from "@codemirror/search";
import { EditorManager } from "../src/editor/editorManager";
import { applyPreserveCase, countSearchMatches } from "../src/editor/searchPanel";
import { buildDefaultShortcuts } from "../src/state/settingsStore";

describe("v1.0.0 desktop polish (read-only & selection stats)", () => {
  it("blocks edits in read-only mode and restores editing when unlocked", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const appearance = {
      theme: "light" as const,
      fontSize: 14,
      lineWrapping: true,
      shortcuts: buildDefaultShortcuts(),
      livePreview: false,
      docPath: null,
      readOnly: true,
    };

    const editor = new EditorManager(host, "- [ ] Task item\nSecond line", appearance, {
      onDocChanged: () => {},
      onCursorChanged: () => {},
      onPasteImage: () => {},
      onFloatingToolbarRequest: () => {},
    });

    expect(editor.view.state.readOnly).toBe(true);
    editor.insertPlainText("SHOULD_NOT_INSERT");
    expect(editor.view.state.doc.toString()).toBe("- [ ] Task item\nSecond line");

    editor.toggleTaskAtLine(0, true);
    expect(editor.view.state.doc.toString()).toBe("- [ ] Task item\nSecond line");

    // Unlock read-only mode
    editor.applyAppearance({ ...appearance, readOnly: false });
    expect(editor.view.state.readOnly).toBe(false);

    editor.toggleTaskAtLine(0, true);
    expect(editor.view.state.doc.toString()).toBe("- [x] Task item\nSecond line");

    editor.view.dispatch({ selection: EditorSelection.cursor(editor.view.state.doc.length) });
    editor.insertPlainText("!");
    expect(editor.view.state.doc.toString()).toBe("- [x] Task item\nSecond line!");

    editor.view.destroy();
    document.body.removeChild(host);
  });

  it("reports single-line and multi-line selection character and line counts via onCursorChanged", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onCursorChanged = vi.fn();

    const editor = new EditorManager(
      host,
      "Hello world\nSecond line\nThird",
      {
        theme: "light",
        fontSize: 14,
        lineWrapping: true,
        shortcuts: buildDefaultShortcuts(),
        livePreview: false,
        docPath: null,
        readOnly: false,
      },
      {
        onDocChanged: () => {},
        onCursorChanged,
        onPasteImage: () => {},
        onFloatingToolbarRequest: () => {},
      }
    );

    // Select "Hello" (5 chars, 1 line)
    editor.view.dispatch({ selection: EditorSelection.range(0, 5) });
    expect(onCursorChanged).toHaveBeenLastCalledWith(1, 6, 5, 1);

    // Select across 2 lines ("Hello world\nSec" = 15 chars, 2 lines)
    editor.view.dispatch({ selection: EditorSelection.range(0, 15) });
    expect(onCursorChanged).toHaveBeenLastCalledWith(2, 4, 15, 2);

    // Collapse cursor -> 0 selected chars/lines
    editor.view.dispatch({ selection: EditorSelection.cursor(0) });
    expect(onCursorChanged).toHaveBeenLastCalledWith(1, 1, 0, 0);

    editor.view.destroy();
    document.body.removeChild(host);
  });

  it("counts search matches accurately across plain, case-sensitive, and invalid regex queries", () => {
    const state = EditorState.create({
      doc: "alpha Beta alpha ALPHA",
      selection: EditorSelection.range(11, 16),
    });

    const qInsensitive = new SearchQuery({ search: "alpha" });
    expect(countSearchMatches(state, qInsensitive)).toEqual({
      total: 3,
      current: 2,
      capped: false,
      invalid: false,
    });

    const stateOnSecond = EditorState.create({
      doc: "alpha Beta alpha ALPHA",
      selection: EditorSelection.range(11, 16),
    });
    const qExact = new SearchQuery({ search: "alpha", caseSensitive: true });
    expect(countSearchMatches(stateOnSecond, qExact)).toEqual({
      total: 2,
      current: 2,
      capped: false,
      invalid: false,
    });

    const qBadRegex = new SearchQuery({ search: "[unclosed", regexp: true });
    expect(countSearchMatches(state, qBadRegex).invalid).toBe(true);

    // In-selection scoped query via SearchQuery.test
    const qScoped = new SearchQuery({
      search: "alpha",
      test: (_m, _s, from, to) => from >= 10 && to <= 18,
    });
    expect(countSearchMatches(state, qScoped).total).toBe(1);

    // Sublime Preserve Case rules
    expect(applyPreserveCase("FEATURE", "item")).toBe("ITEM");
    expect(applyPreserveCase("feature", "ITEM")).toBe("item");
    expect(applyPreserveCase("Feature", "item")).toBe("Item");
  });

  it("keeps WYSIWYG rendered without revealing raw markdown when cursor is inside read-only tab", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const editor = new EditorManager(
      host,
      "# Heading\n\nSome **bold** text",
      {
        theme: "light",
        fontSize: 15,
        lineWrapping: true,
        shortcuts: buildDefaultShortcuts(),
        livePreview: true,
        docPath: null,
        readOnly: true,
      },
      {
        onDocChanged: () => {},
        onCursorChanged: () => {},
        onPasteImage: () => {},
        onFloatingToolbarRequest: () => {},
      }
    );

    // Move cursor directly onto "# Heading" and inside "**bold**"
    editor.view.dispatch({ selection: EditorSelection.cursor(2) });
    expect(host.textContent).not.toContain("# Heading");

    editor.view.dispatch({ selection: EditorSelection.cursor(18) });
    expect(host.textContent).not.toContain("**bold**");
    expect(host.textContent).toContain("bold");

    editor.view.destroy();
    document.body.removeChild(host);
  });
});
