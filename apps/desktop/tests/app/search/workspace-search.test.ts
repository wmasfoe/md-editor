import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import {
  workspacePathIdentity,
  type WorkspacePathStyle,
} from "../../../src/app/files/workspace-path";
import { createWorkspaceTextSearch } from "../../../src/app/search/workspace-search";
import { createWorkspaceSearchPorts } from "../../../src/app/search/workspace-search-scope";
import {
  findWorkspaceMatches,
  literalSearchPattern,
} from "../../../src/app/search/workspace-search-matches";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchBatch,
  type WorkspaceSearchLiveDocument,
  type WorkspaceSearchSavePublication,
  type WorkspaceSearchRead,
  type WorkspaceTextSearch,
} from "../../../src/app/search/workspace-search-types";

function folderWith(rootPath: string, ...paths: string[]): MarkdownFolder {
  const children: MarkdownFileTreeNode[] = paths.map((path) => ({
    kind: path.endsWith(".png") ? "asset" : "markdown",
    name: path.split(/[\\/]/u).at(-1) ?? path,
    path,
    size: 1,
  }));
  return {
    rootPath,
    rootName: "notes",
    tree: { kind: "directory", name: "notes", path: rootPath, children },
  };
}

function fixture(root = "/notes") {
  const listeners = new Set<() => void>();
  const documentListeners = new Set<() => void>();
  const disk = new Map<
    string,
    { markdown: string; version: string; target?: string; searchStamp?: string }
  >();
  const pathStyle: WorkspacePathStyle = root.startsWith("/") ? "posix" : "windows";
  let folder: MarkdownFolder | null = folderWith(root);
  let session = 1;
  let refreshRequest = 0;
  let externalRevision = 0;
  const publications = new WeakMap<MarkdownFolder, WorkspaceSearchSavePublication>();
  let baseline: { path: string; version: string } | undefined;
  let live = {
    filePath: null as string | null,
    markdown: "",
    isDirty: undefined as boolean | undefined,
    persistenceStatus: undefined as WorkspaceSearchLiveDocument["persistenceStatus"],
    documentGeneration: 1,
    contentRevision: 1,
  };
  let reads: Array<{ root: string; path: string; metadataOnly: boolean }> = [];
  const host = {
    getFolder: () => folder,
    getWorkspaceSession: () => session,
    getRefreshRequest: () => refreshRequest,
    getExternalChangeRevision: () => externalRevision,
    getSavePublication: (tree: MarkdownFolder) => publications.get(tree),
    getDocument: () => {
      const { isDirty, persistenceStatus, ...document } = live;
      return {
        ...document,
        ...(isDirty === undefined ? {} : { isDirty }),
        ...(persistenceStatus ? { persistenceStatus } : {}),
      };
    },
    subscribeToDocument(listener: () => void) {
      documentListeners.add(listener);
      return () => {
        documentListeners.delete(listener);
      };
    },
    expectedVersionFor: (path: string) => (baseline?.path === path ? baseline.version : undefined),
    pathStyle,
    subscribeToFolder(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async read(
      readerRoot: string,
      path: string,
      metadataOnly: boolean,
      livePath: string | null,
    ): Promise<WorkspaceSearchRead> {
      reads.push({ root: readerRoot, path, metadataOnly });
      const file = disk.get(path);
      if (!file) return { kind: "skipped", reason: "missing" };
      const filePath = file.target ?? path;
      const evidence = file.searchStamp ? { searchStamp: file.searchStamp } : {};
      if (
        metadataOnly ||
        (livePath &&
          workspacePathIdentity(filePath, pathStyle) === workspacePathIdentity(livePath, pathStyle))
      ) {
        return { kind: "eligible", filePath, ...evidence };
      }
      return {
        kind: "read",
        document: { filePath, markdown: file.markdown, version: file.version },
        ...evidence,
      };
    },
  };
  return {
    host,
    disk,
    reads: () => reads,
    resetReads: () => {
      reads = [];
    },
    startExternalRefresh: () => {
      refreshRequest++;
    },
    noteExternalChange: () => {
      externalRevision++;
    },
    setTree(
      next: MarkdownFolder | null,
      reopen = false,
      firstSavePath?: string,
      options?: { checkpointId?: string; notify?: boolean },
    ) {
      refreshRequest++;
      if (reopen || next?.rootPath !== folder?.rootPath) session += 1;
      const checkpointId = options?.checkpointId ?? live.persistenceStatus?.checkpointId;
      if (folder && next && firstSavePath && checkpointId) {
        publications.set(next, {
          previousTree: folder,
          path: firstSavePath,
          refreshRequest,
          checkpointId,
        });
      }
      folder = next;
      if (options?.notify !== false) for (const listener of listeners) listener();
    },
    setLive(next: Partial<typeof live>, notify = true) {
      live = { ...live, ...next };
      if (notify) for (const listener of documentListeners) listener();
    },
    setBaseline(path: string, version: string) {
      baseline = { path, version };
    },
  };
}

function addFiles(fx: ReturnType<typeof fixture>, root: string, files: Record<string, string>) {
  for (const [path, markdown] of Object.entries(files)) {
    fx.disk.set(path, { markdown, version: `v:${path}` });
  }
  fx.setTree(folderWith(root, ...Object.keys(files)));
}

async function collect(search: WorkspaceTextSearch, query: string, caseSensitive?: boolean) {
  const batches: WorkspaceSearchBatch[] = [];
  const run = search.start({ query, caseSensitive }, (batch) => batches.push(batch));
  return {
    result: await run.done,
    groups: batches.flatMap((batch) => batch.groups),
    issues: batches.flatMap((batch) => batch.issues),
    batches,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

function diskRead(filePath: string, markdown: string, version = "v"): WorkspaceSearchRead {
  return { kind: "read", document: { filePath, markdown, version } };
}

const mixedStamp = (name: string) => ({ searchStamp: `mixed:${name}` });

function versionOf(bytes: Uint8Array | string) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function withRealFixture(
  run: (root: string, fx: ReturnType<typeof fixture>, read: typeof fx.host.read) => Promise<void>,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ink-a2-search-review-")));
  const fx = fixture(root);
  const read: typeof fx.host.read = async (scope, path, metadataOnly, live) => {
    let target: string;
    try {
      target = await realpath(path);
    } catch {
      return { kind: "skipped", reason: "missing" };
    }
    if (!target.startsWith(`${scope}/`)) return { kind: "skipped", reason: "outside-workspace" };
    if (metadataOnly || target === live) return { kind: "eligible", filePath: target };
    const bytes = await readFile(target);
    if (bytes.length > WORKSPACE_SEARCH_MAX_BYTES)
      return { kind: "skipped", reason: "too-large", filePath: target };
    return diskRead(target, bytes.toString("utf8"), versionOf(bytes));
  };
  try {
    await run(root, fx, read);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("desktop workspace body search", () => {
  it("returns LF UTF-16 offsets, one-based lines and repeated matches in Markdown/MDX", async () => {
    const fx = fixture();
    const raw = "表😀\r\n中文 Foo foo FOO\r世😀foo";
    addFiles(fx, "/notes", { "/notes/one.MDX": raw, "/notes/two.mdown": "Foo" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const result = await collect(search, "foo");
    expect(result.result.progress).toMatchObject({ matchedFiles: 2, totalMatches: 5 });
    const main = result.groups.find((group) => group.path === "/notes/one.MDX")!;
    const normalized = "表😀\n中文 Foo foo FOO\n世😀foo";
    expect(main.matches.map(({ from, to, line }) => [normalized.slice(from, to), line])).toEqual([
      ["Foo", 2],
      ["foo", 2],
      ["FOO", 2],
      ["foo", 3],
    ]);
    expect(main.matches[0]).toMatchObject({
      from: 7,
      to: 10,
      context: { from: 4, text: "中文 Foo foo FOO" },
    });
    expect(main.matches[3]).toMatchObject({ from: 22, to: 25 });
    expect((await collect(search, "FOO", true)).result.progress.totalMatches).toBe(1);
    expect((await collect(search, "中文 Foo")).groups[0]?.matches[0]).toMatchObject({
      from: 4,
      to: 10,
    });
    expect((await collect(search, "😀\r\n中")).groups[0]?.matches[0]).toMatchObject({
      from: 1,
      to: 5,
      line: 1,
    });
    search.dispose();
  });

  it("treats spaces and metacharacters literally and keeps Unicode case folding offsets", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "İx  a.*[🙂]  ſΣς KK" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect((await collect(search, "")).result.status).toBe("empty-query");
    expect(fx.reads()).toEqual([]);
    expect((await collect(search, " ")).result.progress.totalMatches).toBe(5);
    expect((await collect(search, "a.*[🙂]")).groups[0]?.matches[0]).toMatchObject({
      from: 4,
      to: 11,
    });
    expect((await collect(search, "x")).groups[0]?.matches[0]).toMatchObject({ from: 1, to: 2 });
    expect((await collect(search, "sσ")).result.progress.totalMatches).toBe(1);
    expect((await collect(search, "Σ")).result.progress.totalMatches).toBe(2);
    expect((await collect(search, "k")).result.progress.totalMatches).toBe(2);
    expect((await collect(search, "a".repeat(4097))).result.status).toBe("query-too-long");
    search.dispose();
  });

  it("bounds previews while reporting exact totals and keeps an emoji intact at clipped edges", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", {
      "/notes/a.md": `${"😀".repeat(150)} aaaa ${"😀".repeat(150)}`,
      "/notes/b.markdown": "aaa",
    });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host), {
      totalPreviews: 3,
      previewsPerFile: 2,
    });
    const { groups, result } = await collect(search, "a");
    expect(result.progress).toMatchObject({
      totalMatches: 7,
      returnedMatches: 3,
      matchedFiles: 2,
      truncated: true,
    });
    const first = groups.find((group) => group.path === "/notes/a.md")!;
    expect(first.totalMatches).toBe(4);
    expect(first.matches[0].context).toMatchObject({ leadingClipped: true, trailingClipped: true });
    expect(new TextDecoder().decode(new TextEncoder().encode(first.matches[0].context.text))).toBe(
      first.matches[0].context.text,
    );
    search.dispose();
  });

  it("overlays only the live tree member, including empty or over-limit buffers, and separates untitled", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "only disk", "/notes/image.png": "only disk" });
    fx.setLive({ filePath: "/notes/a.md", markdown: "only live" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect((await collect(search, "only disk")).groups).toEqual([]);
    expect(fx.reads()).toEqual([{ root: "/notes", path: "/notes/a.md", metadataOnly: false }]);
    const first = await collect(search, "live");
    expect(first.groups).toMatchObject([
      { path: "/notes/a.md", source: { kind: "live", contentRevision: 1 } },
    ]);
    expect((await search.resolve(first.result.generation, first.groups[0])).kind).toBe("live");
    fx.setLive({ markdown: "", contentRevision: 2 });
    expect((await search.resolve(first.result.generation, first.groups[0])).kind).toBe("stale");
    expect((await collect(search, "only")).groups).toEqual([]);
    fx.setLive({
      markdown: "中".repeat(Math.floor(WORKSPACE_SEARCH_MAX_BYTES / 3) + 1),
      contentRevision: 3,
    });
    const large = await collect(search, "only");
    expect(large.result.progress.issueCounts["too-large"]).toBe(1);
    expect(large.groups).toEqual([]);
    fx.setLive({ filePath: null, markdown: "only draft", documentGeneration: 2 });
    expect((await collect(search, "only")).groups).toMatchObject([
      { id: "untitled:2", path: null },
      { path: "/notes/a.md", source: { kind: "disk" } },
    ]);
    fx.setLive({ filePath: "/notes/hidden.md", markdown: "only out of tree" });
    expect((await collect(search, "out of tree")).groups).toEqual([]);
    fx.setTree(null);
    fx.resetReads();
    fx.setLive({ filePath: null, markdown: "only draft" });
    expect((await collect(search, "only")).result.status).toBe("no-workspace");
    expect(fx.reads()).toEqual([]);
    search.dispose();
  });

  it.each([
    ["C:\\Notes", "C:\\Notes\\Résumé.MDX", "c:/Notes/Résumé.MDX", "C:\\Notes-Outside\\a.md"],
    [
      "\\\\Host\\Share",
      "\\\\Host\\Share\\one.mkd",
      "//?/UNC/Host/Share/one.mkd",
      "\\\\Host\\Share2\\a.md",
    ],
    ["/notes", "/notes/a\\b.mkD", "/notes/a\\b.mkD", "/notes-other/a.md"],
  ])(
    "matches the current path in a %s tree and excludes sibling roots",
    async (root, treePath, livePath, outside) => {
      const fx = fixture(root);
      addFiles(fx, root, { [treePath]: "disk", [outside]: "outside" });
      fx.setLive({ filePath: livePath, markdown: "overlay" });
      const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
      expect((await collect(search, "overlay")).groups).toMatchObject([
        { path: treePath, source: { kind: "live" } },
      ]);
      expect(fx.reads().map(({ path }) => path)).toEqual([treePath]);
      search.dispose();
    },
  );

  it("revalidates reads across same-size external changes, deleted files, rename, Save As and a root change", async () => {
    const fx = fixture();
    const path = "/notes/a.md";
    addFiles(fx, "/notes", { [path]: "changed here" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const initial = await collect(search, "changed");
    const { generation } = initial.result;
    const [group] = initial.groups;
    expect((await search.resolve(generation, group)).kind).toBe("disk");
    fx.disk.set(path, { markdown: "changed HERE", version: "new" });
    expect((await search.resolve(generation, group)).kind).toBe("stale");
    expect((await collect(search, "HERE", true)).groups).toMatchObject([
      { source: { version: "new" } },
    ]);
    fx.disk.delete(path);
    expect((await collect(search, "changed")).result.progress.issueCounts.missing).toBe(1);
    fx.setLive({ filePath: path, markdown: "live changed" });
    expect((await collect(search, "changed")).groups).toEqual([]);
    const renamed = "/notes/renamed.md";
    addFiles(fx, "/notes", { [renamed]: " disk " });
    fx.setLive({ filePath: renamed });
    const live = await collect(search, "changed");
    fx.setLive({ filePath: "/other/saved-as.md" });
    expect((await search.resolve(live.result.generation, live.groups[0])).kind).toBe("stale");
    fx.setTree(folderWith("/other", "/other/saved-as.md"));
    expect(search.isCurrent(live.result.generation)).toBe(false);
    expect((await search.resolve(live.result.generation, live.groups[0])).kind).toBe("stale");
    search.dispose();
  });

  it("preserves distinct case-sensitive Windows tree members", async () => {
    const root = "C:\\Notes";
    const upper = "C:\\Notes\\Note.md";
    const lower = "C:\\Notes\\note.md";
    const fx = fixture(root);
    addFiles(fx, root, { [upper]: "disk needle", [lower]: "disk needle" });
    fx.setLive({ filePath: "c:/Notes/Note.md", markdown: "live needle" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const { groups } = await collect(search, "needle");
    expect(groups.find((group) => group.path === upper)?.source.kind).toBe("live");
    expect(groups.find((group) => group.path === lower)?.source.kind).toBe("disk");
    expect(new Set(groups.map((group) => group.id)).size).toBe(2);
    search.dispose();
  });

  it("does not attribute a removed Windows case variant to the only remaining sibling", async () => {
    const fx = fixture("C:\\Notes");
    addFiles(fx, "C:\\Notes", { "C:\\Notes\\Note.md": "disk needle" });
    fx.setLive({ filePath: "C:\\Notes\\note.md", markdown: "foreign needle" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect((await collect(search, "foreign")).groups).toEqual([]);
    expect((await collect(search, "disk")).groups).toMatchObject([
      { path: "C:\\Notes\\Note.md", source: { kind: "disk" } },
    ]);
    search.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "visits real POSIX backslash files and directories without admitting sibling prefixes",
    async () => {
      await withRealFixture(async (root, fx, read) => {
        const file = join(root, "a\\..\\..\\file.md");
        const nested = join(root, "dir\\..\\..", "nested.mdx");
        await mkdir(dirname(nested));
        await writeFile(file, "needle");
        await writeFile(nested, "needle");
        fx.setTree(folderWith(root, file, nested, `${root}-elsewhere/outside.md`));
        const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
        const result = await collect(search, "needle");
        expect(result.groups.map(({ path }) => path)).toEqual([file, nested]);
        expect(result.result.progress.scannedFiles).toBe(3); // Includes the current untitled snapshot.
        expect(result.issues).toEqual([]);
        search.dispose();
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "uses live alias content with a hidden or visible target and does not fall back for empty or oversized drafts",
    async () => {
      await withRealFixture(async (root, fx, read) => {
        const hidden = join(root, ".backing");
        const target = join(hidden, "actual.md");
        const alias = join(root, "alias.md");
        const second = join(root, "second.md");
        await mkdir(hidden);
        await writeFile(target, "old needle");
        await symlink(target, alias);
        await symlink(target, second);
        fx.setTree(folderWith(root, alias));
        fx.setLive({ filePath: target, markdown: "fresh author" });
        const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
        const hiddenHit = await collect(search, "author");
        expect(hiddenHit.groups).toMatchObject([
          { path: alias, source: { kind: "live", filePath: target } },
        ]);
        expect(
          await search.resolve(hiddenHit.result.generation, hiddenHit.groups[0]),
        ).toMatchObject({ kind: "live", path: target });
        fx.setTree(folderWith(root, alias, target, second));
        const visibleHit = await collect(search, "author");
        expect(visibleHit.groups.map(({ path }) => path)).toEqual([alias]);
        expect(visibleHit.result.progress).toMatchObject({
          scannedFiles: 1,
          matchedFiles: 1,
          totalMatches: 1,
        });
        expect((await collect(search, "old")).groups).toEqual([]);
        fx.setLive({ markdown: "", contentRevision: 2 });
        expect((await collect(search, "old")).groups).toEqual([]);
        fx.setLive({ markdown: "中".repeat(WORKSPACE_SEARCH_MAX_BYTES), contentRevision: 3 });
        const over = await collect(search, "old");
        expect(over.groups).toEqual([]);
        expect(over.result.progress.issueCounts["too-large"]).toBe(1);
        search.dispose();
      });
    },
  );

  it("commits the confirmed prefix in tree order and counts a fast alias only once", async () => {
    const fx = fixture();
    fx.setLive({ filePath: "/elsewhere/current.md" });
    const head = "/notes/head.md";
    const tail = "/notes/tail.md";
    fx.setTree(folderWith("/notes", head, "/notes/alias.md", tail));
    const first = deferred<WorkspaceSearchRead>();
    const last = deferred<WorkspaceSearchRead>();
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) =>
          path === head
            ? first.promise
            : path === tail
              ? last.promise
              : diskRead("/notes/target.md", "needle"),
      }),
    );
    const batches: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(batches).toEqual([]);
    first.resolve(diskRead("/notes/target.md", "needle"));
    await vi.waitFor(() =>
      expect(batches.flatMap((batch) => batch.groups).map(({ path }) => path)).toEqual([head]),
    );
    last.resolve(diskRead(tail, "other"));
    const result = await run.done;
    expect(result.progress).toMatchObject({
      scannedFiles: 2,
      matchedFiles: 1,
      totalMatches: 1,
      returnedMatches: 1,
    });
    expect(batches.flatMap((batch) => batch.issues)).toEqual([]);
    search.dispose();
  });

  it("resolves a filename member without a query and invalidates it before landing after reopen", async () => {
    const fx = fixture();
    const path = "/notes/title-only.mdx";
    const folder = folderWith("/notes", path, "/notes/preview.png");
    fx.setTree(folder);
    const read = vi.fn(async () => diskRead(path, "original bytes", "raw-version"));
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
    const workspaceSession = fx.host.getWorkspaceSession();
    for (const forbidden of [
      "/outside/title-only.mdx",
      "/notes/preview.png",
      "/notes/./title-only.mdx",
    ]) {
      await expect(
        search.resolveTreeMember({ workspaceSession, path: forbidden }),
      ).resolves.toEqual({ kind: "stale", reason: "missing" });
    }
    expect(read).not.toHaveBeenCalled();
    const resolved = await search.resolveTreeMember({ workspaceSession, path });
    expect(resolved).toMatchObject({
      kind: "disk",
      document: { filePath: path, version: "raw-version" },
    });
    if (resolved.kind === "stale") throw new Error(resolved.reason);
    expect(resolved.isCurrent()).toBe(true);
    fx.setTree(folder, true);
    expect(resolved.isCurrent()).toBe(false);
    await expect(search.resolveTreeMember({ workspaceSession, path })).resolves.toEqual({
      kind: "stale",
      reason: "workspace-changed",
    });
    expect(read).toHaveBeenCalledTimes(1);
    search.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "resolves a filename alias as live and refuses an oversized Markdown member",
    async () => {
      await withRealFixture(async (root, fx, read) => {
        const file = join(root, "actual.md");
        const alias = join(root, "source.mdx");
        const oversized = join(root, "oversized.md");
        await writeFile(file, "old");
        await writeFile(oversized, Buffer.alloc(WORKSPACE_SEARCH_MAX_BYTES + 1, 65));
        await symlink(file, alias);
        fx.setTree(folderWith(root, alias, oversized));
        const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
        const workspaceSession = fx.host.getWorkspaceSession();
        for (const markdown of ["", "中".repeat(WORKSPACE_SEARCH_MAX_BYTES)]) {
          fx.setLive({ filePath: file, markdown });
          await expect(
            search.resolveTreeMember({ workspaceSession, path: alias }),
          ).resolves.toMatchObject({
            kind: "live",
            path: file,
            revision: { documentGeneration: 1 },
          });
        }
        expect((await collect(search, "中")).result.progress.issueCounts["too-large"]).toBe(2);
        await expect(
          search.resolveTreeMember({ workspaceSession, path: oversized }),
        ).resolves.toEqual({ kind: "stale", reason: "too-large" });
        search.dispose();
      });
    },
  );

  it("keeps filename opens and queries within one read budget and invalidates queued requests", async () => {
    const fx = fixture();
    const paths = Array.from({ length: 8 }, (_, index) => `/notes/${index}.md`);
    fx.setTree(folderWith("/notes", ...paths));
    fx.setLive({ filePath: "/outside.md" });
    const pending = deferred<WorkspaceSearchRead>();
    const read = vi.fn(() => pending.promise);
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
    const body = search.start({ query: "needle" });
    const workspaceSession = fx.host.getWorkspaceSession();
    const abort = new AbortController();
    const queued = search.resolveTreeMember({
      workspaceSession,
      path: paths[6],
      signal: abort.signal,
    });
    const deleted = search.resolveTreeMember({ workspaceSession, path: paths[7] });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(6));
    abort.abort();
    fx.setTree(folderWith("/notes", ...paths.slice(0, 7)));
    pending.resolve(diskRead(paths[0], "needle"));
    await expect(queued).resolves.toEqual({ kind: "stale", reason: "cancelled" });
    await expect(deleted).resolves.toEqual({ kind: "stale", reason: "missing" });
    await expect(body.done).resolves.toMatchObject({ status: "cancelled" });
    expect(read).toHaveBeenCalledTimes(6);
    search.dispose();
  });

  it("uses the next alias when the first member fails to open", async () => {
    const fx = fixture();
    fx.setLive({ filePath: "/outside.md" });
    fx.setTree(folderWith("/notes", "/notes/missing.md", "/notes/second.md"));
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) =>
          path.endsWith("missing.md")
            ? { kind: "skipped", reason: "missing" }
            : diskRead("/notes/target.md", "needle"),
      }),
    );
    const result = await collect(search, "needle");
    expect(result.groups.map(({ path }) => path)).toEqual(["/notes/second.md"]);
    expect(result.result.progress).toMatchObject({
      scannedFiles: 1,
      totalMatches: 1,
      issueCounts: { missing: 1 },
    });
    search.dispose();
  });

  it.each([
    { reverse: false, matches: 1 },
    { reverse: true, matches: 1 },
    { reverse: false, matches: 0 },
  ])(
    "counts a readable alias in either tree order ($reverse, $matches hits)",
    async ({ reverse, matches }) => {
      const fx = fixture();
      fx.setLive({ filePath: "/outside.md" });
      const a = "/notes/a.md";
      const b = "/notes/b.md";
      const target = "/notes/target.md";
      fx.setTree(folderWith("/notes", ...(reverse ? [b, a] : [a, b])));
      const blocked = deferred<WorkspaceSearchRead>();
      const readable = diskRead(target, matches ? "needle" : "other");
      const oversized = { kind: "skipped", filePath: target, reason: "too-large" } as const;
      const read = vi.fn(async (_: string, path: string) => {
        if (path === (reverse ? b : a)) return blocked.promise;
        return path === a ? oversized : readable;
      });
      const search = createWorkspaceTextSearch(
        createWorkspaceSearchPorts({
          ...fx.host,
          read,
        }),
      );
      const batches: WorkspaceSearchBatch[] = [];
      const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(batches).toEqual([]);
      blocked.resolve(reverse ? readable : oversized);
      expect((await run.done).progress).toMatchObject({
        scannedFiles: 1,
        totalMatches: matches,
        issueCounts: { "too-large": 0 },
      });
      expect(batches.flatMap(({ groups }) => groups).map(({ path }) => path)).toEqual(
        matches ? [b] : [],
      );
      expect(batches.flatMap(({ issues }) => issues)).toEqual([]);
      expect(batches.every(({ progress }) => progress.issueCounts["too-large"] === 0)).toBe(true);
      search.dispose();
    },
  );

  async function runRepeatedlyOversized(abort: boolean) {
    const fx = fixture();
    fx.setLive({ filePath: "/outside.md" });
    const [a, b, hit, tail] = ["/notes/a.md", "/notes/b.md", "/notes/hit.md", "/notes/tail.md"];
    const target = "/notes/target.md";
    fx.setTree(folderWith("/notes", a, b, hit, tail));
    const last = deferred<WorkspaceSearchRead>();
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) => {
          if (path === tail) return last.promise;
          if (path === hit) return diskRead(hit, "needle");
          return { kind: "skipped", filePath: target, reason: "too-large" };
        },
      }),
    );
    const batches: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
    await vi.waitFor(() => expect(batches[0]?.groups[0]?.path).toBe(hit));
    const initial = batches[0];
    if (abort) search.cancel();
    last.resolve(diskRead(tail, "other"));
    const result = await run.done;
    expect(initial.progress.issueCounts["too-large"]).toBe(0);
    expect(initial.issues).toEqual([]);
    return { a, batches, result, search };
  }

  it("settles a repeatedly oversized target once only at completion", async () => {
    const { a, batches, result, search } = await runRepeatedlyOversized(false);
    expect(result).toMatchObject({
      status: "complete",
      progress: { scannedFiles: 2, totalMatches: 1, issueCounts: { "too-large": 1 } },
    });
    expect(batches.flatMap(({ issues }) => issues)).toMatchObject([
      { path: a, reason: "too-large" },
    ]);
    expect(batches.at(-1)?.progress).toEqual(result.progress);
    search.dispose();
  });

  it("does not settle a repeatedly oversized target when cancelled", async () => {
    const { batches, result, search } = await runRepeatedlyOversized(true);
    expect(result).toMatchObject({
      status: "cancelled",
      progress: { issueCounts: { "too-large": 0 }, totalMatches: 0 },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(batches).toHaveLength(1);
    search.dispose();
  });

  it("invalidates buffered groups and cumulative counts when a same-root refresh removes a member", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const fx = fixture();
    fx.setLive({ filePath: "/outside.md" });
    const head = "/notes/first.md";
    const removed = "/notes/removed.md";
    const tail = "/notes/wait.md";
    const tailRead = deferred<WorkspaceSearchRead>();
    fx.setTree(folderWith("/notes", head, removed, tail));
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) => (path === tail ? tailRead.promise : diskRead(path, "needle")),
      }),
    );
    try {
      const batches: WorkspaceSearchBatch[] = [];
      const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(batches.flatMap((batch) => batch.groups).map(({ path }) => path)).toEqual([head]);
      fx.setTree(folderWith("/notes", head, tail));
      expect(await run.done).toMatchObject({ status: "cancelled", progress: { totalMatches: 0 } });
      tailRead.resolve(diskRead(tail, "needle"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(batches.flatMap((batch) => batch.groups).map(({ path }) => path)).toEqual([head]);
    } finally {
      clock.mockRestore();
      search.dispose();
      tailRead.resolve(diskRead(tail, ""));
    }
  });

  it("matches across chunk boundaries once and visits the cancellation checkpoint without a hit", async () => {
    const text = `${"x".repeat(16382)} 中😀needle\r\n`;
    const controller = new AbortController();
    const match = await findWorkspaceMatches(
      text,
      literalSearchPattern("中😀needle", false),
      5,
      controller.signal,
      () => undefined,
    );
    expect(match.matches).toMatchObject([{ from: 16383, to: 16392, line: 1 }]);
    expect(match.totalMatches).toBe(1);
    let checkpoints = 0;
    const none = await findWorkspaceMatches(
      "a".repeat(2 * 1024 * 1024),
      literalSearchPattern(`${"a".repeat(4095)}B`, false),
      1,
      controller.signal,
      () => {
        checkpoints += 1;
        controller.abort();
        return Promise.resolve();
      },
    );
    expect(none.totalMatches).toBe(0);
    expect(checkpoints).toBe(1);
  });

  it("captures the active origin without a query and checks original bytes after a normal refresh", async () => {
    const fx = fixture();
    const originPath = "/notes/origin.md";
    const raw = "draft\r\n";
    addFiles(fx, "/notes", { [originPath]: raw, "/notes/destination.md": "needle" });
    const version = versionOf(raw);
    fx.disk.set(originPath, { markdown: raw, version });
    fx.setLive({ filePath: originPath, markdown: "draft\n" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect(search.captureOrigin()).toBeNull();
    fx.setBaseline(originPath, version);
    const origin = search.captureOrigin()!;
    expect(origin).toBeTruthy();
    expect(await search.resolveOrigin({ origin })).toEqual({ kind: "stale", reason: "live" });
    fx.setLive({ filePath: "/notes/destination.md", documentGeneration: 2 });
    fx.setTree(folderWith("/notes", originPath, "/notes/destination.md"));
    await collect(search, "unknown query");
    search.cancel();
    expect(await search.resolveOrigin({ origin })).toEqual({
      kind: "disk",
      document: { filePath: originPath, markdown: raw, version },
    });
    fx.disk.set(originPath, { markdown: "draft\n", version: versionOf("draft\n") });
    expect(await search.resolveOrigin({ origin })).toEqual({ kind: "stale", reason: "changed" });
    search.releaseOrigin(origin);
    expect(await search.resolveOrigin({ origin })).toEqual({
      kind: "stale",
      reason: "invalid-origin",
    });
    search.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "captures an unscanned alias source and rejects same-byte retargets",
    async () => {
      await withRealFixture(async (root, fx, read) => {
        const hidden = join(root, ".backing");
        const target = join(hidden, "origin.md");
        const replacement = join(hidden, "replacement.md");
        const alias = join(root, "alias.md");
        const raw = "no search hits\r\n";
        await mkdir(hidden);
        await writeFile(target, raw);
        await writeFile(replacement, raw);
        await symlink(target, alias);
        fx.setTree(folderWith(root, alias));
        fx.setLive({ filePath: target, markdown: "no search hits\n" });
        fx.setBaseline(target, versionOf(raw));
        const search = createWorkspaceTextSearch(createWorkspaceSearchPorts({ ...fx.host, read }));
        expect(search.captureOrigin()).toBeNull();
        expect(await search.captureOriginFromSource({ sourcePath: target })).toBeNull();
        const aborted = new AbortController();
        aborted.abort();
        expect(
          await search.captureOriginFromSource({ sourcePath: alias, signal: aborted.signal }),
        ).toBeNull();
        const origin = await search.captureOriginFromSource({ sourcePath: alias });
        expect(origin).toBeTruthy();
        fx.setLive({ filePath: "/notes/destination.md", documentGeneration: 2 });
        expect(await search.resolveOrigin({ origin: origin! })).toMatchObject({
          kind: "disk",
          document: { filePath: target, markdown: raw },
        });
        const hit = await collect(search, "search hits");
        await unlink(alias);
        await symlink(replacement, alias);
        expect(await search.resolveOrigin({ origin: origin! })).toEqual({
          kind: "stale",
          reason: "changed",
        });
        expect(await search.resolve(hit.result.generation, hit.groups[0])).toEqual({
          kind: "stale",
        });
        fx.setLive({ filePath: target, documentGeneration: 3 });
        expect(await search.captureOriginFromSource({ sourcePath: alias })).toBeNull();
        search.dispose();
      });
    },
  );

  it("keeps cancellation prompt for queued and in-flight origin checks sharing the six search slots", async () => {
    const fx = fixture();
    const originPath = "/notes/origin.md";
    addFiles(fx, "/notes", { [originPath]: "needle" });
    fx.setLive({ filePath: originPath });
    fx.setBaseline(originPath, "v");
    const pending: Array<() => void> = [];
    let calls = 0;
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: (_, path) => {
          calls += 1;
          const work = deferred<WorkspaceSearchRead>();
          pending.push(() => work.resolve(diskRead(path, "needle")));
          return work.promise;
        },
      }),
    );
    const origin = search.captureOrigin()!;
    fx.setLive({ filePath: "/outside.md", documentGeneration: 2 });
    const signals = Array.from({ length: 7 }, () => new AbortController());
    const requests = signals.map(({ signal }) => search.resolveOrigin({ origin, signal }));
    await Promise.resolve();
    expect(calls).toBe(6);
    signals[0].abort();
    signals[6].abort();
    expect(await requests[0]).toEqual({ kind: "stale", reason: "cancelled" });
    expect(await requests[6]).toEqual({ kind: "stale", reason: "cancelled" });
    const query = collect(search, "needle");
    await Promise.resolve();
    expect(calls).toBe(6);
    pending.shift()!();
    await vi.waitFor(() => expect(calls).toBe(7));
    expect(pending).toHaveLength(6);
    for (const settle of pending.splice(0)) settle();
    expect((await query).groups).toHaveLength(1);
    expect(await Promise.all(requests.slice(1, 6))).toMatchObject(
      Array.from({ length: 5 }, () => ({ kind: "disk" })),
    );
    search.dispose();
  });

  it("does not issue a queued origin read after the member disappears and reports oversized origins", async () => {
    const fx = fixture();
    const target = "/notes/origin.md";
    const others = Array.from({ length: 8 }, (_, index) => `/notes/doc-${index}.md`);
    fx.setTree(folderWith("/notes", target, ...others));
    fx.setLive({ filePath: target });
    fx.setBaseline(target, "v");
    let over = true;
    const calls: string[] = [];
    const reads = new Array<{ path: string; resolve: (value: WorkspaceSearchRead) => void }>();
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) => {
          calls.push(path);
          if (over) return { kind: "skipped", reason: "too-large", filePath: path };
          const { promise, resolve } = deferred<WorkspaceSearchRead>();
          reads.push({ path, resolve });
          return promise;
        },
      }),
    );
    const origin = search.captureOrigin()!;
    fx.setLive({ filePath: "/other/current.md", documentGeneration: 2 });
    expect(await search.resolveOrigin({ origin })).toEqual({ kind: "stale", reason: "too-large" });
    over = false;
    const scan = search.start({ query: "needle" });
    await vi.waitFor(() => expect(reads).toHaveLength(6));
    const resolve = search.resolveOrigin({ origin });
    fx.setTree(folderWith("/notes", ...others));
    expect(await resolve).toEqual({ kind: "stale", reason: "missing" });
    expect(await scan.done).toMatchObject({ status: "cancelled" });
    for (const read of reads.splice(0)) read.resolve(diskRead(read.path, "needle"));
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    expect(calls.filter((path) => path === target)).toHaveLength(2);
    expect(calls).toHaveLength(7);
    search.dispose();
  });

  it.each(["delete", "rename", "reopen", "away-and-back", "live", "dispose"] as const)(
    "returns stale promptly if an outstanding origin read is invalidated by %s",
    async (transition) => {
      const fx = fixture();
      const target = "/notes/origin.md";
      addFiles(fx, "/notes", { [target]: "original" });
      fx.setLive({ filePath: target });
      fx.setBaseline(target, "v");
      const response = deferred<WorkspaceSearchRead>();
      const started = deferred<void>();
      const search = createWorkspaceTextSearch(
        createWorkspaceSearchPorts({
          ...fx.host,
          read: () => {
            started.resolve();
            return response.promise;
          },
        }),
      );
      const origin = search.captureOrigin()!;
      fx.setLive({ filePath: "/elsewhere.md", documentGeneration: 2 });
      const read = search.resolveOrigin({ origin });
      await started.promise;
      switch (transition) {
        case "delete":
          fx.setTree(folderWith("/notes"));
          break;
        case "rename":
          fx.setTree(folderWith("/notes", "/notes/renamed.md"));
          break;
        case "reopen":
          fx.setTree(folderWith("/notes", target), true);
          break;
        case "away-and-back":
          fx.setTree(folderWith("/other"));
          fx.setTree(folderWith("/notes", target));
          break;
        case "live":
          fx.setLive({ filePath: target, documentGeneration: 3 });
          break;
        case "dispose":
          search.dispose();
          break;
      }
      const observed = await Promise.race([
        read,
        new Promise((resolve) => setTimeout(() => resolve("still waiting"), 50)),
      ]);
      const reason =
        transition === "live"
          ? "live"
          : transition === "reopen" || transition === "away-and-back"
            ? "workspace-changed"
            : transition === "dispose"
              ? "cancelled"
              : "missing";
      expect(observed).toEqual({ kind: "stale", reason });
      response.resolve(diskRead(target, "original"));
      search.dispose();
    },
  );

  it("counts malformed, oversized and I/O errors once, without opening assets or retaining full errors", async () => {
    const fx = fixture();
    fx.setTree(
      folderWith("/notes", "/notes/a.mkd", "/notes/b.md", "/notes/c.mdown", "/notes/a.png"),
    );
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) => {
          if (path.endsWith(".mkd")) return { kind: "skipped", reason: "invalid-utf8" };
          if (path.endsWith(".mdown")) return { kind: "skipped", reason: "too-large" };
          if (path.endsWith(".png")) throw new Error("unexpected asset read");
          throw new Error("broken disk");
        },
      }),
    );
    const { result, issues } = await collect(search, "anything");
    expect(result.status).toBe("complete");
    expect(result.progress.issueCounts).toMatchObject({
      "invalid-utf8": 1,
      "too-large": 1,
      "read-failed": 1,
    });
    expect(issues).toHaveLength(3);
    search.dispose();
  });

  it("keeps a shared six-read limit across rapid searches, drops late batches and cancels on root changes", async () => {
    const fx = fixture();
    fx.setLive({ filePath: "/other/current.md" });
    fx.setTree(folderWith("/notes", ...Array.from({ length: 20 }, (_, i) => `/notes/${i}.md`)));
    const pending: Array<() => void> = [];
    let reads = 0;
    const batches: WorkspaceSearchBatch[] = [];
    const ports = createWorkspaceSearchPorts({
      ...fx.host,
      read: (_, path) => {
        reads += 1;
        return new Promise((resolve) =>
          pending.push(() =>
            resolve({
              kind: "read",
              document: { filePath: path, markdown: "old and new", version: "v" },
            }),
          ),
        );
      },
    });
    const search = createWorkspaceTextSearch(ports);
    const started = search.start({ query: "old" }, (batch) => batches.push(batch));
    await Promise.resolve();
    expect(pending).toHaveLength(6);
    const second = search.start({ query: "n" }, (batch) => batches.push(batch));
    const third = search.start({ query: "ne" }, (batch) => batches.push(batch));
    const latest = search.start({ query: "new" }, (batch) => batches.push(batch));
    for (const run of [started, second, third]) {
      expect(await run.done).toMatchObject({ status: "cancelled", progress: { totalMatches: 0 } });
    }
    expect(reads).toBe(6);
    pending.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toBe(7);
    expect(pending).toHaveLength(6);
    expect(batches).toEqual([]);
    pending.pop()!();
    await vi.waitFor(() =>
      expect(batches.map((batch) => batch.generation)).toEqual([latest.generation]),
    );
    await vi.waitFor(() => expect(pending).toHaveLength(6));
    fx.setTree(folderWith("/other", "/other/new.md"));
    expect(await latest.done).toMatchObject({ status: "cancelled", progress: { totalMatches: 0 } });
    expect(search.isCurrent(latest.generation)).toBe(false);
    search.dispose();
    const reopened = createWorkspaceTextSearch(ports);
    const readsBeforeReopen = reads;
    const newRootRun = collect(reopened, "new");
    await Promise.resolve();
    expect(reads).toBe(readsBeforeReopen);
    for (const settle of pending.splice(0)) settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending).toHaveLength(1);
    pending.shift()!();
    const reopenedResult = await newRootRun;
    expect(reopenedResult.result.generation).toBeGreaterThan(latest.generation);
    expect(reopenedResult.groups).toMatchObject([{ path: "/other/new.md" }]);
    expect(batches).toHaveLength(1);
    reopened.dispose();
  });

  it("checks latest tree membership after a read starts, even when the root stays the same", async () => {
    const fx = fixture();
    const path = "/notes/doc.md";
    fx.setTree(folderWith("/notes", path));
    let finishRead!: (snapshot: WorkspaceSearchRead) => void;
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      }),
    );
    const run = collect(search, "needle");
    await vi.waitFor(() => expect(typeof finishRead).toBe("function"));
    fx.setTree(folderWith("/notes", "/notes/renamed.md"));
    finishRead({ kind: "read", document: { filePath: path, markdown: "needle", version: "v" } });
    const { result, groups } = await run;
    expect(result).toMatchObject({
      status: "cancelled",
      progress: { totalMatches: 0, scannedFiles: 0 },
    });
    expect(groups).toEqual([]);
    search.dispose();
  });

  it("reports fatal batch delivery errors on the current generation", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "needle" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const run = search.start({ query: "needle" }, () => {
      throw new Error("delivery interrupted");
    });
    expect(await run.done).toMatchObject({ status: "failed", error: "delivery interrupted" });
    expect(search.isCurrent(run.generation)).toBe(true);
    search.dispose();
  });

  it("notifies query consumers only on ordered Markdown membership or session changes", () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "hello" });
    fx.setLive({ filePath: "/notes/a.md", markdown: "hello", contentRevision: 1 });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    let notifications = 0;
    const unsubscribe = search.subscribeToScopeChange(() => {
      notifications += 1;
    });

    // 相同修订与相同文件夹引用不重复触发通知。
    fx.setLive({ filePath: "/notes/a.md", markdown: "hello", contentRevision: 1 });
    expect(notifications).toBe(0);

    fx.setLive({ filePath: "/notes/a.md", markdown: "hello world", contentRevision: 2 });
    fx.setTree(folderWith("/notes", "/notes/a.md"));
    expect(notifications).toBe(0);

    fx.setTree(folderWith("/notes", "/notes/a.md", "/notes/b.md"));
    expect(notifications).toBe(1);

    fx.setTree(folderWith("/other", "/other/c.md"));
    expect(notifications).toBe(2);

    unsubscribe();
    fx.setTree(null);
    expect(notifications).toBe(2);
    search.dispose();
  });

  it("settles an in-flight resolveOrigin immediately when releaseOrigin is called", async () => {
    const fx = fixture();
    const originPath = "/notes/origin.md";
    addFiles(fx, "/notes", { [originPath]: "needle" });
    fx.setLive({ filePath: originPath });
    fx.setBaseline(originPath, "v");
    const pendingRead = deferred<WorkspaceSearchRead>();
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: () => pendingRead.promise,
      }),
    );
    const origin = search.captureOrigin()!;
    fx.setLive({ filePath: "/notes/other.md", documentGeneration: 2 });

    const resolution = search.resolveOrigin({ origin });
    await Promise.resolve();
    // 读取尚在途时释放原点，resolveOrigin 必须立刻以 invalid-origin 结束。
    search.releaseOrigin(origin);
    expect(await resolution).toEqual({ kind: "stale", reason: "invalid-origin" });

    // 底层读取稍后返回也不会影响后续请求或泄漏读取槽位。
    pendingRead.resolve(diskRead(originPath, "needle"));
    await Promise.resolve();
    expect(await search.resolveOrigin({ origin })).toEqual({
      kind: "stale",
      reason: "invalid-origin",
    });
    search.dispose();
  });

  it("searches and resolves the live in-memory draft when disk read falls back to eligible", async () => {
    const fx = fixture();
    const livePath = "/notes/active.md";
    fx.setTree(folderWith("/notes", livePath));
    fx.setLive({
      filePath: livePath,
      markdown: "unsaved needle in memory",
      documentGeneration: 3,
      contentRevision: 5,
    });
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        // 模拟原生层在底层文件缺失/不可读但核验属于当前工作区实时稿时返回 eligible。
        read: async (_, path, _metadataOnly, currentLivePath) => {
          if (path === livePath && currentLivePath === livePath) {
            return { kind: "eligible", filePath: livePath };
          }
          return { kind: "skipped", reason: "missing" };
        },
      }),
    );
    const { result, groups, issues } = await collect(search, "needle");
    expect(result).toMatchObject({
      status: "complete",
      progress: {
        scannedFiles: 1,
        matchedFiles: 1,
        totalMatches: 1,
        issueCounts: { missing: 0, "read-failed": 0 },
      },
    });
    expect(issues).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      path: livePath,
      source: { kind: "live", filePath: livePath, documentGeneration: 3, contentRevision: 5 },
      totalMatches: 1,
    });
    expect(await search.resolve(result.generation, groups[0]!)).toMatchObject({
      kind: "live",
      path: livePath,
      revision: { documentGeneration: 3, contentRevision: 5 },
    });
    search.dispose();
  });
});

