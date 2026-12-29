import { describe, expect, it } from "vitest";
import { matchInlineWikiTrigger } from "../src/editor/editorManager";
import {
  buildNewNotePath,
  formatWikiCompletion,
  parseWikiLinkInner,
  resolveWorkspaceNoteTarget,
  splitLinkTargetAndAnchor,
} from "../src/editor/noteLinks";

describe("noteLinks", () => {
  it("parses standard and aliased wiki links with optional heading anchors", () => {
    expect(parseWikiLinkInner("Design Spec")).toEqual({
      target: "Design Spec",
      alias: "Design Spec",
      anchor: null,
    });
    expect(parseWikiLinkInner("docs/Design Spec|设计规范")).toEqual({
      target: "docs/Design Spec",
      alias: "设计规范",
      anchor: null,
    });
    expect(parseWikiLinkInner("Overview#Install Steps")).toEqual({
      target: "Overview",
      alias: "Overview#Install Steps",
      anchor: "Install Steps",
    });
    expect(parseWikiLinkInner("#Local Heading|Jump")).toEqual({
      target: "",
      alias: "Jump",
      anchor: "Local Heading",
    });
  });

  it("splits markdown note targets and decodes URI anchors", () => {
    expect(splitLinkTargetAndAnchor("./sub/guide.md#%E5%AE%89%E8%A3%85")).toEqual({
      pathPart: "./sub/guide.md",
      anchor: "安装",
    });
    expect(splitLinkTargetAndAnchor("../README.md")).toEqual({
      pathPart: "../README.md",
      anchor: null,
    });
  });

  it("resolves relative paths, suffix paths, and unambiguous wiki stems", () => {
    const candidates = [
      "C:\\notes\\README.md",
      "C:\\notes\\docs\\architecture.md",
      "C:\\notes\\docs\\guide.md",
      "C:\\notes\\archive\\guide.md",
    ];
    expect(
      resolveWorkspaceNoteTarget("../README.md", "C:\\notes\\docs\\guide.md", candidates)
    ).toBe("C:\\notes\\README.md");
    expect(
      resolveWorkspaceNoteTarget("architecture", "C:\\notes\\README.md", candidates)
    ).toBe("C:\\notes\\docs\\architecture.md");
    expect(
      resolveWorkspaceNoteTarget("docs/guide", "C:\\notes\\README.md", candidates)
    ).toBe("C:\\notes\\docs\\guide.md");
    expect(
      resolveWorkspaceNoteTarget("missing-note", "C:\\notes\\README.md", candidates)
    ).toBeNull();
  });

  it("formats [[ completion short names without .md and disambiguates duplicate basenames", () => {
    const root = "C:\\notes";
    const allPaths = [
      "C:\\notes\\README.md",
      "C:\\notes\\docs\\spec.md",
      "C:\\notes\\archive\\spec.md",
    ];
    expect(formatWikiCompletion("C:\\notes\\README.md", root, allPaths)).toBe("README");
    expect(formatWikiCompletion("C:\\notes\\docs\\spec.md", root, allPaths)).toBe("docs/spec");
    expect(formatWikiCompletion("C:\\notes\\archive\\spec.md", root, allPaths)).toBe(
      "archive/spec"
    );
  });

  it("builds sibling new-note paths for missing wiki links", () => {
    expect(
      buildNewNotePath("Meeting Notes", "C:\\notes\\docs\\index.md", "C:\\notes")
    ).toBe("C:/notes/docs/Meeting Notes.md");
    expect(buildNewNotePath("sub/todo.markdown", null, "C:\\notes")).toBe(
      "C:/notes/sub/todo.markdown"
    );
  });

  it("matches inline [[ autocomplete triggers only while unclosed", () => {
    expect(matchInlineWikiTrigger("Refer to [[arch", 15)).toEqual({
      wikiStart: 9,
      query: "arch",
    });
    expect(matchInlineWikiTrigger("Done [[arch]] next", 18)).toBeNull();
    expect(matchInlineWikiTrigger("Open [[", 7)).toEqual({
      wikiStart: 5,
      query: "",
    });
  });
});
