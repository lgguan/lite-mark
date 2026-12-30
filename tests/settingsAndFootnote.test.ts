import { describe, expect, it, vi } from "vitest";
import { PreviewRenderer, collectThemeVariantCss } from "../src/preview/previewRenderer";
import {
  COLOR_SCHEMES,
  DOC_WIDTH_MAP,
  SHORTCUT_ACTIONS,
  buildDefaultShortcuts,
  defaultSettings,
  loadUserSettings,
  matchesKeyboardShortcut,
  saveUserSettings,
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
    expect(defaults["edit:goto-line"]).toBe("Ctrl+G");
    expect(defaults["nav:back"]).toBe("Alt+ArrowLeft");
    expect(defaults["nav:forward"]).toBe("Alt+ArrowRight");
    expect(defaults["file:save-all"]).toBe("Ctrl+Alt+S");
    expect(defaults["view:toggle-readonly"]).toBe("Ctrl+Alt+R");
    expect(defaults["view:zoom-in"]).toBe("Ctrl+=");
    expect(defaults["view:zoom-out"]).toBe("Ctrl+-");
    expect(defaults["view:zoom-reset"]).toBe("Ctrl+0");
    expect(SHORTCUT_ACTIONS.some((a) => a.id === "view:sidebar" && a.scope === "global")).toBe(true);
    const baseSettings = defaultSettings();
    expect(baseSettings.defaultNewViewMode).toBe("wysiwyg");
    expect(baseSettings.defaultOpenViewMode).toBe("wysiwyg");
    expect(baseSettings.colorScheme).toBe("github");
    expect(baseSettings.docWidth).toBe("standard");
    expect(baseSettings.autoSave).toBe(false);
  });

  it("persists all 6 curated color schemes, doc width presets, autoSave, and font zoom bounds", () => {
    expect(COLOR_SCHEMES).toEqual(["github", "sepia", "solarized", "nord", "dracula", "forest"]);
    expect(DOC_WIDTH_MAP).toEqual({ compact: "740px", standard: "920px", wide: "100%" });

    const next = {
      ...defaultSettings(),
      colorScheme: "sepia" as const,
      docWidth: "wide" as const,
      autoSave: true,
      editorFontSize: 28,
      previewFontSize: 32,
    };
    saveUserSettings(next);
    const reloaded = loadUserSettings();
    expect(reloaded.colorScheme).toBe("sepia");
    expect(reloaded.docWidth).toBe("wide");
    expect(reloaded.autoSave).toBe(true);
    expect(reloaded.editorFontSize).toBe(28);
    expect(reloaded.previewFontSize).toBe(28);

    const sepiaCss = collectThemeVariantCss("light", "sepia");
    expect(sepiaCss).toContain("#faf4e8");
    expect(sepiaCss).toContain(".markdown-body");

    localStorage.clear();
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
      { id: "第一章", text: "第一章", level: 1, line: 5 },
      { id: "11-小节", text: "1.1 小节", level: 2, line: 7 },
    ]);

    const exportHtml = await renderer.renderForExport(md, null, "light", true);
    expect(exportHtml).toMatch(/<details class="lm-frontmatter"[^>]*open=""/);
  });
});
