import { describe, expect, it } from "vitest";
import { formatMarkdownDocument } from "../src/editor/markdownFormat";
import { computeMoveSectionChange } from "../src/editor/sectionMove";

describe("v1.4.0 Format Markdown Document", () => {
  it("preserves frontmatter, code fences, hard line breaks, and inline #tags while formatting tables and spacing", () => {
    const input = [
      "---",
      "title:   Keep Raw   ",
      "---",
      "",
      "",
      "",
      "##Missing Space   ",
      "#tag1 stay untouched",
      "Line with hard break  ",
      "Normal line   ",
      "",
      "",
      "| A | B |",
      "|---|---|",
      "| 1 | longer |",
      "",
      "```ts",
      "const   x  =  1;   ",
      "",
      "",
      "// keep blank lines in fence",
      "```",
      "",
      "",
    ].join("\n");

    const formatted = formatMarkdownDocument(input);
    expect(formatted).toContain("title:   Keep Raw   \n---");
    expect(formatted).toContain("## Missing Space\n");
    expect(formatted).toContain("#tag1 stay untouched\n");
    expect(formatted).toContain("Line with hard break  \n");
    expect(formatted).toContain("Normal line\n");
    expect(formatted).toContain("| A   | B      |");
    expect(formatted).toContain("| 1   | longer |");
    expect(formatted).toContain("const   x  =  1;   \n\n\n// keep blank lines in fence");
    expect(formatted).not.toContain("\n\n\n## Missing Space");
    expect(formatted.endsWith("```\n")).toBe(true);
  });
});

describe("v1.4.0 Move Section Up / Down", () => {
  it("swaps sibling sections with nested subsections and preserves cursor offset", () => {
    const doc = [
      "# Top",
      "",
      "## First",
      "Body 1",
      "### Sub 1.1",
      "Detail 1.1",
      "",
      "## Second",
      "Body 2",
      "",
      "## Third",
      "Body 3",
    ].join("\n");

    // Move "## Second" up past "## First" (cursor on "Body 2")
    const cursorInSecond = doc.indexOf("Body 2") + 2;
    const up = computeMoveSectionChange(doc, cursorInSecond, "up");
    expect(up).not.toBeNull();
    const afterUp = `${doc.slice(0, up!.from)}${up!.insert}${doc.slice(up!.to)}`;
    expect(afterUp.indexOf("## Second")).toBeLessThan(afterUp.indexOf("## First"));
    expect(afterUp.indexOf("### Sub 1.1")).toBeGreaterThan(afterUp.indexOf("## First"));
    expect(afterUp.slice(up!.nextCursor, up!.nextCursor + 4)).toBe("dy 2");

    // Moving "## First" up when it's the first child under "# Top" must NOT cross parent boundary
    const cursorInFirst = doc.indexOf("## First");
    expect(computeMoveSectionChange(doc, cursorInFirst, "up")).toBeNull();

    // Move "## First" down past "## Second"
    const down = computeMoveSectionChange(doc, cursorInFirst, "down");
    expect(down).not.toBeNull();
    const afterDown = `${doc.slice(0, down!.from)}${down!.insert}${doc.slice(down!.to)}`;
    expect(afterDown.indexOf("## Second")).toBeLessThan(afterDown.indexOf("## First"));
    expect(afterDown.slice(down!.nextCursor, down!.nextCursor + 8)).toBe("## First");
  });
});
