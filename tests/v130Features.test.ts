import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  formatImageWithWidth,
  parseInlineHtmlImgTag,
  rewriteImageWidthInDoc,
} from "../src/editor/imageResize";
import { computeMarkdownFoldRange } from "../src/editor/markdownFold";
import { renderTemplateContent } from "../src/utils/templates";

describe("v1.3.0 Heading & Code Block Folding", () => {
  it("folds ATX heading until next same-or-higher level heading and ignores # inside fences", () => {
    const docText = [
      "# Section 1",
      "Intro line",
      "## Sub 1.1",
      "```bash",
      "# comment inside code fence",
      "echo hi",
      "```",
      "",
      "# Section 2",
      "Tail",
    ].join("\n");
    const state = EditorState.create({ doc: docText });

    const h1 = state.doc.line(1);
    const range1 = computeMarkdownFoldRange(state, h1.from, h1.to);
    expect(range1).not.toBeNull();
    // Should stop at closing ``` (line 7), trimming blank line 8 before # Section 2
    expect(range1).toEqual({ from: h1.to, to: state.doc.line(7).to });

    const h2 = state.doc.line(3);
    const range2 = computeMarkdownFoldRange(state, h2.from, h2.to);
    expect(range2).toEqual({ from: h2.to, to: state.doc.line(7).to });

    // # comment inside code fence must NOT fold
    const commentLine = state.doc.line(5);
    expect(computeMarkdownFoldRange(state, commentLine.from, commentLine.to)).toBeNull();

    // Fenced code block itself must fold from line 4 to line 7
    const fenceLine = state.doc.line(4);
    expect(computeMarkdownFoldRange(state, fenceLine.from, fenceLine.to)).toEqual({
      from: fenceLine.to,
      to: state.doc.line(7).to,
    });
  });
});

describe("v1.3.0 Local Markdown Templates", () => {
  it("expands date, time, datetime, and title placeholders", () => {
    const fixedNow = new Date(2026, 11, 31, 9, 5, 0);
    const rendered = renderTemplateContent(
      "# {{title}}\nDate: {{date}}\nTime: {{ time }}\nFull: {{datetime}}\nKeep: {{other}}",
      "周报.md",
      fixedNow
    );
    expect(rendered).toBe(
      "# 周报\nDate: 2026-12-31\nTime: 09:05\nFull: 2026-12-31 09:05\nKeep: {{other}}"
    );
  });
});

describe("v1.3.0 Image Quick Resize", () => {
  it("parses inline HTML <img> tags and round-trips width percent <-> Markdown", () => {
    expect(parseInlineHtmlImgTag('<img src="assets/a.png" alt="Demo" width="50%" />')).toEqual({
      src: "assets/a.png",
      alt: "Demo",
      width: "50%",
    });
    expect(formatImageWithWidth("assets/a.png", "Demo", 50)).toBe(
      '<img src="assets/a.png" alt="Demo" width="50%" />'
    );
    expect(formatImageWithWidth("assets/my pic.png", "Demo", 100)).toBe(
      "![Demo](<assets/my pic.png>)"
    );
  });

  it("rewrites the exact image occurrence using hintOffset and skips fenced code blocks", () => {
    const doc = [
      "```md",
      "![code](assets/pic.png)",
      "```",
      "First: ![first](assets/pic.png)",
      "Second: ![second](assets/pic.png)",
    ].join("\n");

    const firstEdit = rewriteImageWidthInDoc(doc, "assets/pic.png", 50);
    expect(firstEdit).not.toBeNull();
    expect(doc.slice(firstEdit!.from, firstEdit!.to)).toBe("![first](assets/pic.png)");
    expect(firstEdit!.insert).toBe('<img src="assets/pic.png" alt="first" width="50%" />');

    const secondOffset = doc.indexOf("![second]");
    const secondEdit = rewriteImageWidthInDoc(doc, "assets/pic.png", 25, secondOffset);
    expect(secondEdit).not.toBeNull();
    expect(doc.slice(secondEdit!.from, secondEdit!.to)).toBe("![second](assets/pic.png)");
    expect(secondEdit!.insert).toBe('<img src="assets/pic.png" alt="second" width="25%" />');

    // Resetting an HTML <img> back to 100% restores clean Markdown
    const resizedDoc = `${doc.slice(0, secondEdit!.from)}${secondEdit!.insert}${doc.slice(secondEdit!.to)}`;
    const resetEdit = rewriteImageWidthInDoc(resizedDoc, "assets/pic.png", 100, secondOffset);
    expect(resetEdit).not.toBeNull();
    expect(resetEdit!.insert).toBe("![second](assets/pic.png)");
  });
});
