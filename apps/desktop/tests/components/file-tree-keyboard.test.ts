/**
 * @file file-tree-keyboard.test.ts
 * @description
 * A3 文件树键盘交互纯逻辑：可见行展平、方向键移动、平台键位匹配、
 * 焦点回退与删除后的焦点候选。
 */
import { describe, expect, it } from "vitest";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { findFileTreeNode } from "../../src/app/files/file-tree-mutations";
import {
  collectVisibleFileTreeRows,
  createFileTreeFocusLookup,
  findFileTreeAncestor,
  indexVisibleFileTreeRows,
  resolveFileTreeFocusFallback,
  resolveFileTreeNavigation,
  resolveFileTreeRowKey,
  resolveFocusCandidatesAfterRemoval,
  type FileTreeRowKeyInput,
  type VisibleFileTreeRow,
} from "../../src/components/FileTreePanel/file-tree-keyboard";

const ROOT = "/work";

const tree: MarkdownFileTreeNode = {
  kind: "directory",
  name: "工作区超长根目录名称 workspace-root-name",
  path: ROOT,
  children: [
    { kind: "markdown", name: "readme.md", path: `${ROOT}/readme.md` },
    {
      kind: "directory",
      name: "notes",
      path: `${ROOT}/notes`,
      children: [
        {
          kind: "markdown",
          name: "非常长的中文文件名-very-long-english-file-name.md",
          path: `${ROOT}/notes/非常长的中文文件名-very-long-english-file-name.md`,
        },
        {
          kind: "directory",
          name: "deep",
          path: `${ROOT}/notes/deep`,
          children: [{ kind: "markdown", name: "deep.md", path: `${ROOT}/notes/deep/deep.md` }],
        },
      ],
    },
    { kind: "directory", name: "empty", path: `${ROOT}/empty`, children: [] },
    { kind: "asset", name: "cover.png", path: `${ROOT}/cover.png` },
  ],
};

const ALL_ROWS = collectVisibleFileTreeRows(tree, new Set());
const LONG_FILE = `${ROOT}/notes/非常长的中文文件名-very-long-english-file-name.md`;

function rowByPath(path: string): VisibleFileTreeRow {
  const row = ALL_ROWS.find((candidate) => candidate.path === path);
  if (!row) throw new Error(`missing row ${path}`);
  return row;
}

describe("collectVisibleFileTreeRows", () => {
  it.each([null, undefined])(
    "treats unloaded children (%s) as a leaf for navigation",
    (children) => {
      const boundary = {
        kind: "directory",
        name: "boundary",
        path: `${ROOT}/boundary`,
        children,
      } as const;
      const rows = collectVisibleFileTreeRows({ ...tree, children: [boundary] }, new Set());
      const index = indexVisibleFileTreeRows(rows);
      expect(rows[1]).toMatchObject({ isExpandable: false, isExpanded: false });
      expect(resolveFileTreeNavigation(rows, index, boundary.path, "right")).toBeNull();
      expect(resolveFileTreeNavigation(rows, index, boundary.path, "left")).toEqual({
        kind: "focus",
        path: ROOT,
      });
    },
  );

  it("flattens the expanded tree in visual depth-first order and records parent paths", () => {
    expect(ALL_ROWS.map((row) => row.path)).toEqual([
      ROOT,
      `${ROOT}/readme.md`,
      `${ROOT}/notes`,
      LONG_FILE,
      `${ROOT}/notes/deep`,
      `${ROOT}/notes/deep/deep.md`,
      `${ROOT}/empty`,
      `${ROOT}/cover.png`,
    ]);

    expect(rowByPath(ROOT)).toMatchObject({
      parentPath: null,
      isExpanded: true,
    });
    expect(rowByPath(LONG_FILE)).toMatchObject({
      parentPath: `${ROOT}/notes`,
      isExpandable: false,
    });
    expect(rowByPath(`${ROOT}/empty`)).toMatchObject({
      parentPath: ROOT,
      isExpandable: false,
    });
  });

  it("omits descendants of collapsed directories", () => {
    const rows = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    expect(rows.map((row) => row.path)).toEqual([
      ROOT,
      `${ROOT}/readme.md`,
      `${ROOT}/notes`,
      `${ROOT}/empty`,
      `${ROOT}/cover.png`,
    ]);
    expect(rows.find((row) => row.path === `${ROOT}/notes`)?.isExpanded).toBe(false);
  });

  it("collapsing the root leaves only the root row visible", () => {
    const rows = collectVisibleFileTreeRows(tree, new Set([ROOT]));
    expect(rows.map((row) => row.path)).toEqual([ROOT]);
  });
});

