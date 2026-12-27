import { describe, expect, it, vi } from "vitest";
import { commitWorkspaceNavigation as commitSearch } from "../../../src/app/controller/workspace-navigation-commit";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import {
  beginWorkspaceNavigation,
  commitWorkspaceNavigation,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  ownsWorkspaceNavigation,
  useFileTreeStore,
  type WorkspaceNavigationIntent,
} from "../../../src/app/stores/file-tree-store";

const folder = (rootPath: string) => ({
  rootPath,
  rootName: rootPath,
  tree: { kind: "directory" as const, path: rootPath, name: rootPath, children: [] },
});

describe("workspace navigation synchronous notifications", () => {
  it("does not allow a document subscriber to supersede a committed replacement", () => {
    useFileTreeStore.setState({ folder: folder("/before") });
    runtime.document.replaceDocument(
      { filePath: "/before/a.md", markdown: "a", savedMarkdown: "a" },
      { kind: "command", commandId: "fixture" },
    );
    const intent = beginWorkspaceNavigation();
    const version = getWorkspaceUserNavigationVersion();
    let nested: WorkspaceNavigationIntent | undefined;
    const guard = vi.fn((action: () => boolean) => action());
    const confirm = vi.fn();
    const save = vi.fn();
    const unsubscribe = runtime.document.subscribeSnapshot(() => {
      nested = beginWorkspaceNavigation();
      if (ownsWorkspaceNavigation(nested)) {
        confirm();
        save();
        guard(() => true);
      }
      endWorkspaceNavigation(nested);
    });
    try {
      const applied = guard(() =>
        commitWorkspaceNavigation(intent, folder("/after"), () => {
          const result = runtime.document.replaceDocument(
            { filePath: "/after/b.md", markdown: "b", savedMarkdown: "b" },
            { kind: "command", commandId: "fixture" },
          );
          return result.status === "applied";
        }),
      );
      expect(applied).toBe(true);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(confirm).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(runtime.document.getSnapshot().filePath).toBe("/after/b.md");
      expect(useFileTreeStore.getState().folder?.rootPath).toBe("/after");
      expect(nested && ownsWorkspaceNavigation(nested)).toBe(false);
      expect(getWorkspaceUserNavigationVersion()).toBe(version);
    } finally {
      unsubscribe();
      if (nested) endWorkspaceNavigation(nested);
      endWorkspaceNavigation(intent);
    }
  });
  it("keeps the outer intent when a workspace subscriber attempts a new navigation", () => {
    useFileTreeStore.setState({ folder: folder("/before") });
    const intent = beginWorkspaceNavigation();
    const version = getWorkspaceUserNavigationVersion();
    let nested: WorkspaceNavigationIntent | undefined;
    const unsubscribe = useFileTreeStore.subscribe(({ folder: current }) => {
      if (current?.rootPath === "/after") {
        nested = beginWorkspaceNavigation();
        endWorkspaceNavigation(nested);
      }
    });
    try {
      expect(commitWorkspaceNavigation(intent, folder("/after"), () => true)).toBe(true);
      expect(nested && ownsWorkspaceNavigation(nested)).toBe(false);
      expect(getWorkspaceUserNavigationVersion()).toBe(version);
      expect(useFileTreeStore.getState().folder?.rootPath).toBe("/after");
    } finally {
      unsubscribe();
      endWorkspaceNavigation(intent);
    }
  });

  it("releases its synchronous state after an exception and accepts later user navigation", () => {
    const intent = beginWorkspaceNavigation();
    expect(() =>
      commitWorkspaceNavigation(intent, undefined, () => {
        throw new Error("replacement failed");
      }),
    ).toThrow("replacement failed");
    endWorkspaceNavigation(intent);
    const next = beginWorkspaceNavigation();
    expect(ownsWorkspaceNavigation(next)).toBe(true);
    endWorkspaceNavigation(next);
  });

  it("allows a later user navigation to supersede an asynchronous preparation", () => {
    const older = beginWorkspaceNavigation();
    const newer = beginWorkspaceNavigation();
    const replace = vi.fn(() => true);
    expect(commitWorkspaceNavigation(older, undefined, replace)).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(ownsWorkspaceNavigation(newer)).toBe(true);
    endWorkspaceNavigation(newer);
  });

  it.each(["search", "return"])("rejects reentry during a %s document replacement", (_kind) => {
    runtime.document.replaceDocument(
      { filePath: "/before/a.md", markdown: "a", savedMarkdown: "a" },
      { kind: "command", commandId: "fixture" },
    );
    const version = getWorkspaceUserNavigationVersion();
    let nested: WorkspaceNavigationIntent | undefined;
    const unsubscribe = runtime.document.subscribeSnapshot(() => {
      nested = beginWorkspaceNavigation();
    });
    const guard = vi.fn((action: () => boolean) => action());
    try {
      const result = commitSearch({
        expectedWorkspaceSession: useFileTreeStore.getState().workspaceSession,
        commit: guard,
        isCurrent: () => true,
        replace: () =>
          runtime.document.replaceDocument(
            { filePath: "/after/b.md", markdown: "b", savedMarkdown: "b" },
            { kind: "command", commandId: "fixture" },
          ).status === "applied",
      });
      expect(result).toBe("applied");
      expect(nested && ownsWorkspaceNavigation(nested)).toBe(false);
      expect(getWorkspaceUserNavigationVersion()).toBe(version);
      expect(guard).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      if (nested) endWorkspaceNavigation(nested);
    }
  });
});
