import { describe, expect, it } from "vitest";
import {
  applyTableMutationToText,
  buildEmptyTable,
  displayWidth,
  escapeTableCellValue,
  findTableCellDocOffset,
  unescapeTableCellValue,
  updateTableCellText,
} from "../src/editor/tableCommands";

describe("tableCommands", () => {
  it("computes visual width correctly for ASCII and CJK characters", () => {
    expect(displayWidth("abc")).toBe(3);
    expect(displayWidth("中文")).toBe(4);
    expect(displayWidth("A中1")).toBe(4);
  });

  it("builds a clean 3x3 table", () => {
    const table = buildEmptyTable(3, 3);
    const lines = table.trim().split("\n");
    expect(lines.length).toBe(4); // header + delimiter + 2 body rows
    expect(lines[0]).toContain("列 1");
    expect(lines[1]).toContain("---");
  });

  it("formats, adds/deletes rows & columns, and changes alignment", () => {
    const raw = [
      "| 名称 | Value |",
      "| --- | --- |",
      "| 示例 | 123456 |",
    ].join("\n");

    const formatted = applyTableMutationToText(raw, 0, 2, { type: "format" });
    expect(formatted).not.toBeNull();
    expect(formatted!.nextText).toContain("| 名称 | Value  |");

    const alignedRight = applyTableMutationToText(raw, 2, 10, {
      type: "align",
      align: "right",
    });
    expect(alignedRight).not.toBeNull();
    expect(alignedRight!.nextText).toContain("-----:");

    const addedRow = applyTableMutationToText(raw, 2, 3, {
      type: "add-row",
      above: false,
    });
    expect(addedRow!.nextText.split("\n").length).toBe(4);

    const addedCol = applyTableMutationToText(raw, 0, 2, {
      type: "add-col",
      left: false,
    });
    expect(addedCol!.nextText).toContain("列 2");

    const deletedCol = applyTableMutationToText(addedCol!.nextText, 0, 9, {
      type: "delete-col",
    });
    expect(deletedCol!.nextText.split("\n")[0]).not.toContain("列 2");

    const withProse = `Above\n\n${raw}\n\nBelow`;
    const deletedTable = applyTableMutationToText(withProse, 3, 2, {
      type: "delete-table",
    });
    expect(deletedTable).not.toBeNull();
    expect(deletedTable!.tableText).toBe("");
    expect(deletedTable!.nextText).toBe("Above\n\n\nBelow");

    const unsorted = [
      "| Name | Score |",
      "| --- | --- |",
      "| Bob | 10 |",
      "| Alice | 2 |",
      "| Cara | 3 |",
    ].join("\n");
    const asc = applyTableMutationToText(unsorted, 2, 10, { type: "sort-col", dir: "asc" });
    expect(asc!.nextText.split("\n").map((l) => l.trim())).toEqual([
      "| Name  | Score |",
      "| ----- | ----- |",
      "| Alice | 2     |",
      "| Cara  | 3     |",
      "| Bob   | 10    |",
    ]);
    const desc = applyTableMutationToText(asc!.nextText, 2, 10, { type: "sort-col", dir: "desc" });
    expect(desc!.nextText.split("\n")[2]).toContain("Bob");
  });

  it("supports per-column alignment matrix, row alignment, and single-cell alignment", () => {
    const raw = [
      "| ColA | ColB | ColC |",
      "| --- | --- | --- |",
      "| a1 | b1 | c1 |",
    ].join("\n");

    const multi = applyTableMutationToText(raw, 0, 2, {
      type: "set-alignments",
      alignments: ["left", "center", "right"],
    });
    expect(multi!.nextText).toContain("| ---- | :--: | ---: |");

    const rowAligned = applyTableMutationToText(raw, 2, 2, {
      type: "align-row",
      align: "center",
    });
    expect(rowAligned!.nextText).toContain('<div align="center">a1</div>');
    expect(rowAligned!.nextText).toContain('<div align="center">b1</div>');
    expect(rowAligned!.nextText).toContain('<div align="center">c1</div>');

    const cellAligned = applyTableMutationToText(raw, 2, 10, {
      type: "align-cell",
      align: "right",
    });
    expect(cellAligned!.nextText).toContain('<div align="right">b1</div>');
    expect(cellAligned!.nextText).not.toContain('<div align="right">a1</div>');
  });

  it("ignores non-table pipe lines directly above a table and returns scoped range", () => {
    const raw = [
      "prose a | b",
      "| Col1 | Col2 |",
      "| --- | --- |",
      "| v1 | v2 |",
    ].join("\n");

    const res = applyTableMutationToText(raw, 3, 2, {
      type: "align",
      align: "center",
    });
    expect(res).not.toBeNull();
    expect(res!.startLine).toBe(1);
    expect(res!.endLine).toBe(3);
    expect(res!.nextText.startsWith("prose a | b\n")).toBe(true);
    expect(res!.tableText).toContain(":--:");
  });

  it("updates single cell text with escaping and resolves column offsets", () => {
    const raw = [
      "Intro",
      "",
      "| A | B |",
      "| --- | :---: |",
      '| <div align="right">old</div> | y |',
    ].join("\n");

    expect(escapeTableCellValue("a | b\nc")).toBe("a \\| b<br>c");
    expect(unescapeTableCellValue("a \\| b<br>c")).toBe("a | b\nc");

    const updated = updateTableCellText(raw, 2, 1, 0, "new | 1");
    expect(updated).not.toBeNull();
    expect(updated!.nextText).toContain('<div align="right">new \\| 1</div>');

    const offsetCol1 = findTableCellDocOffset(raw, 2, 1, 1);
    expect(raw.slice(offsetCol1, offsetCol1 + 1)).toBe("y");
  });
});