function navigate(
  rows: ReturnType<typeof collectVisibleFileTreeRows>,
  path: string,
  direction: Parameters<typeof resolveFileTreeNavigation>[3],
) {
  return resolveFileTreeNavigation(rows, indexVisibleFileTreeRows(rows), path, direction);
}

describe("resolveFileTreeNavigation", () => {
  it("moves up/down only across visible rows and clamps at both ends", () => {
    expect(navigate(ALL_ROWS, `${ROOT}/readme.md`, "up")).toEqual({
      kind: "focus",
      path: ROOT,
    });
    expect(navigate(ALL_ROWS, ROOT, "up")).toBeNull();
    expect(navigate(ALL_ROWS, ROOT, "down")).toEqual({
      kind: "focus",
      path: `${ROOT}/readme.md`,
    });
    expect(navigate(ALL_ROWS, `${ROOT}/cover.png`, "down")).toBeNull();
  });

  it("skips hidden descendants when navigating down from a collapsed folder", () => {
    const rows = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    expect(navigate(rows, `${ROOT}/notes`, "down")).toEqual({
      kind: "focus",
      path: `${ROOT}/empty`,
    });
  });

  it("Right expands a collapsed folder, enters first child when expanded, and does nothing on leaves", () => {
    const rows = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    expect(navigate(rows, `${ROOT}/notes`, "right")).toEqual({
      kind: "expand",
      path: `${ROOT}/notes`,
    });
    expect(navigate(ALL_ROWS, `${ROOT}/notes`, "right")).toEqual({
      kind: "focus",
      path: LONG_FILE,
    });
    expect(navigate(ALL_ROWS, `${ROOT}/readme.md`, "right")).toBeNull();
    expect(navigate(ALL_ROWS, `${ROOT}/empty`, "right")).toBeNull();
  });

  it("Left collapses an expanded folder, otherwise moves to the parent, and stops at root", () => {
    expect(navigate(ALL_ROWS, `${ROOT}/notes`, "left")).toEqual({
      kind: "collapse",
      path: `${ROOT}/notes`,
    });
    expect(navigate(ALL_ROWS, LONG_FILE, "left")).toEqual({
      kind: "focus",
      path: `${ROOT}/notes`,
    });
    expect(navigate(ALL_ROWS, `${ROOT}/empty`, "left")).toEqual({
      kind: "focus",
      path: ROOT,
    });
    expect(navigate(ALL_ROWS, ROOT, "left")).toEqual({
      kind: "collapse",
      path: ROOT,
    });
    const collapsedRoot = collectVisibleFileTreeRows(tree, new Set([ROOT]));
    expect(navigate(collapsedRoot, ROOT, "left")).toBeNull();
  });

  it("Home/End move to the first/last visible row", () => {
    expect(navigate(ALL_ROWS, `${ROOT}/notes`, "first")).toEqual({
      kind: "focus",
      path: ROOT,
    });
    expect(navigate(ALL_ROWS, `${ROOT}/notes`, "last")).toEqual({
      kind: "focus",
      path: `${ROOT}/cover.png`,
    });
  });
});

const baseKey: FileTreeRowKeyInput = {
  key: "Enter",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  platform: "mac",
  isRenamable: true,
};

