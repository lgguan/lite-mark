import { describe, expect, it } from "vitest";
import { convertClipboardHtmlToMarkdown } from "../src/editor/htmlToMarkdown";

describe("htmlToMarkdown", () => {
  it("converts web article headings, inline emphasis, links, and fenced code", () => {
    const html = `
      <h1>Release Notes</h1>
      <p>Hello <strong>world</strong> with <em>italic</em>, <del>old</del>, and <code>npm test</code>.</p>
      <pre><code class="language-ts">const n = 1;\nconsole.log(n);</code></pre>
      <p>Read <a href="https://example.com/docs">Docs</a> and skip <a href="javascript:alert(1)">XSS</a>.</p>
    `;

    const md = convertClipboardHtmlToMarkdown(html);
    expect(md).toBe(
      [
        "# Release Notes",
        "",
        "Hello **world** with *italic*, ~~old~~, and `npm test`.",
        "",
        "```ts",
        "const n = 1;",
        "console.log(n);",
        "```",
        "",
        "Read [Docs](https://example.com/docs) and skip XSS.",
      ].join("\n")
    );
  });

  it("converts nested lists and task lists", () => {
    const html = `
      <ul>
        <li><input type="checkbox" checked /> Done task
          <ol>
            <li>Step one</li>
            <li>Step two</li>
          </ol>
        </li>
        <li><input type="checkbox" /> Pending task</li>
      </ul>
    `;

    const md = convertClipboardHtmlToMarkdown(html);
    expect(md).toBe(
      [
        "- [x] Done task",
        "  1. Step one",
        "  2. Step two",
        "- [ ] Pending task",
      ].join("\n")
    );
  });

  it("converts Excel / HTML tables without th by promoting row 1 to header", () => {
    const html = `
      <table>
        <tr><td>Name</td><td>Score | Max</td></tr>
        <tr><td>Alice</td><td><strong>98</strong></td></tr>
      </table>
    `;

    const md = convertClipboardHtmlToMarkdown(html);
    expect(md).toBe(
      [
        "| Name | Score \\| Max |",
        "| --- | --- |",
        "| Alice | **98** |",
      ].join("\n")
    );
  });

  it("returns null for plain strings or editor syntax-highlighted spans", () => {
    expect(convertClipboardHtmlToMarkdown("just plain text")).toBeNull();
    expect(
      convertClipboardHtmlToMarkdown(
        '<div class="cm-line"><span style="color:#ff7b72">const</span> x = 1;</div>'
      )
    ).toBeNull();
  });
});
