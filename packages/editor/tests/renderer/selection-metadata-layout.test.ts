/**
 * Layout safety for optional selection metadata ports:
 * reading the range count must never invoke coordinate measurement, and only
 * caret-rect consumers trigger `getCursorCoordinates`.
 */
import { describe, expect, it, vi } from "vitest";
import type { RendererViewAdapter } from "../../src/renderer/types.ts";
import {
  readSelectionClientRect,
  readSelectionRangeCount,
} from "../../src/renderer/controller/view-operations.ts";

function fakeView(overrides: { readonly coords?: boolean } = {}) {
  const getCursorCoordinates = vi.fn(() => ({
    top: 10,
    bottom: 30,
    left: 20,
    right: 21,
  }));
  const view = {
    state: {
      selection: {
        ranges: [{ head: 1 }, { head: 4 }],
        main: { head: 4 },
      },
    },
    ...(overrides.coords === false ? {} : { getCursorCoordinates }),
  } as unknown as RendererViewAdapter;
  return { view, getCursorCoordinates };
}

describe("selection metadata layout split", () => {
  it("reads range count without measuring caret coordinates", () => {
    const { view, getCursorCoordinates } = fakeView();
    expect(readSelectionRangeCount(view)).toBe(2);
    expect(readSelectionRangeCount(view)).toBe(2);
    expect(getCursorCoordinates).not.toHaveBeenCalled();
  });

  it("measures caret coordinates only for client rect reads", () => {
    const { view, getCursorCoordinates } = fakeView();
    expect(readSelectionClientRect(view)).toEqual({
      top: 10,
      bottom: 30,
      left: 20,
      right: 21,
    });
    expect(getCursorCoordinates).toHaveBeenCalledTimes(1);
    expect(getCursorCoordinates).toHaveBeenCalledWith(4);
  });

  it("degrades safely when a custom view has no coordinate reader", () => {
    const { view } = fakeView({ coords: false });
    expect(readSelectionRangeCount(view)).toBe(2);
    expect(readSelectionClientRect(view)).toBeNull();
  });
});
