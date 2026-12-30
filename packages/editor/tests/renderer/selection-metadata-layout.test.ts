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
  setViewSelection,
} from "../../src/renderer/controller/view-operations.ts";

function fakeView(overrides: { readonly coords?: boolean; readonly docLength?: number } = {}) {
  const getCursorCoordinates = vi.fn(() => ({
    top: 10,
    bottom: 30,
    left: 20,
    right: 21,
  }));
  const dispatch = vi.fn();
  const view = {
    state: {
      doc: { length: overrides.docLength ?? 20 },
      selection: {
        ranges: [{ head: 1 }, { head: 4 }],
        main: { head: 4 },
      },
    },
    dispatch,
    ...(overrides.coords === false ? {} : { getCursorCoordinates }),
  } as unknown as RendererViewAdapter;
  return { view, getCursorCoordinates, dispatch };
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

  it("defaults setViewSelection to scrollIntoView true and honors scrollIntoView false", () => {
    const { view, dispatch } = fakeView({ docLength: 10 });

    setViewSelection(view, 3, 3);
    expect(dispatch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        scrollIntoView: true,
        userEvent: "select",
      }),
    );

    setViewSelection(view, 2, 15, false);
    expect(dispatch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        scrollIntoView: false,
        userEvent: "select",
      }),
    );
    const secondSpec = dispatch.mock.calls[1]?.[0];
    expect(secondSpec.selection.main.from).toBe(2);
    expect(secondSpec.selection.main.to).toBe(10);
  });
});
