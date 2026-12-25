import { describe, expect, it, vi } from "vitest";
import { PreviewRenderer } from "../src/preview/previewRenderer";
import {
  SHORTCUT_ACTIONS,
  buildDefaultShortcuts,
  defaultSettings,
  matchesKeyboardShortcut,
  shortcutFromKeyboardEvent,
  toCodeMirrorKey,
} from "../src/state/settingsStore";

describe("settingsStore shortcuts", () => {
  it("converts shortcuts between canonical display format and CodeMirror format", () => {
    expect(toCodeMirrorKey("Ctrl+Shift+H")).toBe("Mod-Shift-h");
    expect(toCodeMirrorKey("Alt+Shift+S")).toBe("Alt-Shift-s");
    expect(toCodeMirrorKey("Ctrl+1")).toBe("Mod-1");
  });

  it("formats and matches KeyboardEvent accurately", () => {
    const evt = new KeyboardEvent("keydown", {
      key: "h",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(shortcutFromKeyboardEvent(evt)).toBe("Ctrl+Shift+H");
    expect(matchesKeyboardShortcut(evt, "Ctrl+Shift+H")).toBe(true);
    expect(matchesKeyboardShortcut(evt, "Ctrl+H")).toBe(false);
  });

  it("keeps all default shortcuts unique and includes sidebar/quick-open/search bindings", () => {
    const defaults = buildDefaultShortcuts();
    const values = Object.values(defaults).map((v) => v.toUpperCase());
    expect(new Set(values).size).toBe(values.length);
    expect(defaults["view:sidebar"]).toBe("Ctrl+Shift+B");
    expect(defaults["view:toc"]).toBe("Ctrl+Shift+O");
    expect(defaults["app:quick-open"]).toBe("Ctrl+P");
    expect(defaults["edit:find-in-workspace"]).toBe("Ctrl+Shift+F");
    expect(SHORTCUT_ACTIONS.some((a) => a.id === "view:sidebar" && a.scope === "global")).toBe(true);
    const baseSettings = defaultSettings();
    expect(baseSettings.defaultNewViewMode).toBe("wysiwyg");
    expect(baseSettings.defaultOpenViewMode).toBe("wysiwyg");
  });
});

describe("footnote anchor jump & return", () => {
  it("scrolls smoothly to footnote and back to fnref1 on click", async () => {
    const pane = document.createElement("div");
    const content = document.createElement("article");
    pane.appendChild(content);
    document.body.appendChild(pane);

    const scrollToSpy = vi.fn();
    pane.scrollTo = scrollToSpy;
    const programmaticSpy = vi.fn();

    const renderer = new PreviewRenderer(content, {
      onToggleTaskLine: () => {},
      onOpenImageLightbox: () => {},
      onProgrammaticScroll: programmaticSpy,
    });

    await renderer.render("Text[^1]\n\n[^1]: Footnote detail", null, "light");

    const refLink = content.querySelector('a[href="#fn1"]') as HTMLAnchorElement | null;
    const backLink = content.querySelector('a.footnote-backref') as HTMLAnchorElement | null;
    expect(refLink).not.toBeNull();
    expect(backLink).not.toBeNull();

    refLink!.click();
    expect(programmaticSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    backLink!.click();
    expect(programmaticSpy).toHaveBeenCalledTimes(2);
    expect(scrollToSpy).toHaveBeenCalledTimes(2);

    document.body.removeChild(pane);
  });

  it("expands Front Matter in export HTML and extracts TOC headings", async () => {
    const content = document.createElement("article");
    const headingsSpy = vi.fn();
    const renderer = new PreviewRenderer(content, {
      onToggleTaskLine: () => {},
      onOpenImageLightbox: () => {},
      onHeadingsUpdated: headingsSpy,
    });

    const md = "---\ntitle: Demo\n---\n\n# 第一章\n\n## 1.1 小节\n";
    await renderer.render(md, null, "light");
    expect(headingsSpy).toHaveBeenCalledWith([
      { id: "第一章", text: "第一章", level: 1 },
      { id: "11-小节", text: "1.1 小节", level: 2 },
    ]);

    const exportHtml = await renderer.renderForExport(md, null, "light", true);
    expect(exportHtml).toMatch(/<details class="lm-frontmatter"[^>]*open=""/);
  });
});
