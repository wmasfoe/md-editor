// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  SearchRenameRow,
  type SearchRenameResult,
} from "../../src/components/WorkspaceSearch/SearchRenameRow";

it("keeps a failed rename editable and submits only once while pending", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let finish!: (result: SearchRenameResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<SearchRenameResult>((resolve) => {
        finish = resolve;
      }),
  );
  const complete = vi.fn();
  await act(async () =>
    root.render(
      createElement(SearchRenameRow, {
        workspaceSession: 3,
        sourcePath: "/a.md",
        originalName: "a.md",
        label: "Rename a.md",
        busyMessage: "busy",
        staleMessage: "stale",
        renameResultItem: rename,
        sourceIsCurrent: () => true,
        interactionIsCurrent: () => true,
        sessionIsCurrent: () => true,
        onFailureAfterExit: vi.fn(),
        onComplete: complete,
        onCancel: vi.fn(),
      }),
    ),
  );
  const input = element.querySelector("input")!;
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 1]);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(rename).toHaveBeenCalledOnce();
  await act(async () => finish({ kind: "failed", workspaceSession: 3, message: "cannot rename" }));
  expect(input.value).toBe("a.md");
  const error = element.querySelector('[role="alert"]');
  expect(error?.textContent).toBe("cannot rename");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")).toBe(error?.id);
  expect(complete).not.toHaveBeenCalled();
  act(() => root.unmount());
  element.remove();
});

it("uses the actual affected path and never restores focus after the user leaves", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  const outside = document.createElement("button");
  document.body.append(element, outside);
  const root = createRoot(element);
  let finish!: (result: SearchRenameResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<SearchRenameResult>((resolve) => {
        finish = resolve;
      }),
  );
  const complete = vi.fn();
  await act(async () =>
    root.render(
      createElement(SearchRenameRow, {
        workspaceSession: 3,
        sourcePath: "/a.md",
        originalName: "a.md",
        label: "Rename a.md",
        busyMessage: "busy",
        staleMessage: "stale",
        renameResultItem: rename,
        sourceIsCurrent: () => true,
        interactionIsCurrent: () => true,
        sessionIsCurrent: () => true,
        onFailureAfterExit: vi.fn(),
        onComplete: complete,
        onCancel: vi.fn(),
      }),
    ),
  );
  const input = element.querySelector("input")!;
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  outside.focus();
  await act(async () =>
    finish({ kind: "applied", workspaceSession: 3, affectedPath: "/actual.md" }),
  );
  expect(complete).toHaveBeenCalledWith(
    { kind: "applied", workspaceSession: 3, affectedPath: "/actual.md" },
    false,
  );
  expect(document.activeElement).toBe(outside);
  act(() => root.unmount());
  element.remove();
  outside.remove();
});

it.each([true, false])(
  "only reports a failure after exit when its session is current: %s",
  async (sessionCurrent) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const element = document.createElement("div");
    const outside = document.createElement("button");
    document.body.append(element, outside);
    const root = createRoot(element);
    let finish!: (result: SearchRenameResult) => void;
    const notify = vi.fn();
    const rename = vi.fn(
      () =>
        new Promise<SearchRenameResult>((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () =>
      root.render(
        createElement(SearchRenameRow, {
          workspaceSession: 3,
          sourcePath: "/a.md",
          originalName: "a.md",
          label: "Rename a.md",
          busyMessage: "busy",
          staleMessage: "stale",
          renameResultItem: rename,
          sourceIsCurrent: () => true,
          interactionIsCurrent: () => true,
          sessionIsCurrent: () => sessionCurrent,
          onFailureAfterExit: notify,
          onComplete: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    const input = element.querySelector("input")!;
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    act(() => root.unmount());
    outside.focus();
    await act(async () =>
      finish({ kind: "failed", workspaceSession: 3, message: "name conflict" }),
    );
    expect(notify.mock.calls).toEqual(sessionCurrent ? [["name conflict"]] : []);
    expect(document.activeElement).toBe(outside);
    element.remove();
    outside.remove();
  },
);
