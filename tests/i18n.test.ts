import { afterEach, describe, expect, it } from "vitest";
import { buildEmptyTable } from "../src/editor/tableCommands";
import { applyI18nToDom, getLocale, setLocale, t } from "../src/i18n";
import { generateStaticMarkdownToc, renderMarkdownToSafeHtml } from "../src/preview/markdownEngine";

describe("i18n", () => {
  afterEach(() => {
    setLocale("zh-CN");
  });

  it("translates parameterized strings and switches table/TOC outputs by locale", () => {
    expect(getLocale()).toBe("zh-CN");
    expect(t("status.cursor", { line: 3, col: 9 })).toBe("行 3, 列 9");

    setLocale("en-US");
    expect(t("status.cursor", { line: 3, col: 9 })).toBe("Ln 3, Col 9");
    expect(buildEmptyTable(2, 2)).toContain("Col 1");
    expect(generateStaticMarkdownToc("# Intro\n")).toContain("## Table of Contents");
    expect(renderMarkdownToSafeHtml("```js\nconst x = 1;\n```")).toContain(">Copy</button>");
  });

  it("applies i18n text, placeholder, aria-label, and toolbar data-tooltip to DOM", () => {
    document.body.innerHTML = `
      <nav id="toolbar">
        <button id="b1" data-i18n-tooltip="toolbar.open" data-i18n="compare.openBtn"></button>
      </nav>
      <input id="inp" data-i18n-placeholder="palette.placeholder" />
      <span id="sp" data-i18n="status.untitled"></span>
    `;

    setLocale("en-US");
    applyI18nToDom(document);

    const b1 = document.getElementById("b1")!;
    expect(b1.textContent).toBe("Open");
    expect(b1.dataset.tooltip).toBe("Open File (Ctrl+O)");
    expect(b1.hasAttribute("title")).toBe(false);
    expect((document.getElementById("inp") as HTMLInputElement).placeholder).toContain(
      "Search commands"
    );
    expect(document.getElementById("sp")!.textContent).toBe("Untitled draft");
  });
});
