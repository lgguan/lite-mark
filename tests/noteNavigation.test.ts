import { describe, expect, it } from "vitest";
import { NavigationHistory } from "../src/ui/noteNavigation";

describe("NavigationHistory", () => {
  it("records unique positions, navigates back/forward, and truncates redo branch", () => {
    const history = new NavigationHistory(5);
    expect(history.canGoBack()).toBe(false);
    expect(history.back()).toBeNull();

    history.record({ filePath: "C:\\notes\\a.md", tabId: "t1", line: 10 });
    history.record({ filePath: "C:\\notes\\a.md", tabId: "t1", line: 10 }); // duplicate ignored
    history.record({ filePath: "C:\\notes\\b.md", tabId: "t2", line: 25 });

    expect(history.canGoBack()).toBe(true);
    expect(history.canGoForward()).toBe(false);

    // Jumping back from a new line on b.md records current line before stepping back
    expect(history.back({ filePath: "C:\\notes\\b.md", tabId: "t2", line: 42 })).toEqual({
      filePath: "C:\\notes\\b.md",
      tabId: "t2",
      line: 25,
    });
    expect(history.back()).toEqual({
      filePath: "C:\\notes\\a.md",
      tabId: "t1",
      line: 10,
    });
    expect(history.back()).toBeNull();

    expect(history.forward()).toEqual({
      filePath: "C:\\notes\\b.md",
      tabId: "t2",
      line: 25,
    });

    // Recording a new jump clears remaining forward entries
    history.record({ filePath: "C:\\notes\\c.md", tabId: "t3", line: 1 });
    expect(history.canGoForward()).toBe(false);
    expect(history.forward()).toBeNull();
  });

  it("caps stored entries to maxEntries", () => {
    const history = new NavigationHistory(3);
    for (let i = 1; i <= 5; i++) {
      history.record({ filePath: null, tabId: `t${i}`, line: i });
    }
    expect(history.back()).toEqual({ filePath: null, tabId: "t4", line: 4 });
    expect(history.back()).toEqual({ filePath: null, tabId: "t3", line: 3 });
    expect(history.back()).toBeNull();
  });
});
