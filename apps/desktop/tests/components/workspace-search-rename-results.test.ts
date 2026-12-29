// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  WorkspaceSearchResults,
  type WorkspaceSearchRenameHandle,
} from "../../src/components/WorkspaceSearch/WorkspaceSearchResults";
import type { SearchRenameResult } from "../../src/components/WorkspaceSearch/SearchRenameRow";
import type { WorkspaceSearchGroup } from "../../src/app/search/workspace-search-types";

vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("keeps a search rename inline through refresh and focuses the next matching result", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const handle = createRef<WorkspaceSearchRenameHandle>();
  let resolve!: (result: SearchRenameResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<SearchRenameResult>((done) => {
        resolve = done;
      }),
  );
  let paths = ["/notes/alpha.md", "/notes/bravo.md"];
  const port = {
    renameResultItem: rename,
    sourceIsCurrent: (_session: number, path: string) => paths.includes(path),
    sessionIsCurrent: (session: number) => session === 7,
    onFailureAfterExit: vi.fn(),
    busyMessage: "busy",
    staleMessage: "stale",
  };
  const render = () =>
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
        } as never,
        activePath: null,
        query: "a",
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
    );
  await act(async () => render());
  (element.querySelector('[data-search-path="/notes/alpha.md"]') as HTMLButtonElement).focus();
  await act(async () => {
    expect(handle.current!.requestRename(7, "/notes/alpha.md")).toBe(true);
  });
  const input = element.querySelector("input")!;
  expect(input.value).toBe("alpha.md");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(rename).toHaveBeenCalledTimes(1);
  paths = ["/notes/xyz.md", "/notes/bravo.md"];
  await act(async () => render());
  expect(element.querySelector("input")).toBe(input);
  await act(async () =>
    resolve({ kind: "applied", workspaceSession: 7, affectedPath: "/notes/xyz.md" }),
  );
  expect(element.querySelector("input")).toBeNull();
  expect(document.activeElement).toBe(
    element.querySelector('[data-search-path="/notes/bravo.md"]'),
  );
  act(() => root.unmount());
  element.remove();
});

it("keeps retained rows disabled and inert while a first-save recheck runs", async () => {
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
    renameResultItem: vi.fn(() => new Promise<SearchRenameResult>(() => {})),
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
  await act(async () => render(true));
  const rows = Array.from(element.querySelectorAll<HTMLButtonElement>("button[data-search-row]"));
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect(rows.every((row) => row.disabled && row.getAttribute("aria-disabled") === "true")).toBe(
    true,
  );
  expect(handle.current?.requestRename(7, "/notes/a.md")).toBe(false);
  for (const row of rows) {
    await act(async () => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
  }
  expect(onOpenFile).not.toHaveBeenCalled();
  expect(onOpenMatch).not.toHaveBeenCalled();
  expect(onFileContextMenu).not.toHaveBeenCalled();
  expect(onEscape).not.toHaveBeenCalled();

  await act(async () => render(false));
  const activeRows = Array.from(
    element.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
  );
  expect(activeRows.every((row) => !row.disabled)).toBe(true);
  const matchRow = activeRows.at(-1)!;
  expect(matchRow.dataset.searchAnchor).toBeDefined();
  await act(async () => matchRow.click());
  expect(onOpenMatch).toHaveBeenCalledOnce();
  act(() => root.unmount());
  element.remove();
});

it("drops a pending search rename when reverification starts instead of committing it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const handle = createRef<WorkspaceSearchRenameHandle>();
  let resolve!: (result: SearchRenameResult) => void;
  const rename = vi.fn(
    () =>
      new Promise<SearchRenameResult>((done) => {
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
