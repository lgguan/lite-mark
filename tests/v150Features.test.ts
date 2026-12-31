import { selectNextOccurrence } from "@codemirror/search";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import scoopManifest from "../bucket/litemark.json";
import { formatSmartUrlPaste } from "../src/editor/editorManager";
import { parseInlineHtmlImgTag } from "../src/editor/imageResize";
import { handleSmartEnter } from "../src/editor/markdownCommands";
import { formatMarkdownDocument } from "../src/editor/markdownFormat";
import { extractTagsFromMarkdown, rewriteNoteLinksInText } from "../src/editor/noteLinks";
import { computeDragSectionChange } from "../src/editor/sectionMove";
import { renderMarkdownToSafeHtml } from "../src/preview/markdownEngine";
import { isLocalImageSafeToTrash } from "../src/ui/contextMenuBuilder";
import { computeHeadingBreadcrumbTrail } from "../src/ui/tocOutlineController";
import { APP_VERSION } from "../src/ui/updateChecker";

describe("v1.5.0 Smart Paste URL", () => {
  it("wraps selected text with pasted http/https URLs and skips invalid or already-linked selections", () => {
    expect(formatSmartUrlPaste("LiteMark", "https://github.com/lgguan/lite-mark")).toBe(
      "[LiteMark](https://github.com/lgguan/lite-mark)"
    );
    expect(formatSmartUrlPaste("Wiki", "https://en.wikipedia.org/wiki/Markdown_(markup)")).toBe(
      "[Wiki](<https://en.wikipedia.org/wiki/Markdown_(markup)>)"
    );
    expect(formatSmartUrlPaste("https://example.com", "https://other.com")).toBeNull();
    expect(formatSmartUrlPaste("[already](https://a.com)", "https://b.com")).toBeNull();
    expect(formatSmartUrlPaste("multi\nline", "https://example.com")).toBeNull();
    expect(formatSmartUrlPaste("LiteMark", "not a url")).toBeNull();
  });

  it("supports multi-cursor selection via selectNextOccurrence when allowMultipleSelections is enabled", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      state: EditorState.create({
        doc: "foo bar foo baz foo",
        selection: EditorSelection.cursor(1),
        extensions: [EditorState.allowMultipleSelections.of(true)],
      }),
      parent: host,
    });
    try {
      expect(selectNextOccurrence(view)).toBe(true);
      expect(view.state.selection.ranges.length).toBe(1);
      expect(selectNextOccurrence(view)).toBe(true);
      expect(view.state.selection.ranges.length).toBe(2);
    } finally {
      view.destroy();
      host.remove();
    }
  });
});

describe("v1.5.0 Smart Ordered List Renumbering", () => {
  it("auto-renumbers subsequent sibling items on Enter while preserving nested children", () => {
    const doc = [
      "1. First",
      "   - nested bullet",
      "2. Second",
      "3. Third",
      "",
      "1. Separate list",
    ].join("\n");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor("1. First".length),
      }),
      parent: host,
    });
    try {
      const handled = handleSmartEnter(view);
      expect(handled).toBe(true);
      expect(view.state.doc.toString()).toBe(
        [
          "1. First",
          "2. ",
          "   - nested bullet",
          "3. Second",
          "4. Third",
          "",
          "1. Separate list",
        ].join("\n")
      );
    } finally {
      view.destroy();
      host.remove();
    }
  });

  it("normalizes out-of-order numbered lists during Format Document", () => {
    const input = [
      "1. Alpha",
      "1. Beta",
      "   1. Sub A",
      "   9. Sub B",
      "7. Gamma",
    ].join("\n");
    expect(formatMarkdownDocument(input)).toBe(
      [
        "1. Alpha",
        "2. Beta",
        "   1. Sub A",
        "   2. Sub B",
        "3. Gamma",
      ].join("\n") + "\n"
    );
  });
});

describe("v1.5.0 Scoop Bucket Manifest", () => {
  it("contains valid JSON with bin shims, data persistence, .reg hooks, and checkver/autoupdate", () => {
    expect(scoopManifest.version).toBe("1.5.1");
    expect(scoopManifest.bin).toEqual(["litemark.exe", "lm.exe"]);
    expect(scoopManifest.persist).toBe("data");
    expect(scoopManifest.architecture["64bit"].url).toContain("LiteMark_1.5.1_x64-portable.zip");
    expect(scoopManifest.post_install.join("\n")).toContain("install-context.reg");
    expect(scoopManifest.post_install.join("\n")).not.toContain("reg.exe import");
    expect(scoopManifest.notes.join("\n")).toContain("uninstall-context.reg");
    expect(scoopManifest.checkver.github).toBe("https://github.com/lgguan/lite-mark");
    expect(scoopManifest.autoupdate.architecture["64bit"].url).toContain("$version");
  });
});

