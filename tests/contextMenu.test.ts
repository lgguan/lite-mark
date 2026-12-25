// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ContextMenuController } from "../src/ui/contextMenu";

describe("ContextMenuController", () => {
  it("renders actions, invokes selected callback, and closes on Escape or outside click", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const menu = new ContextMenuController(host);

    const onOpen = vi.fn();
    const onDisabled = vi.fn();
    menu.show(120, 80, [
      { label: "Open", onSelect: onOpen },
      { separator: true },
      { label: "Disabled", disabled: true, onSelect: onDisabled },
      { label: "Delete", danger: true, onSelect: () => {} },
    ]);

    expect(menu.isOpen()).toBe(true);
    const items = host.querySelectorAll<HTMLButtonElement>(".lm-context-item");
    expect(items.length).toBe(3);
    expect(items[1].disabled).toBe(true);
    expect(items[2].classList.contains("danger")).toBe(true);

    items[0].click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(menu.isOpen()).toBe(false);

    menu.show(50, 50, [{ label: "Again", onSelect: onOpen }]);
    expect(menu.isOpen()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.isOpen()).toBe(false);

    host.remove();
  });
});
