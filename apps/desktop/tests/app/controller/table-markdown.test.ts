import { describe, expect, it } from "vitest";
import { createTableMarkdown } from "../../../src/app/controller/table-markdown";

describe("desktop GFM table templates", () => {
  it("counts the header as a row and preserves all three placeholder spaces", () => {
    expect(createTableMarkdown(1, 1)).toBe("|     |\n| --- |");
    expect(createTableMarkdown(3, 3, ["标题 | A", "備考"])).toBe(
      "| 标题 \\| A | 備考 |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |",
    );
    const largest = createTableMarkdown(100, 100)!.split("\n");
    expect(largest).toHaveLength(101);
    expect(largest.every((row) => row.split("|").length === 102)).toBe(true);
  });

  it("normalizes line breaks, trims labels and escapes only even backslash runs", () => {
    expect(createTableMarkdown(3, 1, ["  A\r\n\nB  ", "", " \t "])).toBe(
      "| A B |     |  |\n| --- | --- | --- |",
    );
    for (const length of [0, 1, 2, 3, 4, 5]) {
      const slashes = "\\".repeat(length);
      const escaped = "\\".repeat(length % 2 === 0 ? length + 1 : length);
      expect(createTableMarkdown(1, 1, [`a${slashes}|b|c`])).toBe(`| a${escaped}|b\\|c |\n| --- |`);
    }
  });

  it.each([0, -1, 1.5, Infinity, NaN, 101])("rejects invalid dimensions %s", (size) => {
    expect(createTableMarkdown(size, 1)).toBeNull();
    expect(createTableMarkdown(1, size)).toBeNull();
  });

  it("rejects excess labels, non-arrays and non-string labels", () => {
    for (const headers of [["A", "B"], "A", [null], [1], null]) {
      expect(createTableMarkdown(1, 1, headers as string[])).toBeNull();
    }
  });
});
