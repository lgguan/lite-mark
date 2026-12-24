import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { TabDoc, TabStore } from "../src/state/tabStore";

function makeTab(id: string, filePath: string | null, content: string): TabDoc {
  return {
    id,
    title: id,
    filePath,
    savedContent: content,
    isDirty: false,
    encoding: "UTF-8",
    lineEnding: "CRLF",
    viewMode: "split",
    editorState: EditorState.create({ doc: content }),
    externalModified: false,
    scrollTop: 0,
  };
}

describe("TabStore", () => {
  it("matches paths regardless of slash direction or case", () => {
    const store = new TabStore();
    const tab = makeTab("t1", "C:\\Work\\Docs\\Plan.md", "hi");
    store.addTab(tab);

    expect(store.findByPath("c:/work/docs/plan.md")?.id).toBe("t1");
    expect(store.findByPath("C:\\work\\docs\\PLAN.md")?.id).toBe("t1");
    expect(store.findByPath("C:\\Work\\Docs\\Other.md")).toBeUndefined();
  });

  it("records closed non-empty tabs into closedHistory and updates activeTabId", () => {
    const store = new TabStore();
    const t1 = makeTab("t1", "C:\\a.md", "alpha");
    const t2 = makeTab("t2", null, "");
    const t3 = makeTab("t3", null, "draft body");
    store.addTab(t1);
    store.addTab(t2);
    store.addTab(t3);

    // Closing empty untitled tab does not push to closedHistory
    const r2 = store.removeTab("t2");
    expect(r2.nextActiveId).toBe("t3");
    expect(store.closedHistory.length).toBe(0);

    // Closing active non-empty tab pushes snapshot and falls back to neighbor
    const r3 = store.removeTab("t3");
    expect(r3.nextActiveId).toBe("t1");
    expect(store.closedHistory).toHaveLength(1);
    expect(store.closedHistory[0].content).toBe("draft body");
  });
});