describe("incremental workspace search", () => {
  it("edits a streamed prefix in place and fills preview quota in tree order", async () => {
    const fx = fixture();
    const a = "/notes/a.md";
    const b = "/notes/b.md";
    const tail = "/notes/tail.md";
    addFiles(fx, "/notes", { [a]: "needle needle", [b]: "needle needle", [tail]: "needle" });
    fx.setBaseline(a, `v:${a}`);
    fx.setLive({ filePath: a, markdown: "needle needle", isDirty: false });
    const end = deferred<WorkspaceSearchRead>();
    const read = vi.fn<typeof fx.host.read>((...args) =>
      args[1] === tail ? end.promise : fx.host.read(...args),
    );
    const ports = createWorkspaceSearchPorts({ ...fx.host, read });
    const limits = { totalPreviews: 2, previewsPerFile: 2 };
    const search = createWorkspaceTextSearch(ports, limits);
    const scope = vi.fn();
    search.subscribeToScopeChange(scope);
    let groups: WorkspaceSearchBatch["groups"] = [];
    const batches: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle" }, (batch) => {
      batches.push(batch);
      groups = batch.replace ? batch.groups : [...groups, ...batch.groups];
    });
    try {
      await vi.waitFor(() => expect(groups.map(({ path }) => path)).toEqual([a]));
      const stale = groups[0]!;
      const before = read.mock.calls.length;
      fx.setLive({ markdown: "intermediate needle", contentRevision: 2, isDirty: true });
      fx.setLive({ markdown: "gone", contentRevision: 3 });
      expect(await search.resolve(run.generation, stale)).toEqual({ kind: "stale" });
      expect(groups.map(({ path }) => path)).toEqual([a]);
      await vi.waitFor(() => expect(groups.map(({ path }) => path)).toEqual([b]));
      expect(batches.filter((batch) => batch.replace)).toHaveLength(1);
      expect(batches.at(-1)?.progress).toMatchObject({
        scannedFiles: 2,
        matchedFiles: 1,
        totalMatches: 2,
        returnedMatches: 2,
        truncated: false,
      });
      expect(read).toHaveBeenCalledTimes(before);
      end.resolve(diskRead(tail, "needle", `v:${tail}`));
      const completed = await run.done;
      const fresh = createWorkspaceTextSearch(ports, limits);
      try {
        const comparison = await collect(fresh, "needle");
        expect(groups).toEqual(comparison.groups);
        expect(completed.progress).toEqual(comparison.result.progress);
      } finally {
        fresh.dispose();
      }
      expect(scope).not.toHaveBeenCalled();
      expect(search.isCurrent(run.generation)).toBe(true);
    } finally {
      end.resolve(diskRead(tail, "needle"));
      search.dispose();
    }
  });

  it("waits for IME, overlays empty/oversized active drafts, and restores only the closed file's disk matches", async () => {
    const fx = fixture();
    const a = "/notes/a.md";
    const b = "/notes/b.md";
    addFiles(fx, "/notes", { [a]: "needle on disk", [b]: "needle other" });
    fx.setLive({ filePath: a, markdown: "needle draft", isDirty: true });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    let composing = false;
    const patched: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle", isComposing: () => composing }, (batch) => {
      if (batch.replace) patched.push(batch);
    });
    try {
      await run.done;
      fx.resetReads();
      composing = true;
      fx.setLive({ markdown: "x".repeat(WORKSPACE_SEARCH_MAX_BYTES + 1), contentRevision: 2 });
      await new Promise((resolve) => setTimeout(resolve, 240));
      expect(patched).toEqual([]);
      composing = false;
      await vi.waitFor(() => expect(patched.at(-1)?.progress.issueCounts["too-large"]).toBe(1));
      expect(patched.at(-1)?.groups.map(({ path }) => path)).toEqual([b]);
      fx.setLive({ markdown: "", contentRevision: 3 });
      await vi.waitFor(() => expect(patched.at(-1)?.progress.issueCounts["too-large"]).toBe(0));
      expect(patched.at(-1)?.groups.map(({ path }) => path)).toEqual([b]);
      expect(fx.reads()).toEqual([]);

      fx.setBaseline(b, `v:${b}`);
      fx.setLive({
        filePath: b,
        markdown: "needle other",
        documentGeneration: 2,
        contentRevision: 4,
        isDirty: false,
      });
      await vi.waitFor(() =>
        expect(patched.at(-1)?.groups.map(({ path }) => path)).toEqual([a, b]),
      );
      expect(patched.at(-1)?.groups[0]?.matches[0]?.context.text).toBe("needle on disk");
      expect(fx.reads().map(({ path }) => path)).toEqual([a]);
      expect(search.isCurrent(run.generation)).toBe(true);
    } finally {
      search.dispose();
    }
  });

  it("verifies same-membership refreshes by bytes and canonical identity and cancels on same-root reopen", async () => {
    const fx = fixture();
    const alias = "/notes/alias.md";
    const a = "/notes/a.md";
    const b = "/notes/b.md";
    addFiles(fx, "/notes", { [alias]: "needle", [a]: "needle", [b]: "______" });
    fx.disk.set(alias, { markdown: "needle", version: "same", target: a });
    fx.disk.set(a, { markdown: "needle", version: "same" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const batches: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
    try {
      expect((await run.done).progress.totalMatches).toBe(1);
      const old = batches[0]!.groups[0]!;
      fx.disk.set(alias, { markdown: "needle", version: "same", target: b });
      fx.disk.set(a, { markdown: "______", version: "updated" });
      fx.disk.set(b, { markdown: "needle", version: "same" });
      fx.setTree(folderWith("/notes", alias, a, b));
      await vi.waitFor(() => expect(batches.at(-1)?.replace).toBe(true));
      expect(batches.at(-1)?.groups).toMatchObject([{ path: alias, source: { filePath: b } }]);
      expect(batches.at(-1)?.progress).toMatchObject({
        totalMatches: 1,
        matchedFiles: 1,
        scannedFiles: 3,
      });
      expect(await search.resolve(run.generation, old)).toEqual({ kind: "stale" });
      fx.setTree(folderWith("/notes", alias, a, b), true);
      expect(search.isCurrent(run.generation)).toBe(false);
    } finally {
      search.dispose();
    }
  });
});

