// @vitest-environment jsdom
import type { FileTreeActionResult } from "../../src/app/files/file-tree-action-results";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SearchRenameRow } from "../../src/components/WorkspaceSearch/SearchRenameRow";

it.each([
  ["held Enter", true, true],
  ["stale interaction", false, false],
] as const)("does not submit a rename from %s", async (_scenario, repeat, current) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const rename = vi.fn(async () => ({ kind: "unchanged" as const, workspaceSession: 3 }));
  const complete = vi.fn();
  const interactionIsCurrent = vi.fn((): boolean => current);
  try {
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
          interactionIsCurrent,
          sessionIsCurrent: () => true,
          onFailureAfterExit: vi.fn(),
          onComplete: complete,
          onCancel: vi.fn(),
        }),
      ),
    );
    const input = element.querySelector("input")!;
    const enter = { key: "Enter", bubbles: true, cancelable: true };
    const event = new KeyboardEvent("keydown", { ...enter, repeat });
    await act(async () => input.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(rename).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(element.querySelector('[role="alert"]')).toBeNull();

    interactionIsCurrent.mockReturnValue(true);
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", enter)));
    expect(rename).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps a failed rename editable and submits only once while pending", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let finish!: (result: FileTreeActionResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<FileTreeActionResult>((resolve) => {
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
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "fixed.md",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("fixed.md");
  expect(input.getAttribute("aria-invalid")).toBe("false");
  expect(input.hasAttribute("aria-describedby")).toBe(false);
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(rename).toHaveBeenCalledOnce();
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
  let finish!: (result: FileTreeActionResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<FileTreeActionResult>((resolve) => {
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
    let finish!: (result: FileTreeActionResult) => void;
    const notify = vi.fn();
    const rename = vi.fn(
      () =>
        new Promise<FileTreeActionResult>((resolve) => {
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

it("does not attach a late failure to a newer input value", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let finish!: (result: FileTreeActionResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<FileTreeActionResult>((resolve) => {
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
        sessionIsCurrent: () => true,
        onFailureAfterExit: vi.fn(),
        onComplete: vi.fn(),
        onCancel: vi.fn(),
      }),
    ),
  );
  const input = element.querySelector("input")!;
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "new.md",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => finish({ kind: "failed", workspaceSession: 3, message: "old conflict" }));
  expect(input.value).toBe("new.md");
  expect(input.getAttribute("aria-invalid")).toBe("false");
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(input);
  act(() => root.unmount());
  element.remove();
});

it.each(["failed", "busy"] as const)(
  "ignores %s after an edit changes back to its submitted value",
  async (kind) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const replies: Array<(result: FileTreeActionResult) => void> = [];
    const rename = vi.fn(
      () =>
        new Promise<FileTreeActionResult>((resolve) => {
          replies.push(resolve);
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
          sessionIsCurrent: () => true,
          onFailureAfterExit: vi.fn(),
          onComplete: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    const input = element.querySelector("input")!;
    const edit = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await edit("b.md");
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await edit("c.md");
    await edit("b.md");
    const result: FileTreeActionResult =
      kind === "failed"
        ? { kind, workspaceSession: 3, message: "conflict" }
        : { kind, workspaceSession: 3 };
    await act(async () => replies[0]!(result));
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(document.activeElement).toBe(input);
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(rename).toHaveBeenCalledTimes(2);
    await act(async () => replies[1]!(result));
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      kind === "failed" ? "conflict" : "busy",
    );
    expect(document.activeElement).toBe(input);
    act(() => root.unmount());
    element.remove();
  },
);