describe("resolveFileTreeRowKey", () => {
  it("macOS: unmodified Return renames renamable rows and activates non-renamable rows", () => {
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "mac" })).toEqual({
      action: "rename",
      preventDefault: true,
      ignoreRepeat: true,
    });
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "mac", isRenamable: false })).toEqual({
      action: "activate",
      preventDefault: true,
      ignoreRepeat: true,
    });
  });

  it("macOS: Cmd+Down opens; extra modifiers or Control+Down are ignored", () => {
    expect(
      resolveFileTreeRowKey({
        ...baseKey,
        platform: "mac",
        key: "ArrowDown",
        metaKey: true,
      }),
    ).toEqual({ action: "activate", preventDefault: true, ignoreRepeat: true });

    expect(
      resolveFileTreeRowKey({
        ...baseKey,
        platform: "mac",
        key: "ArrowDown",
        metaKey: true,
        shiftKey: true,
      }),
    ).toBeNull();
    expect(
      resolveFileTreeRowKey({
        ...baseKey,
        platform: "mac",
        key: "ArrowDown",
        ctrlKey: true,
      }),
    ).toBeNull();
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "mac", key: "F2" })).toBeNull();
  });

  it("Windows/Linux: Enter opens, F2 renames renamable rows, modifiers are excluded", () => {
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "windows" })).toEqual({
      action: "activate",
      preventDefault: true,
      ignoreRepeat: true,
    });
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "linux", key: "F2" })).toEqual({
      action: "rename",
      preventDefault: true,
      ignoreRepeat: true,
    });
    expect(
      resolveFileTreeRowKey({ ...baseKey, platform: "windows", key: "F2", isRenamable: false }),
    ).toEqual({ action: "none", preventDefault: true, ignoreRepeat: true });
    expect(resolveFileTreeRowKey({ ...baseKey, platform: "linux", shiftKey: true })).toBeNull();
    expect(
      resolveFileTreeRowKey({ ...baseKey, platform: "windows", key: "F2", metaKey: true }),
    ).toBeNull();
    expect(
      resolveFileTreeRowKey({ ...baseKey, platform: "windows", key: "ArrowDown", metaKey: true }),
    ).toBeNull();
  });

  it("Space activates on every platform without modifiers, and only once per press", () => {
    for (const platform of ["mac", "windows", "linux"] as const) {
      expect(resolveFileTreeRowKey({ ...baseKey, platform, key: " " })).toEqual({
        action: "activate",
        preventDefault: true,
        ignoreRepeat: true,
      });
      expect(resolveFileTreeRowKey({ ...baseKey, platform, key: " ", shiftKey: true })).toBeNull();
    }
  });

  it("arrows and Home/End require no modifiers; IME composition and modified keys are left alone", () => {
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]) {
      expect(resolveFileTreeRowKey({ ...baseKey, key })).toMatchObject({
        action: "move",
        preventDefault: true,
        ignoreRepeat: false,
      });
      expect(resolveFileTreeRowKey({ ...baseKey, key, altKey: true })).toBeNull();
      expect(resolveFileTreeRowKey({ ...baseKey, key, shiftKey: true })).toBeNull();
    }
    expect(resolveFileTreeRowKey({ ...baseKey, isComposing: true })).toBeNull();
    expect(resolveFileTreeRowKey({ ...baseKey, key: "Escape" })).toEqual({
      action: "escape",
      preventDefault: false,
      ignoreRepeat: true,
    });
    expect(resolveFileTreeRowKey({ ...baseKey, key: "Escape", metaKey: true })).toBeNull();
  });

  it("returns repeat markers for one-shot actions so key repeat cannot duplicate activation", () => {
    expect(resolveFileTreeRowKey({ ...baseKey, key: "Enter", platform: "mac" })).toMatchObject({
      action: "rename",
      ignoreRepeat: true,
    });
    expect(resolveFileTreeRowKey({ ...baseKey, key: " ", platform: "windows" })).toMatchObject({
      action: "activate",
      ignoreRepeat: true,
    });
  });
});

