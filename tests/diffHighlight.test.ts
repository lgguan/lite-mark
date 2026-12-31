// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  computeLineDiff,
  createDiffHighlightExtension,
  setDiffLinesEffect,
} from "../src/editor/diffHighlight";

describe("diffHighlight", () => {
  it("detects added, deleted, and modified lines cleanly while ignoring CRLF vs LF", () => {
    const left = ["line 1", "old line", "same middle", "removed tail"].join("\r\n");
    const right = ["line 1", "new line", "same middle", "added extra"].join("\n");

    const res = computeLineDiff(left, right);
    expect(res.truncated).toBe(false);
    expect(res.leftLines.get(1)).toBeUndefined();
    expect(res.leftLines.get(2)).toBe("mod");
    expect(res.leftLines.get(3)).toBeUndefined();
    expect(res.leftLines.get(4)).toBe("mod");

    expect(res.rightLines.get(1)).toBeUndefined();
    expect(res.rightLines.get(2)).toBe("mod");
    expect(res.rightLines.get(4)).toBe("mod");

    const pureInsertDelete = computeLineDiff("a\nb\nc", "a\nx\ny\nc");
    expect(pureInsertDelete.leftLines.get(2)).toBe("mod");
    expect(pureInsertDelete.rightLines.get(2)).toBe("mod");
    expect(pureInsertDelete.rightLines.get(3)).toBe("add");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: "a\nx\ny\nc",
        extensions: [createDiffHighlightExtension()],
      }),
    });
    view.dispatch({ effects: setDiffLinesEffect.of(pureInsertDelete.rightLines) });
    expect(host.querySelectorAll(".cm-diff-line-mod").length).toBe(1);
    expect(host.querySelectorAll(".cm-diff-line-add").length).toBe(1);
    view.destroy();
    host.remove();
  });

  it("handles 3,000-line documents without quadratic truncation via Myers diff", () => {
    const base = Array.from({ length: 3000 }, (_, i) => `Paragraph line ${i + 1}`);
    const right = [...base];
    right[9] = "Modified near top";
    right.splice(2950, 0, "Inserted near bottom");

    const res = computeLineDiff(base.join("\n"), right.join("\n"));
    expect(res.truncated).toBe(false);
    expect(res.leftLines.get(10)).toBe("mod");
    expect(res.rightLines.get(10)).toBe("mod");
    expect(res.rightLines.get(2951)).toBe("add");
    expect(res.leftLines.size).toBe(1);
    expect(res.rightLines.size).toBe(2);
  });
});
