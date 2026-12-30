// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { FileTreeActionResult } from "../../src/app/files/file-tree-action-results";
import {
  WorkspaceSearchResults,
  type WorkspaceSearchRenameHandle,
} from "../../src/components/WorkspaceSearch/WorkspaceSearchResults";
import type { WorkspaceSearchGroup } from "../../src/app/search/workspace-search-types";

vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const alpha = "/notes/alpha.md";
const bravo = "/notes/bravo.md";
const renamed = "/notes/xyz.md";
const workspaceSession = 7;

async function mountSearchRename() {
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const handle = createRef<WorkspaceSearchRenameHandle>();
  const receipt = Promise.withResolvers<FileTreeActionResult>();
  const rename = vi.fn(() => receipt.promise);
  let paths = [alpha, bravo];
  let query = "a";
  const port = {
    renameResultItem: rename,
    sourceIsCurrent: (_session: number, path: string) => paths.includes(path),
    sessionIsCurrent: (session: number) => session === workspaceSession,
    onFailureAfterExit: vi.fn(),
    busyMessage: "busy",
    staleMessage: "stale",
  };
  const render = () =>
    act(async () =>
      root.render(
        createElement(WorkspaceSearchResults, {
          rootPath: "/notes",
          tree: {
            kind: "directory",
            path: "/notes",
            name: "notes",
            children: paths.map((path) => ({
              kind: "markdown",
              path,
              name: path.split("/").at(-1)!,
            })),
          },
          activePath: null,
          query,
          caseSensitive: false,
          groups: [],
          progress: null,
          status: "complete",
          onOpenFile: vi.fn(),
          onOpenMatch: vi.fn(),
          onEscape: vi.fn(),
          renamePort: port,
          renameRef: handle,
        }),
      ),
    );
  const row = (path: string) =>
    element.querySelector<HTMLButtonElement>(`[data-search-path="${path}"]`);
  const input = () => element.querySelector("input");
  await render();

  return {
    row,
    input,
    rename,
    async startRename(path: string) {
      row(path)?.focus();
      await act(async () => {
        expect(handle.current!.requestRename(workspaceSession, path)).toBe(true);
      });
    },
    async setQuery(next: string) {
      query = next;
      await render();
    },
    async refresh() {
      paths = [renamed, bravo];
      await render();
    },
    submit() {
      return act(async () =>
        input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
    },
    finish() {
      return act(async () =>
        receipt.resolve({ kind: "applied", workspaceSession, affectedPath: renamed }),
      );
    },
    async dispose() {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

it("trims padding for filename matching and renders no filenames for whitespace alone", async () => {
  const search = await mountSearchRename();
  try {
    await search.setQuery("  ALPHA  ");
    expect(search.row(alpha)).not.toBeNull();
    expect(search.row(bravo)).toBeNull();
    await search.setQuery("   ");
    expect(search.row(alpha)).toBeNull();
    expect(search.row(bravo)).toBeNull();
  } finally {
    await search.dispose();
  }
});

it("keeps a search rename inline through refresh and focuses the next matching result", async () => {
  const search = await mountSearchRename();
  try {
    search.row(alpha)!.focus();
    search
      .row(alpha)!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(search.row(bravo));
    search
      .row(bravo)!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(document.activeElement).toBe(search.row(alpha));

    await search.startRename(alpha);
    const input = search.input();
    expect(input?.value).toBe("alpha.md");
    for (const key of ["ArrowUp", "ArrowDown"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      input!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    expect(search.rename).not.toHaveBeenCalled();
    await search.submit();
    expect(search.rename).toHaveBeenCalledTimes(1);
    await search.refresh();
    expect(search.input()).toBe(input);
    await search.finish();
    expect(search.input()).toBeNull();
    expect(document.activeElement).toBe(search.row(bravo));
  } finally {
    await search.dispose();
  }
});

it("preserves focus on retained rows while blocking activation until verification restores them", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const onOpenFile = vi.fn();
  const onOpenMatch = vi.fn();
  const onFileContextMenu = vi.fn();
  const onEscape = vi.fn();
  const handle = createRef<WorkspaceSearchRenameHandle>();
  const port = {
    renameResultItem: vi.fn(() => new Promise<FileTreeActionResult>(() => {})),
    sourceIsCurrent: () => true,
    sessionIsCurrent: () => true,
    onFailureAfterExit: vi.fn(),
    busyMessage: "busy",
    staleMessage: "stale",
  };
  const group: WorkspaceSearchGroup = {
    id: "file:/notes/a.md",
    path: "/notes/a.md",
    source: { kind: "disk", filePath: "/notes/a.md", version: "v" },
    matches: [
      {
        from: 0,
        to: 6,
        line: 1,
        context: { text: "needle", from: 0, leadingClipped: false, trailingClipped: false },
      },
    ],
    totalMatches: 1,
  };
  const render = (reverifying: boolean) =>
    root.render(
      createElement(WorkspaceSearchResults, {
        rootPath: "/notes",
        tree: {
          kind: "directory",
          path: "/notes",
          name: "notes",
          children: [{ kind: "markdown", path: "/notes/a.md", name: "a.md" }],
        } as never,
        activePath: null,
        query: "a",
        caseSensitive: false,
        groups: [group],
        progress: null,
        status: "complete",
        reverifying,
        onOpenFile,
        onOpenMatch,
        onFileContextMenu,
        onEscape,
        renamePort: port,
        renameRef: handle,
      }),
    );
  await act(async () => render(false));
  const initialRows = Array.from(
    element.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
  );
  expect(initialRows.length).toBeGreaterThanOrEqual(4);
  const matchRow = initialRows.at(-1)!;
  expect(matchRow.dataset.searchAnchor).toBeDefined();
  matchRow.focus();
  expect(document.activeElement).toBe(matchRow);

  await act(async () => render(true));
  const retainedRows = Array.from(
    element.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
  );
  expect(retainedRows).toHaveLength(initialRows.length);
  expect(
    retainedRows.every((row) => !row.disabled && row.getAttribute("aria-disabled") === "true"),
  ).toBe(true);
  expect(document.activeElement).toBe(matchRow);

  const matchIndex = retainedRows.indexOf(matchRow);
  await act(async () => {
    const arrowUp = new KeyboardEvent("keydown", {
      key: "ArrowUp",
      bubbles: true,
      cancelable: true,
    });
    matchRow.dispatchEvent(arrowUp);
    expect(arrowUp.defaultPrevented).toBe(true);
  });
  expect(document.activeElement).toBe(retainedRows[matchIndex - 1]);
  await act(async () => {
    retainedRows[matchIndex - 1]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
  expect(document.activeElement).toBe(matchRow);

  for (const row of retainedRows) {
    await act(async () => {
      for (const key of ["Enter", " "]) {
        const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        row.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        const up = new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true });
        row.dispatchEvent(up);
        expect(up.defaultPrevented).toBe(true);
      }
      const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      row.dispatchEvent(mouseDown);
      expect(mouseDown.defaultPrevented).toBe(true);
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      row.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      const context = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      row.dispatchEvent(context);
      expect(context.defaultPrevented).toBe(true);
    });
  }
  expect(onOpenFile).not.toHaveBeenCalled();
  expect(onOpenMatch).not.toHaveBeenCalled();
  expect(onFileContextMenu).not.toHaveBeenCalled();
  expect(handle.current?.requestRename(7, "/notes/a.md")).toBe(false);

  await act(async () => {
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    matchRow.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
  });
  expect(onEscape).toHaveBeenCalledOnce();

  await act(async () => render(false));
  const restoredRows = Array.from(
    element.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
  );
  expect(
    restoredRows.every((row) => !row.disabled && row.getAttribute("aria-disabled") === null),
  ).toBe(true);
  await act(async () => restoredRows.at(-1)!.click());
  expect(onOpenMatch).toHaveBeenCalledOnce();
  await act(async () => {
    restoredRows[1]!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  expect(onFileContextMenu).toHaveBeenCalledOnce();
  await act(async () => restoredRows[1]!.click());
  expect(onOpenFile).toHaveBeenCalledOnce();
  act(() => root.unmount());
  element.remove();
});

it("does not take focus from an element that already owns it when retained results update", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  const outside = document.createElement("button");
  document.body.append(outside, element);
  outside.focus();
  const root = createRoot(element);
  const onOpenMatch = vi.fn();
  const onOpenFile = vi.fn();
  const group: WorkspaceSearchGroup = {
    id: "file:/notes/a.md",
    path: "/notes/a.md",
    source: { kind: "disk", filePath: "/notes/a.md", version: "v" },
    matches: [
      {
        from: 0,
        to: 6,
        line: 1,
        context: { text: "needle", from: 0, leadingClipped: false, trailingClipped: false },
      },
    ],
    totalMatches: 1,
  };
  const render = (reverifying: boolean) =>
    root.render(
      createElement(WorkspaceSearchResults, {
        rootPath: "/notes",
        tree: {
          kind: "directory",
          path: "/notes",
          name: "notes",
          children: [{ kind: "markdown", path: "/notes/a.md", name: "a.md" }],
        } as never,
        activePath: null,
        query: "a",
        caseSensitive: false,
        groups: [group],
        progress: null,
        status: "complete",
        reverifying,
        onOpenFile,
        onOpenMatch,
        onEscape: vi.fn(),
      }),
    );
  await act(async () => render(false));
  await act(async () => render(true));
  expect(document.activeElement).toBe(outside);
  const retainedRow = element.querySelector<HTMLButtonElement>("button[data-search-row]")!;
  await act(async () => {
    retainedRow.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    retainedRow.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(document.activeElement).toBe(outside);
  expect(onOpenFile).not.toHaveBeenCalled();
  expect(onOpenMatch).not.toHaveBeenCalled();
  await act(async () => render(false));
  expect(document.activeElement).toBe(outside);
  act(() => root.unmount());
  outside.remove();
  element.remove();
});

it("drops a pending search rename when reverification starts instead of committing it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const handle = createRef<WorkspaceSearchRenameHandle>();
  let resolve!: (result: FileTreeActionResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<FileTreeActionResult>((done) => {
        resolve = done;
      }),
  );
  const port = {
    renameResultItem: rename,
    sourceIsCurrent: (_session: number, path: string) => path === "/notes/a.md",
    sessionIsCurrent: (session: number) => session === 7,
    onFailureAfterExit: vi.fn(),
    busyMessage: "busy",
    staleMessage: "stale",
  };
  const render = (reverifying: boolean) =>
    root.render(
      createElement(WorkspaceSearchResults, {
        rootPath: "/notes",
        tree: {
          kind: "directory",
          path: "/notes",
          name: "notes",
          children: [{ kind: "markdown", path: "/notes/a.md", name: "a.md" }],
        } as never,
        activePath: null,
        query: "a",
        caseSensitive: false,
        groups: [],
        progress: null,
        status: "complete",
        reverifying,
        onOpenFile: vi.fn(),
        onOpenMatch: vi.fn(),
        onEscape: vi.fn(),
        renamePort: port,
        renameRef: handle,
      }),
    );
  await act(async () => render(false));
  await act(async () => {
    expect(handle.current?.requestRename(7, "/notes/a.md")).toBe(true);
  });
  const input = element.querySelector("input")!;
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(rename).toHaveBeenCalledOnce();
  await act(async () => render(true));
  expect(element.querySelector("input")).toBeNull();
  await act(async () =>
    resolve({ kind: "applied", workspaceSession: 7, affectedPath: "/notes/a.md" }),
  );
  expect(element.querySelector("input")).toBeNull();
  await act(async () => render(false));
  expect(element.querySelector("input")).toBeNull();
  expect(port.onFailureAfterExit).not.toHaveBeenCalled();
  act(() => root.unmount());
  element.remove();
});

it.each([false, true])(
  "clears a rename on whitespace, including while saving (%s)",
  async (submit) => {
    const search = await mountSearchRename();
    try {
      await search.startRename(alpha);
      if (submit) await search.submit();
      await search.setQuery(" \t ");
      expect(search.input()).toBeNull();
      await search.setQuery("a");
      expect(search.input()).toBeNull();
      await search.startRename(bravo);
      await search.finish();
      expect(search.input()?.value).toBe("bravo.md");
      expect(search.rename).toHaveBeenCalledTimes(Number(submit));
    } finally {
      await search.dispose();
    }
  },
);
