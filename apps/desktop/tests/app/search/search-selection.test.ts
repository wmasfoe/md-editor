import { describe, expect, it, vi } from "vitest";
import { eligibleSearchSelection } from "../../../src/app/search/search-selection";

describe("workspace search selection", () => {
  it.each([127, 128, 129])("checks a %i unit selection before reading", (length) => {
    const read = vi.fn(() => "x".repeat(length));
    expect(eligibleSearchSelection(0, length, read)).toBe(
      length <= 128 ? "x".repeat(length) : null,
    );
    expect(read).toHaveBeenCalledTimes(length <= 128 ? 1 : 0);
  });
  it("counts surrogate pairs and preserves spaces and reverse selection", () => {
    const text = "😀".repeat(64);
    expect(eligibleSearchSelection(128, 0, () => text)).toBe(text);
    const read = vi.fn(() => `${text}x`);
    expect(eligibleSearchSelection(129, 0, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(eligibleSearchSelection(3, 0, () => " a ")).toBe(" a ");
  });
  it.each(["\r", "\n", "\u2028", "\u2029"])("rejects line separator %j", (separator) => {
    expect(eligibleSearchSelection(0, 3, () => `a${separator}b`)).toBeNull();
  });
  it("does not read an empty selection", () => {
    const read = vi.fn();
    expect(eligibleSearchSelection(2, 2, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it.each([" ", "\t", "　", "\u00a0"])("ignores whitespace-only input %j", (text) => {
    expect(eligibleSearchSelection(0, text.length, () => text)).toBeNull();
  });
});
