import { describe, expect, it } from "vitest";
import {
  generateStaticMarkdownToc,
  renderMarkdownToSafeHtml,
} from "../src/preview/markdownEngine";

describe("markdownEngine", () => {
  it("renders CommonMark, GFM tables, task lists, footnotes, mark, sub/sup, and emoji", () => {
    const md = [
      "# Hello 世界",
      "",
      "==highlighted== and ~~deleted~~ and H~2~O and x^2^ :rocket:",
      "",
      "- [ ] todo",
      "- [x] done",
      "",
      "| A | B |",
      "| :--- | ---: |",
      "| 1 | 2 |",
      "",
      "Footnote ref[^1]",
      "",
      "[^1]: Footnote body",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain("<h1");
    expect(html).toContain("<mark>highlighted</mark>");
    expect(html).toContain("<s>deleted</s>");
    expect(html).toContain("<sub>2</sub>");
    expect(html).toContain("<sup>2</sup>");
    expect(html).toContain("🚀");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<table ");
    expect(html).toContain("Footnote body");
    expect(html).toContain("data-line-start=");
  });

  it("renders GitHub Alerts, YAML Front Matter, KaTeX math, and Mermaid container", () => {
    const md = [
      "---",
      "title: 测试文档",
      "author: LiteMark",
      "---",
      "",
      "> [!WARNING]",
      "> Beware of edge cases.",
      "",
      "Inline math $E=mc^2$",
      "",
      "```mermaid",
      "flowchart TD",
      "  A --> B",
      "```",
    ].join("\n");

    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain("lm-frontmatter");
    expect(html).toContain("测试文档");
    expect(html).toContain("markdown-alert-warning");
    expect(html).toContain("Warning");
    expect(html).toContain("katex");
    expect(html).toContain("lm-mermaid-container");
    expect(html).toContain("data-mermaid=");
  });

  it("sanitizes dangerous XSS HTML while preserving safe GitHub HTML tags", () => {
    const md = `<script>alert(1)</script>\n<img src="x" onerror="alert(2)">\n<details><summary>More</summary><kbd>Ctrl+S</kbd></details>`;
    const html = renderMarkdownToSafeHtml(md);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).toContain("<details>");
    expect(html).toContain("<kbd>Ctrl+S</kbd>");
  });

  it("renders [TOC] / [[TOC]] into clickable anchor nav and generates static markdown TOC", () => {
    const md = "[TOC]\n\n# 概述\n\n## 安装步骤\n";
    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain('<nav class="lm-toc"');
    expect(html).toContain('href="#概述"');
    expect(html).toContain('href="#安装步骤"');

    const staticToc = generateStaticMarkdownToc(md);
    expect(staticToc).toContain("- [概述](#概述)");
    expect(staticToc).toContain("  - [安装步骤](#安装步骤)");
  });

  it("preserves emoji and inline math in [TOC] headings", () => {
    const md = "[TOC]\n\n# :rocket: Launch $E=mc^2$\n";
    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain("🚀 Launch E=mc^2");

    const staticToc = generateStaticMarkdownToc(md);
    expect(staticToc).toContain("🚀 Launch E=mc^2");
  });

  it("renders [[Wiki]] links with alias and heading anchors safely", () => {
    const md = "See [[Design Spec|设计规范]] and [[docs/guide#安装]]";
    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain('class="lm-wiki-link"');
    expect(html).toContain('data-wiki-target="Design Spec"');
    expect(html).toContain(">设计规范</a>");
    expect(html).toContain('data-wiki-target="docs/guide#安装"');
  });

  it("renders file:/// links inside tables without blocking local file URLs", () => {
    const md = [
      "| 产物 | 位置 |",
      "| --- | --- |",
      "| 安装包 | [litemark.exe](file:///C:/work/litemark.exe) |",
    ].join("\n");
    const html = renderMarkdownToSafeHtml(md);
    expect(html).toContain('href="file:///C:/work/litemark.exe"');
    expect(html).toContain(">litemark.exe</a>");
  });
});