describe("focus restoration helpers", () => {
  it.each([
    ["windows", String.raw`C:\docs\notes`, String.raw`\\?\C:\Docs\NOTES\buried\a.md`],
    ["windows", String.raw`\\server\share\notes`, "//server/share/notes/buried/a.md"],
    ["posix", String.raw`/docs/with\slash`, String.raw`/docs/with\slash/buried/a.md`],
  ] as const)(
    "matches the closest %s ancestor and returns its original DOM path",
    (pathStyle, path, lostPath) => {
      const row = { path, parentPath: null, isExpanded: false, isExpandable: true };
      expect(
        resolveFileTreeFocusFallback({
          rows: [row, ALL_ROWS[0]!],
          previousRows: [],
          lostPath,
          activeFilePath: null,
          pathStyle,
        }),
      ).toBe(path);
      expect(
        findFileTreeAncestor(createFileTreeFocusLookup([path], pathStyle), lostPath, pathStyle),
      ).toBe(path);
    },
  );

  it("prefers Windows case-exact rows and falls back to an unambiguous ancestor", () => {
    const root = String.raw`C:\Docs`;
    const upper = `${root}\\NOTES`;
    const lower = `${root}\\notes`;
    const lookup = createFileTreeFocusLookup([root, upper, lower], "windows");
    expect(lookup("C:/Docs/NOTES")).toBe(upper);
    expect(lookup("C:/DOCS/Notes")).toBeUndefined();
    expect(findFileTreeAncestor(lookup, "C:/DOCS/Notes/a.md", "windows")).toBe(root);
    expect(createFileTreeFocusLookup(["/docs/notes"], "posix")("/docs/Notes")).toBeUndefined();
  });

  it("initial tab stop prefers the visible current file, otherwise root", () => {
    const collapsed = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    for (const [rows, activeFilePath, expected] of [
      [ALL_ROWS, LONG_FILE, LONG_FILE],
      [ALL_ROWS, "/elsewhere/hidden.md", ROOT],
      [collapsed, LONG_FILE, ROOT],
    ] as const) {
      expect(
        resolveFileTreeFocusFallback({ rows, previousRows: [], lostPath: null, activeFilePath }),
      ).toBe(expected);
    }
  });

  it("falls back to nearest visible ancestor when the focused descendant is hidden/removed", () => {
    const collapsed = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    expect(
      resolveFileTreeFocusFallback({
        rows: collapsed,
        previousRows: ALL_ROWS,
        lostPath: `${ROOT}/notes/deep/deep.md`,
        activeFilePath: `${ROOT}/readme.md`,
      }),
    ).toBe(`${ROOT}/notes`);

    const removedNotes = collectVisibleFileTreeRows(
      {
        ...tree,
        children: tree.children?.filter((child) => child.path !== `${ROOT}/notes`),
      },
      new Set(),
    );
    expect(
      resolveFileTreeFocusFallback({
        rows: removedNotes,
        previousRows: ALL_ROWS,
        lostPath: LONG_FILE,
        activeFilePath: null,
      }),
    ).toBe(ROOT);
  });

  it("honors explicit preferred candidates first", () => {
    const collapsed = collectVisibleFileTreeRows(tree, new Set([`${ROOT}/notes`]));
    expect(
      resolveFileTreeFocusFallback({
        rows: collapsed,
        previousRows: ALL_ROWS,
        lostPath: LONG_FILE,
        activeFilePath: ROOT,
        preferredPaths: [`${ROOT}/empty`, `${ROOT}/notes`],
      }),
    ).toBe(`${ROOT}/empty`);
  });

  it("delete candidates skip the removed subtree and then walk backward", () => {
    const candidates = resolveFocusCandidatesAfterRemoval(ALL_ROWS, `${ROOT}/notes`);
    expect(candidates[0]).toBe(`${ROOT}/empty`);
    expect(candidates).toContain(`${ROOT}/readme.md`);
    expect(candidates.at(-1)).toBe(ROOT);
    expect(candidates).not.toContain(LONG_FILE);
    expect(candidates).not.toContain(`${ROOT}/notes/deep/deep.md`);
  });

  it.each([
    [String.raw`C:\docs`, String.raw`C:\docs\notes`],
    [String.raw`C:\docs`, String.raw`\\?\C:\docs\notes`],
    [String.raw`\\server\share`, String.raw`\\?\UNC\server\share\notes`],
  ])("keeps raw Windows deletion candidates in tree order for %s / %s", (root, removedPath) => {
    const before = `${root}\\a.md`;
    const after = `${root}\\z.md`;
    const folder = `${root}\\notes`;
    const rows = collectVisibleFileTreeRows(
      {
        kind: "directory",
        name: "docs",
        path: root,
        children: [
          { kind: "markdown", name: "a.md", path: before },
          {
            kind: "directory",
            name: "notes",
            path: folder,
            children: [{ kind: "markdown", name: "child.md", path: `${folder}\\child.md` }],
          },
          { kind: "markdown", name: "z.md", path: after },
        ],
      },
      new Set(),
    );
    expect(resolveFocusCandidatesAfterRemoval(rows, removedPath, "windows")).toEqual([
      after,
      before,
      root,
    ]);
  });

  it("findFileTreeNode locates collapsed descendants", () => {
    expect(findFileTreeNode(tree, `${ROOT}/notes/deep/deep.md`)?.name).toBe("deep.md");
    expect(findFileTreeNode(tree, "/missing.md")).toBeNull();
  });
});