it("reuses a matching draft and disk proof when saving or opening unchanged content", async () => {
  const fx = fixture();
  const path = "/notes/draft.md";
  const other = "/notes/other.md";
  addFiles(fx, "/notes", { [path]: "", [other]: "other needle" });
  fx.setLive({ filePath: path, markdown: "new needle", isDirty: true });
  const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
  const patches: WorkspaceSearchBatch[] = [];
  const run = search.start({ query: "needle" }, (batch) => {
    if (batch.replace) patches.push(batch);
  });
  try {
    await run.done;
    fx.resetReads();
    fx.disk.set(path, { markdown: "new needle", version: "saved" });
    fx.setBaseline(path, "saved");
    fx.setLive({ isDirty: false });
    await vi.waitFor(() =>
      expect(patches.at(-1)?.groups[0]?.source).toEqual({
        kind: "disk",
        filePath: path,
        version: "saved",
      }),
    );
    const hit = patches.at(-1)?.groups[0];
    const resolved = await search.resolve(run.generation, hit!);
    expect(resolved.kind).toBe("live");
    fx.setBaseline(other, `v:${other}`);
    fx.setLive({
      filePath: other,
      markdown: "other needle",
      documentGeneration: 2,
      contentRevision: 2,
    });
    expect(resolved.kind === "live" && resolved.isCurrent()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 230));
    expect(patches).toHaveLength(1);
    expect(fx.reads()).toEqual([]);
    expect(search.isCurrent(run.generation)).toBe(true);
  } finally {
    search.dispose();
  }
});

