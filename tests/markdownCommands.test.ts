import { describe, expect, it } from "vitest";
import {
  computeToggleInlineWrap,
  stripInlineFormattingText,
} from "../src/editor/markdownCommands";
import { TabStore } from "../src/state/tabStore";

describe("markdownCommands", () => {
  it("wraps and unwraps selected text with bold/highlight/strike markers", () => {
    const doc = "hello world";
    const wrapped = computeToggleInlineWrap(doc, 6, 11, "**");
    expect(wrapped.insert).toBe("**world**");
    expect(wrapped.anchor).toBe(8);
    expect(wrapped.head).toBe(13);

    const nextDoc = "hello **world**";
    const unwrappedInside = computeToggleInlineWrap(nextDoc, 8, 13, "**");
    expect(unwrappedInside.from).toBe(6);
    expect(unwrappedInside.to).toBe(15);
    expect(unwrappedInside.insert).toBe("world");

    const unwrappedOuter = computeToggleInlineWrap(nextDoc, 6, 15, "**");
    expect(unwrappedOuter.insert).toBe("world");
  });

  it("toggles highlight == and strikethrough ~~ cleanly", () => {
    const doc = "important note";
    const hl = computeToggleInlineWrap(doc, 0, 9, "==");
    expect(hl.insert).toBe("==important==");

    const st = computeToggleInlineWrap("~~old~~", 0, 7, "~~");
    expect(st.insert).toBe("old");
  });

  it("handles empty cursor wrap and unwrap", () => {
    const wrapped = computeToggleInlineWrap("abc", 3, 3, "==");
    expect(wrapped.insert).toBe("====");
    expect(wrapped.anchor).toBe(5);
    expect(wrapped.head).toBe(5);

    const unwrapped = computeToggleInlineWrap("abc====", 5, 5, "==");
    expect(unwrapped.from).toBe(3);
    expect(unwrapped.to).toBe(7);
    expect(unwrapped.insert).toBe("");
  });

  it("strips inline markdown and HTML formatting cleanly", () => {
    const raw = "**bold** ==hi== ~~old~~ `code` <u>under</u> H~2~O x^2^";
    expect(stripInlineFormattingText(raw)).toBe("bold hi old code under H2O x2");
  });

  it("reorders tabs accurately before or after a target tab", () => {
    const store = new TabStore();
    const fakeState = {} as never;
    for (const id of ["a", "b", "c", "d"]) {
      store.addTab({
        id,
        title: id,
        filePath: null,
        savedContent: "",
        isDirty: false,
        encoding: "UTF-8",
        lineEnding: "CRLF",
        viewMode: "split",
        editorState: fakeState,
        externalModified: false,
        scrollTop: 0,
      });
    }
    store.reorderTab("a", "c", true);
    expect(store.tabs.map((t) => t.id)).toEqual(["b", "c", "a", "d"]);
    store.reorderTab("d", "b", false);
    expect(store.tabs.map((t) => t.id)).toEqual(["d", "b", "c", "a"]);
  });
});