describe("v1.5.0 Outline Drag Reorder & Sticky Heading Breadcrumb", () => {
  it("moves an entire section with subsections before or after another heading and blocks dropping into self", () => {
    const doc = [
      "# Title",
      "",
      "## Alpha",
      "A body",
      "### Alpha Sub",
      "A sub body",
      "",
      "## Beta",
      "B body",
      "",
      "## Gamma",
      "G body",
    ].join("\n");

    // Drag "## Gamma" (line 11) before "## Alpha" (line 3)
    const moveBefore = computeDragSectionChange(doc, 11, 3, "before");
    expect(moveBefore).not.toBeNull();
    expect(moveBefore!.insert.indexOf("## Gamma")).toBeLessThan(
      moveBefore!.insert.indexOf("## Alpha")
    );
    expect(moveBefore!.insert.indexOf("### Alpha Sub")).toBeGreaterThan(
      moveBefore!.insert.indexOf("## Alpha")
    );

    // Drag "## Alpha" (line 3) after "## Gamma" (line 11)
    const moveAfter = computeDragSectionChange(doc, 3, 11, "after");
    expect(moveAfter).not.toBeNull();
    expect(moveAfter!.insert.indexOf("## Alpha")).toBeGreaterThan(
      moveAfter!.insert.indexOf("## Gamma")
    );
    expect(moveAfter!.insert.indexOf("### Alpha Sub")).toBeGreaterThan(
      moveAfter!.insert.indexOf("## Alpha")
    );

    // Dropping "## Alpha" (line 3) onto its own child "### Alpha Sub" (line 5) must be rejected
    expect(computeDragSectionChange(doc, 3, 5, "after")).toBeNull();
  });

  it("computes the active ancestor heading trail for the sticky breadcrumb bar", () => {
    const headings = [
      { id: "t", text: "Title", level: 1, line: 1 },
      { id: "a", text: "Alpha", level: 2, line: 3 },
      { id: "a1", text: "Alpha Sub", level: 3, line: 5 },
      { id: "b", text: "Beta", level: 2, line: 8 },
    ];
    expect(computeHeadingBreadcrumbTrail(headings, 6).map((h) => h.text)).toEqual([
      "Title",
      "Alpha",
      "Alpha Sub",
    ]);
    expect(computeHeadingBreadcrumbTrail(headings, 9).map((h) => h.text)).toEqual([
      "Title",
      "Beta",
    ]);
  });
});

describe("Post-v1.0 Audit Regressions", () => {
  it("blocks path traversal in isLocalImageSafeToTrash and keeps APP_VERSION in sync", () => {
    expect(isLocalImageSafeToTrash("C:/notes/assets/ok.png", "C:/notes/a.md", "C:/notes")).toBe(true);
    expect(isLocalImageSafeToTrash("C:/notes/../secret.png", "C:/notes/a.md", "C:/notes")).toBe(false);
    expect(
      isLocalImageSafeToTrash("C:/tmp/litemark/temp_assets/../../secret.png", "C:/notes/a.md", "C:/notes")
    ).toBe(false);
    expect(APP_VERSION).toBe(scoopManifest.version);
  });

  it("keeps #tags consistent with Rust without breaking emphasis or leading horizontal rules", () => {
    const html = renderMarkdownToSafeHtml("**hello #world** and #release.");
    expect(html).toContain("<strong>");
    expect(html).toContain('<span class="lm-inline-tag">#world</span></strong>');
    expect(html).toContain('<span class="lm-inline-tag">#release</span>.');

    const tags = extractTagsFromMarkdown("---\n#todo item and ``#ignored`` #release.");
    expect(tags.map((t) => t.tag)).toEqual(["todo", "release"]);
  });

  it("rewrites renamed note links only for matching directory and skips inline code", () => {
    const content = [
      "[A](docs/a/notes.md \"Spec\")",
      "[B](docs/b/notes.md)",
      "`[Code](docs/a/notes.md)`",
    ].join("\n");
    const res = rewriteNoteLinksInText(
      content,
      "C:/ws/docs/a/notes.md",
      "C:/ws/docs/a/arch.md",
      "C:/ws",
      "C:/ws/index.md"
    );
    expect(res.count).toBe(1);
    expect(res.nextText).toContain('[A](docs/a/arch.md "Spec")');
    expect(res.nextText).toContain("[B](docs/b/notes.md)");
    expect(res.nextText).toContain("`[Code](docs/a/notes.md)`");
  });

  it("parses exact HTML img attributes without matching data-src or width inside alt", () => {
    const parsed = parseInlineHtmlImgTag(
      '<img data-src="wrong.png" src="real.png" alt="width=99%" width="50%" />'
    );
    expect(parsed).toEqual({ src: "real.png", alt: "width=99%", width: "50%" });
  });

  it("handles Round-2 edge cases: [text](#anchor) not a tag, root rename doesn't touch subdir note, UNC trash guard, drag preserves hard breaks & EOF newline", () => {
    expect(extractTagsFromMarkdown("- [Install](#install) and (#realtag)").map((t) => t.tag)).toEqual([
      "realtag",
    ]);

    const subRes = rewriteNoteLinksInText(
      "[Sub](note.md)",
      "C:/ws/note.md",
      "C:/ws/note-new.md",
      "C:/ws",
      "C:/ws/sub/a.md"
    );
    expect(subRes.count).toBe(0);
    expect(subRes.nextText).toBe("[Sub](note.md)");

    expect(
      isLocalImageSafeToTrash("\\\\server\\share\\..\\other\\a.png", "C:/ws/a.md", "C:/ws")
    ).toBe(false);

    const dragRes = computeDragSectionChange("# A\nline1  \n\n# B\nbody B\n", 4, 1, "before");
    expect(dragRes).not.toBeNull();
    expect(dragRes!.insert).toContain("line1  ");
    expect(dragRes!.insert.endsWith("\n")).toBe(true);
  });
});