it("rechecks the former file if a named save and departure overtake the debounce", async () => {
  const fx = fixture();
  const path = "/notes/draft.md";
  const other = "/notes/other.md";
  addFiles(fx, "/notes", { [path]: "old needle", [other]: "other needle" });
  fx.setBaseline(path, `v:${path}`);
  fx.setLive({ filePath: path, markdown: "old needle", isDirty: false });
  const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
  const patches: WorkspaceSearchBatch[] = [];
  const run = search.start({ query: "needle" }, (batch) => {
    if (batch.replace) patches.push(batch);
  });
  try {
    await run.done;
    fx.resetReads();
    fx.setLive({ markdown: "changed", contentRevision: 2, isDirty: true });
    fx.disk.set(path, { markdown: "changed", version: "saved" });
    fx.setBaseline(path, "saved");
    fx.setLive({ isDirty: false });
    fx.setBaseline(other, `v:${other}`);
    fx.setLive({
      filePath: other,
      markdown: "other needle",
      documentGeneration: 2,
      contentRevision: 3,
    });
    await vi.waitFor(() =>
      expect(patches.at(-1)?.groups.map((entry) => entry.path)).toEqual([other]),
    );
    expect(fx.reads().map((entry) => entry.path)).toEqual([path]);
    expect(search.isCurrent(run.generation)).toBe(true);
  } finally {
    search.dispose();
  }
});

