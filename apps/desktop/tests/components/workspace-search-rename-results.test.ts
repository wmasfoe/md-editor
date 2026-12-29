// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { FileTreeActionResult } from "../../src/app/files/file-tree-action-results";
import {
  WorkspaceSearchResults,
  type WorkspaceSearchRenameHandle,
} from "../../src/components/WorkspaceSearch/WorkspaceSearchResults";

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
