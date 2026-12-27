// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  WorkspaceSearchResults,
  type WorkspaceSearchRenameHandle,
} from "../../src/components/WorkspaceSearch/WorkspaceSearchResults";
import type { SearchRenameResult } from "../../src/components/WorkspaceSearch/SearchRenameRow";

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