describe("first-save search handoff", () => {
  const targetPath = "/notes/a-target.md";
  const otherPath = "/notes/z-other.md";
  const savedPath = "/notes/m-saved.md";

  async function prepare(options: { alias?: boolean; unstamped?: boolean } = {}) {
    const fx = fixture();
    fx.disk.set(targetPath, {
      markdown: "needle target",
      version: "target",
      ...(options.unstamped ? {} : { searchStamp: "file1:c1" }),
    });
    fx.disk.set(otherPath, {
      markdown: "needle other",
      version: "other",
      ...(options.unstamped ? {} : { searchStamp: "file2:c1" }),
      ...(options.alias ? { target: "/notes/physical.md" } : {}),
    });
    function publish(
      paths: readonly string[],
      firstSavePath?: string,
      publishOptions?: { checkpointId?: string; reopen?: boolean; notify?: boolean },
    ) {
      const folder = folderWith("/notes", ...paths);
      const children = folder.tree.children!.map((node) => ({
        ...node,
        mtimeMs: 1000,
        size: 12,
        searchStamp: fx.disk.get(node.path)?.searchStamp,
      }));
      fx.setTree(
        { ...folder, tree: { ...folder.tree, children } },
        publishOptions?.reopen ?? false,
        firstSavePath,
        publishOptions,
      );
    }
    publish([targetPath, otherPath]);
    fx.setLive({ markdown: "needle draft needle", isDirty: true, contentRevision: 2 });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host), {
      previewsPerFile: 1,
      totalPreviews: 2,
    });
    const batches: WorkspaceSearchBatch[] = [];
    const run = search.start({ query: "needle" }, (batch) => batches.push(batch));
    expect(await run.done).toMatchObject({
      status: "complete",
      progress: {
        totalMatches: 4,
        matchedFiles: 3,
        returnedMatches: 2,
        truncated: true,
      },
    });
    const draft = batches.flatMap(({ groups }) => groups).find(({ path }) => path === null)!;
    const changes = vi.fn();
    search.subscribeToScopeChange(changes);
    fx.resetReads();
    return {
      fx,
      search,
      run,
      draft,
      batches,
      changes,
      landSave(
        publication = true,
        order: "document-first" | "folder-first" | "merged" = "document-first",
        reopen = false,
      ) {
        fx.disk.set(savedPath, {
          markdown: "needle draft needle",
          version: "saved-version",
          ...(fx.disk.get(targetPath)?.searchStamp ? { searchStamp: "file3:c1" } : {}),
        });
        fx.setBaseline(savedPath, "saved-version");
        const savedDocument = {
          filePath: savedPath,
          isDirty: false,
          persistenceStatus: { kind: "verified" as const, checkpointId: "first-save" },
        };
        const savePublication = publication ? { checkpointId: "first-save" } : {};
        if (order === "folder-first") {
          publish([targetPath, savedPath, otherPath], publication ? savedPath : undefined, {
            ...savePublication,
            reopen,
          });
          fx.setLive(savedDocument);
          return;
        }
        if (order === "merged") {
          // Both stores update before a single folder notification: no separate snapshot event.
          fx.setLive(savedDocument, false);
        } else {
          fx.setLive(savedDocument);
        }
        publish([targetPath, savedPath, otherPath], publication ? savedPath : undefined, {
          ...savePublication,
          reopen,
        });
      },
      publish,
    };
  }

  it("moves the first-saved draft in tree order without clearing or reading unrelated bodies", async () => {
    const fx = await prepare();
    try {
      const finish = fx.search.beginFirstSaveHandoff(fx.run.generation, () => true)!;
      expect(finish).toBeTypeOf("function");
      fx.landSave();
      expect(fx.changes).not.toHaveBeenCalled();
      expect(fx.search.isCurrent(fx.run.generation)).toBe(true);
      expect(await fx.search.resolve(fx.run.generation, fx.draft)).toMatchObject({ kind: "stale" });
      await finish(true);

      expect(fx.changes).not.toHaveBeenCalled();
      expect(fx.batches.filter(({ replace }) => replace)).toHaveLength(1);
      expect(fx.batches.at(-1)).toMatchObject({
        replace: true,
        progress: {
          totalMatches: 4,
          matchedFiles: 3,
          scannedFiles: 3,
          returnedMatches: 2,
          truncated: true,
        },
        groups: [
          { path: targetPath },
          {
            path: savedPath,
            presentationId: fx.draft.id,
            matches: fx.draft.matches,
            source: { kind: "disk", filePath: savedPath, version: "saved-version" },
          },
        ],
      });
      fx.publish([targetPath, savedPath, otherPath]);
      expect(fx.fx.reads().map(({ path }) => path)).toEqual([savedPath]);
      expect(fx.search.isCurrent(fx.run.generation)).toBe(true);
    } finally {
      fx.search.dispose();
    }
  });

  it.each([
    "changed",
    "replaced",
    "unstamped",
    "alias",
    "unattributed",
    "external-refresh",
    "external-signal",
  ] as const)("invalidates the saved draft handoff when evidence is %s", async (condition) => {
    const prepared = await prepare({
      unstamped: condition === "unstamped",
      alias: condition === "alias",
    });
    try {
      const { fx, run, search, changes } = prepared;
      const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
      if (condition === "changed" || condition === "replaced") {
        const file = fx.disk.get(otherPath)!;
        fx.disk.set(otherPath, {
          ...file,
          searchStamp: condition === "changed" ? "file2:c2" : "replacement:c1",
          markdown: condition === "changed" ? "mutate other" : file.markdown,
        });
      }
      if (condition === "external-refresh") fx.startExternalRefresh();
      if (condition === "external-signal") fx.noteExternalChange();
      prepared.landSave(condition !== "unattributed");
      expect(changes).toHaveBeenCalledWith(
        condition === "unstamped" || condition === "alias"
          ? {
              kind: "first-save-reverify",
              generation: run.generation,
              rootPath: "/notes",
              session: 1,
            }
          : { kind: "invalidate" },
      );
      await finish(true);
      expect(changes).toHaveBeenCalledOnce();
      expect(search.isCurrent(run.generation)).toBe(false);
      expect(await search.resolve(run.generation, prepared.draft)).toMatchObject({ kind: "stale" });
      expect(fx.reads()).toEqual([]);
    } finally {
      prepared.search.dispose();
    }
  });

  it("keeps invalidation and rereads every member on a compatibility first-save recheck", async () => {
    const prepared = await prepare({ unstamped: true });
    try {
      const { fx, run, search, changes, batches } = prepared;
      const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
      prepared.landSave();
      await finish(true);
      expect(changes).toHaveBeenCalledWith({
        kind: "first-save-reverify",
        generation: run.generation,
        rootPath: "/notes",
        session: 1,
      });
      expect(search.isCurrent(run.generation)).toBe(false);
      expect(batches.some(({ replace }) => replace)).toBe(false);
      expect(fx.reads()).toEqual([]);

      const next = await collect(search, "needle");
      expect(next.result.status).toBe("complete");
      expect(next.groups.map(({ path }) => path)).toEqual([targetPath, savedPath]);
      expect(next.groups.every(({ presentationId }) => presentationId === undefined)).toBe(true);
      expect(fx.reads().map(({ path }) => path)).toEqual([targetPath, savedPath, otherPath]);
    } finally {
      prepared.search.dispose();
    }
  });

  it.each(["folder-first", "merged"] as const)(
    "safely falls back when folder publication arrives without a prior saved snapshot (%s)",
    async (order) => {
      const prepared = await prepare();
      try {
        const { fx, run, search, changes } = prepared;
        const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
        prepared.landSave(true, order);
        expect(changes).toHaveBeenCalledWith({ kind: "invalidate" });
        expect(changes).toHaveBeenCalledOnce();
        expect(search.isCurrent(run.generation)).toBe(false);
        await finish(true);
        expect(prepared.batches.some(({ replace }) => replace)).toBe(false);
        expect(fx.reads()).toEqual([]);

        const next = await collect(search, "needle");
        expect(next.result.status).toBe("complete");
        expect(next.groups.map(({ path }) => path)).toEqual([targetPath, savedPath]);
        expect(fx.reads().map(({ path }) => path)).toEqual([targetPath, savedPath, otherPath]);
      } finally {
        prepared.search.dispose();
      }
    },
  );

  it("ignores a late saved document snapshot after folder publication already invalidated", async () => {
    const prepared = await prepare();
    try {
      const { fx, run, search, changes } = prepared;
      const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
      prepared.landSave(true, "folder-first");
      expect(changes).toHaveBeenCalledWith({ kind: "invalidate" });
      expect(changes).toHaveBeenCalledOnce();
      fx.setLive({ markdown: "needle late snapshot", isDirty: false });
      expect(changes).toHaveBeenCalledOnce();
      await finish(true);
      expect(fx.reads()).toEqual([]);
      expect(prepared.batches.some(({ replace }) => replace)).toBe(false);
    } finally {
      prepared.search.dispose();
    }
  });

  it("safely falls back when first-save folder publication crosses a workspace session", async () => {
    const prepared = await prepare();
    try {
      const { fx, run, search, changes } = prepared;
      const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
      prepared.landSave(true, "document-first", true);
      expect(changes).toHaveBeenCalledWith({ kind: "invalidate" });
      expect(changes).toHaveBeenCalledOnce();
      expect(search.isCurrent(run.generation)).toBe(false);
      await finish(true);
      expect(fx.reads()).toEqual([]);
      expect(prepared.batches.some(({ replace }) => replace)).toBe(false);
    } finally {
      prepared.search.dispose();
    }
  });

  it.each(["stamped", "unstamped"] as const)(
    "keeps the inert first-save view while rechecking mixed skipped, failed and alias members (%s)",
    async (mode) => {
      const unstamped = mode === "unstamped";
      const fx = fixture();
      const mixedPaths = {
        target: targetPath,
        large: "/notes/b-large.md",
        invalid: "/notes/c-invalid.md",
        failed: "/notes/d-failed.md",
        missing: "/notes/e-missing.md",
        alias: "/notes/f-alias.md",
        aliasTarget: "/notes/physical.md",
      };
      const stamp = (name: string) => (unstamped ? {} : { searchStamp: `mixed:${name}` });
      fx.disk.set(targetPath, {
        markdown: "needle target",
        version: "target",
        ...stamp("target"),
      });
      fx.disk.set(mixedPaths.large, {
        markdown: "needle large",
        version: "large",
        ...stamp("large"),
      });
      fx.disk.set(mixedPaths.invalid, {
        markdown: "needle invalid",
        version: "invalid",
        ...stamp("invalid"),
      });
      fx.disk.set(mixedPaths.failed, {
        markdown: "needle failed",
        version: "failed",
        ...stamp("failed"),
      });
      fx.disk.set(mixedPaths.alias, {
        markdown: "needle alias",
        version: "alias",
        target: mixedPaths.aliasTarget,
        ...stamp("alias"),
      });
      const reads: string[] = [];
      const fallbackRead = fx.host.read.bind(fx.host);
      fx.host.read = async (root, path, metadataOnly, livePath) => {
        reads.push(path);
        if (path === mixedPaths.large)
          return { kind: "skipped", reason: "too-large", filePath: path };
        if (path === mixedPaths.invalid)
          return { kind: "skipped", reason: "invalid-utf8", filePath: path };
        if (path === mixedPaths.failed) throw new Error("synthetic read failure");
        return fallbackRead(root, path, metadataOnly, livePath);
      };
      const publish = (
        paths: readonly string[],
        firstSavePath?: string,
        options?: { checkpointId?: string; notify?: boolean; reopen?: boolean },
      ) => {
        const folder = folderWith("/notes", ...paths);
        const children = folder.tree.children!.map((node) => ({
          ...node,
          mtimeMs: 1000,
          size: 12,
          searchStamp: fx.disk.get(node.path)?.searchStamp,
        }));
        fx.setTree(
          { ...folder, tree: { ...folder.tree, children } },
          options?.reopen ?? false,
          firstSavePath,
          options,
        );
      };
      const workspaceMembers = [
        mixedPaths.target,
        mixedPaths.large,
        mixedPaths.invalid,
        mixedPaths.failed,
        mixedPaths.missing,
        mixedPaths.alias,
      ] as const;
      let search: WorkspaceTextSearch | undefined;
      try {
        publish(workspaceMembers);
        fx.setLive({ markdown: "needle draft needle", isDirty: true, contentRevision: 2 });
        search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host), {
          previewsPerFile: 1,
          totalPreviews: 3,
        });
        const initialBatches: WorkspaceSearchBatch[] = [];
        const run = search.start({ query: "needle" }, (batch) => initialBatches.push(batch));
        const initial = await run.done;
        expect(initial).toMatchObject({
          status: "complete",
          progress: {
            matchedFiles: 3,
            totalMatches: 4,
            issueCounts: { "too-large": 1, "invalid-utf8": 1, "read-failed": 1, missing: 1 },
          },
        });
        expect(
          initialBatches
            .flatMap(({ issues }) => issues)
            .map(({ reason }) => reason)
            .toSorted(),
        ).toEqual(["invalid-utf8", "missing", "read-failed", "too-large"]);
        const changes = vi.fn();
        search.subscribeToScopeChange(changes);
        const savedFacts = {
          markdown: "needle draft needle",
          version: "saved-version",
          ...stamp("saved"),
        };
        const save = (options?: { reopen?: boolean; mutateBefore?: () => void }) => {
          options?.mutateBefore?.();
          fx.disk.set(savedPath, savedFacts);
          fx.setBaseline(savedPath, "saved-version");
          fx.setLive({
            filePath: savedPath,
            isDirty: false,
            persistenceStatus: { kind: "verified", checkpointId: "first-save" },
          });
          publish(
            [...workspaceMembers.slice(0, 1), savedPath, ...workspaceMembers.slice(1)],
            savedPath,
            {
              checkpointId: "first-save",
              reopen: options?.reopen,
            },
          );
        };
        const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
        reads.length = 0;
        save();
        expect(changes).toHaveBeenCalledWith({
          kind: "first-save-reverify",
          generation: run.generation,
          rootPath: "/notes",
          session: 1,
        });
        expect(search.isCurrent(run.generation)).toBe(false);
        await finish(true);
        expect(initialBatches.some(({ replace }) => replace)).toBe(false);
        expect(reads).toEqual([]);

        const next = await collect(search, "needle");
        expect(next.result.status).toBe("complete");
        expect(next.result.progress.issueCounts).toMatchObject({
          "too-large": 1,
          "invalid-utf8": 1,
          "read-failed": 1,
          missing: 1,
        });
        expect(next.issues.map(({ reason }) => reason).toSorted()).toEqual([
          "invalid-utf8",
          "missing",
          "read-failed",
          "too-large",
        ]);
        expect(next.groups.map(({ path }) => path)).toEqual([
          targetPath,
          savedPath,
          mixedPaths.alias,
        ]);
        expect(next.groups.every(({ presentationId }) => presentationId === undefined)).toBe(true);
        expect(reads.toSorted()).toEqual(
          [
            targetPath,
            savedPath,
            mixedPaths.large,
            mixedPaths.invalid,
            mixedPaths.failed,
            mixedPaths.missing,
            mixedPaths.alias,
          ].toSorted(),
        );
      } finally {
        search?.dispose();
      }
    },
  );

  it.each(["stamp-change", "external-change", "session-change"] as const)(
    "rejects first-save view retention for a mixed directory when evidence is %s",
    async (condition) => {
      const fx = fixture();
      const mixedPaths = {
        target: targetPath,
        large: "/notes/b-large.md",
        alias: "/notes/f-alias.md",
        aliasTarget: "/notes/physical.md",
      };
      fx.disk.set(targetPath, {
        markdown: "needle target",
        version: "target",
        ...mixedStamp("target"),
      });
      fx.disk.set(mixedPaths.large, {
        markdown: "needle large",
        version: "large",
        ...mixedStamp("large"),
      });
      fx.disk.set(mixedPaths.alias, {
        markdown: "needle alias",
        version: "alias",
        target: mixedPaths.aliasTarget,
        ...mixedStamp("alias"),
      });
      const fallbackRead = fx.host.read.bind(fx.host);
      fx.host.read = async (root, path, metadataOnly, livePath) => {
        if (path === mixedPaths.large)
          return { kind: "skipped", reason: "too-large", filePath: path };
        return fallbackRead(root, path, metadataOnly, livePath);
      };
      const publish = (
        paths: readonly string[],
        firstSavePath?: string,
        options?: { checkpointId?: string; reopen?: boolean },
      ) => {
        const folder = folderWith("/notes", ...paths);
        const children = folder.tree.children!.map((node) => ({
          ...node,
          mtimeMs: 1000,
          size: 12,
          searchStamp: fx.disk.get(node.path)?.searchStamp,
        }));
        fx.setTree(
          { ...folder, tree: { ...folder.tree, children } },
          options?.reopen ?? false,
          firstSavePath,
          options,
        );
      };
      const workspaceMembers = [mixedPaths.target, mixedPaths.large, mixedPaths.alias] as const;
      let search: WorkspaceTextSearch | undefined;
      try {
        publish(workspaceMembers);
        fx.setLive({ markdown: "needle draft needle", isDirty: true, contentRevision: 2 });
        search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
        const run = search.start({ query: "needle" });
        await run.done;
        const changes = vi.fn();
        search.subscribeToScopeChange(changes);
        const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
        fx.resetReads();
        if (condition === "external-change") fx.noteExternalChange();
        if (condition === "stamp-change")
          fx.disk.set(targetPath, {
            ...fx.disk.get(targetPath)!,
            searchStamp: "mixed:target:changed",
          });
        fx.disk.set(savedPath, {
          markdown: "needle draft needle",
          version: "saved-version",
          ...mixedStamp("saved"),
        });
        fx.setBaseline(savedPath, "saved-version");
        fx.setLive({
          filePath: savedPath,
          isDirty: false,
          persistenceStatus: { kind: "verified", checkpointId: "first-save" },
        });
        publish([savedPath, ...workspaceMembers], savedPath, {
          checkpointId: "first-save",
          reopen: condition === "session-change",
        });
        expect(changes).toHaveBeenCalledWith({ kind: "invalidate" });
        expect(search.isCurrent(run.generation)).toBe(false);
        await finish(true);
        expect(fx.reads()).toEqual([]);
      } finally {
        search?.dispose();
      }
    },
  );

  it("rejects a saved file whose reread version does not match the save receipt", async () => {
    const prepared = await prepare();
    try {
      const { fx, run, search, changes } = prepared;
      const finish = search.beginFirstSaveHandoff(run.generation, () => true)!;
      prepared.landSave();
      const saved = fx.disk.get(savedPath)!;
      fx.disk.set(savedPath, { ...saved, version: "replacement-version" });
      await finish(true);
      expect(changes).toHaveBeenCalledOnce();
      expect(search.isCurrent(run.generation)).toBe(false);
      expect(prepared.batches.some(({ replace }) => replace)).toBe(false);
      expect(fx.reads().map(({ path }) => path)).toEqual([savedPath]);
    } finally {
      prepared.search.dispose();
    }
  });

  it("revokes a pending handoff when a later navigation cancels it before disk verification", async () => {
    const prepared = await prepare();
    try {
      const { fx, run, search, changes } = prepared;
      let current = true;
      const finish = search.beginFirstSaveHandoff(run.generation, () => current)!;
      prepared.landSave();
      const pending = finish(true);
      current = false;
      await pending;
      expect(changes).toHaveBeenCalledOnce();
      expect(search.isCurrent(run.generation)).toBe(false);
      expect(prepared.batches.some(({ replace }) => replace)).toBe(false);
      expect(fx.reads().every(({ path }) => path === savedPath)).toBe(true);
    } finally {
      prepared.search.dispose();
    }
  });
});
