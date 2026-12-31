import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import mainTs from "../src/main.ts?raw";
import { COMMAND_LIST } from "../src/ui/commandPalette";
import { SHORTCUT_ACTIONS } from "../src/state/settingsStore";
import { setLocale, t } from "../src/i18n";

describe("UI shell & command/i18n contracts", () => {
  it("wires every toolbar, floating bar, palette, and shortcut command to executeCommand", () => {
    document.documentElement.innerHTML = indexHtml;
    const domCmds = new Set<string>();
    document.querySelectorAll<HTMLElement>("[data-cmd], [data-float-cmd]").forEach((el) => {
      const cmd = el.dataset.cmd ?? el.dataset.floatCmd;
      if (cmd) domCmds.add(cmd);
    });
    for (const item of COMMAND_LIST) domCmds.add(item.id);
    for (const action of SHORTCUT_ACTIONS) domCmds.add(action.id);

    const caseMatches = new Set(
      Array.from(mainTs.matchAll(/case\s+"([^"]+)":/g), (m) => m[1])
    );

    const missingHandlers = Array.from(domCmds).filter((cmd) => !caseMatches.has(cmd));
    expect(missingHandlers).toEqual([]);
  });

  it("resolves every data-i18n key in both zh-CN and en-US without falling back", () => {
    document.documentElement.innerHTML = indexHtml;
    const keys = new Set<string>();
    document.querySelectorAll<HTMLElement>(
      "[data-i18n], [data-i18n-tooltip], [data-i18n-placeholder], [data-i18n-aria]"
    ).forEach((el) => {
      for (const attr of ["i18n", "i18nTooltip", "i18nPlaceholder", "i18nAria"] as const) {
        const k = el.dataset[attr];
        if (k) keys.add(k);
      }
    });
    for (const item of COMMAND_LIST) keys.add(item.labelKey);
    for (const action of SHORTCUT_ACTIONS) keys.add(action.labelKey);

    for (const locale of ["zh-CN", "en-US"] as const) {
      setLocale(locale);
      for (const key of keys) {
        expect(t(key as Parameters<typeof t>[0])).not.toBe(key);
      }
    }
    setLocale("zh-CN");
  });

  it("keeps titlebar and toolbar SVG icons on clean integer pixel sizes", () => {
    document.documentElement.innerHTML = indexHtml;
    const svgs = document.querySelectorAll<SVGElement>("#titlebar svg, #toolbar svg, #status-bar svg");
    expect(svgs.length).toBeGreaterThan(20);
    svgs.forEach((svg) => {
      const vb = svg.getAttribute("viewBox");
      const w = Number(svg.getAttribute("width"));
      const h = Number(svg.getAttribute("height"));
      expect(vb).toBeTruthy();
      expect([10, 12, 16]).toContain(w);
      expect(w).toBe(h);
    });
  });

  it("exposes v1.1.0 and v1.2.0 shell containers and controls in index.html", () => {
    document.documentElement.innerHTML = indexHtml;
    for (const id of [
      "pinned-tabs-container",
      "tabs-container",
      "stats-popover",
      "tags-section",
      "btn-tags-toggle",
      "tags-list",
      "btn-edit-custom-css",
      "btn-check-update",
      "btn-lb-download-svg",
      "btn-lb-download-png",
    ]) {
      expect(document.getElementById(id), `missing #${id}`).not.toBeNull();
    }
  });
});
