import {
  basename,
  createRuntimeFileService,
  isSameOrChildPath,
  joinPath,
  normalizePath,
  type FileServiceAdapter,
  type MarkdownDocumentFile,
  type MarkdownFolder,
  type NativeSaveAdapter,
  type NativeSaveRuntimeRegistration,
  type RuntimeFileService,
} from "@md-editor/file-system";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchPorts,
} from "../app/search/workspace-search-types";
import {
  setWorkspacePathsExistOverride,
  setWorkspaceSearchReaderOverride,
  setWorkspaceTextEditsOverride,
} from "../desktop/file-adapter";
import { createOrderedDesktopSaveAdapter } from "../desktop/ordered-save-context";
import type {
  AppliedWorkspaceTextEdit,
  WorkspaceTextEditPayload,
  WorkspaceTextEditResult,
} from "../types";
import { findFileTreeNode } from "../app/files/file-tree-mutations";
import {
  fileTreeNameExtension,
  fileTreeRenameTargetName,
  isFileTreeChildName,
  withDefaultMarkdownExtension,
} from "../app/files/file-tree-item-names";

const EPOCH_STORAGE_KEY = "md-editor:e2e:save-runtime-epoch";
const DEFAULT_FIXTURE_PATH = "/fixtures/s1-scroll.md";

const files = new Map<string, string>([
  [
    DEFAULT_FIXTURE_PATH,
    Array.from({ length: 120 }, (_, index) => `## Section ${index + 1}\n\nLine ${index + 1}.`)
      .join("\n\n")
      .concat("\n"),
  ],
  ["/fixtures/same-a.md", "# Identical\n"],
  ["/fixtures/same-b.md", "# Identical\n"],
  [
    "/fixtures/m1-s2-media.md",
    [
      "# Media",
      "",
      'Before [label](https://example.com "title") after.',
      "",
      '![failed preview](missing-image.png "Caption")',
      "",
      "---",
      "",
      "Setext visual",
      "=============",
      "",
      "Default <https://explicit.example> and https://bare.example/path.",
      "",
      "[reference label][ref]",
      "",
      '[ref]: https://reference.example "Reference"',
      "",
      "[^note]",
      "",
      "[^note]: Footnote body",
      "",
      "```md",
      "https://raw.example [^raw]",
      "```",
      "",
      "| value |",
      "| --- |",
      "| [^table] |",
      "",
      "<div>[^html]</div>",
      "",
      '<Component value="[^mdx]" />',
      "",
      "Tail",
      "",
    ].join("\n"),
  ],
  [
    "/fixtures/m1-frontmatter.md",
    [
      "---",
      "# exact source comment",
      'title: "Exact title"',
      "defaults: &defaults enabled",
      "copy: *defaults",
      "---",
      "# Body",
      "",
      "<div>HTML stays raw</div>",
      "",
      '<Component value="MDX stays raw" />',
      "",
    ].join("\n"),
  ],
]);

let fixtureFileRevision = 0n;
let fixtureSearchStampsEnabled = true;
const fixtureSearchStamps = new Map(
  Array.from(files.keys(), (path) => [path, `e2e-file:${++fixtureFileRevision}`] as const),
);

/** Simulate hosts without a reliable change stamp (e.g. Windows) in the browser fixture. */
export function setE2eWorkspaceSearchStamps(enabled: boolean): void {
  fixtureSearchStampsEnabled = enabled;
}

/** The browser probe can attach the same stamp when overriding the synthetic reader. */
export function readE2eWorkspaceSearchStamp(path: string): string | undefined {
  return fixtureSearchStampsEnabled ? fixtureSearchStamps.get(path) : undefined;
}

function writeFixtureFile(path: string, markdown: string): void {
  files.set(path, markdown);
  fixtureSearchStamps.set(path, `e2e-file:${++fixtureFileRevision}`);
}

function removeFixtureFile(path: string): void {
  files.delete(path);
  fixtureSearchStamps.delete(path);
}

let attachCount = 0;
let factoryCount = 0;
let nativeSaveCount = 0;
let activeNativeJobs = 0;
let maxConcurrentNativeJobs = 0;
let currentRegistration: NativeSaveRuntimeRegistration | null = null;
let folderEmpty = false;
const saveBehaviors: E2eSaveBehavior[] = [];
const saveLog: E2eSaveLogEntry[] = [];
const treeMutationCounts = { create: 0, rename: 0, delete: 0 };
const openedMarkdownPaths: string[] = [];
function createHeldTreeReceipt() {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((resume) => {
    resolve = resume;
  });
  return { promise, resolve: () => resolve?.() };
}

let heldCreateReceipt: ReturnType<typeof createHeldTreeReceipt> | null = null;
let heldRenameReceipt: ReturnType<typeof createHeldTreeReceipt> | null = null;

export function holdE2eTreeCreateReceipt(): void {
  heldCreateReceipt = createHeldTreeReceipt();
}

export function releaseE2eTreeCreateReceipt(): void {
  heldCreateReceipt?.resolve();
  heldCreateReceipt = null;
}

export function holdE2eTreeRenameReceipt(): void {
  heldRenameReceipt = createHeldTreeReceipt();
}

export function releaseE2eTreeRenameReceipt(): void {
  heldRenameReceipt?.resolve();
  heldRenameReceipt = null;
}

export interface E2eSaveBehavior {
  readonly status: "success" | "warning" | "failure" | "cancel" | "indeterminate";
  readonly actualPath?: string;
  readonly delayMs?: number;
}

export interface E2eSaveLogEntry {
  readonly checkpointSequence: number;
  readonly filePath: string | null;
  readonly markdownLf: string;
  readonly runtimeSequence: number;
  readonly status: E2eSaveBehavior["status"];
}

export interface E2ePlatformDiagnostics {
  readonly attachCount: number;
  readonly factoryCount: number;
  readonly nativeSaveCount: number;
  readonly maxConcurrentNativeJobs: number;
  readonly registration: NativeSaveRuntimeRegistration | null;
  readonly saveLog: readonly E2eSaveLogEntry[];
  readonly treeMutationCounts: Readonly<typeof treeMutationCounts>;
  readonly openedMarkdownPaths: readonly string[];
}

export function attachE2eSaveRuntime(): Promise<NativeSaveRuntimeRegistration> {
  attachCount += 1;
  const previousEpoch = Number.parseInt(localStorage.getItem(EPOCH_STORAGE_KEY) ?? "0", 10);
  const epoch = Number.isSafeInteger(previousEpoch) && previousEpoch >= 0 ? previousEpoch + 1 : 1;
  localStorage.setItem(EPOCH_STORAGE_KEY, String(epoch));
  currentRegistration = Object.freeze({ epoch, id: epoch, sequenceSeed: 0 });
  return Promise.resolve(currentRegistration);
}

export function createE2eRuntimeFileService(
  registration: NativeSaveRuntimeRegistration,
): RuntimeFileService {
  factoryCount += 1;
  return createRuntimeFileService(
    createE2eFileAdapter(),
    createE2eNativeSaveAdapter(),
    registration,
  );
}

export function getE2ePlatformDiagnostics(): E2ePlatformDiagnostics {
  return Object.freeze({
    attachCount,
    factoryCount,
    nativeSaveCount,
    maxConcurrentNativeJobs,
    registration: currentRegistration,
    saveLog: Object.freeze([...saveLog]),
    treeMutationCounts: Object.freeze({ ...treeMutationCounts }),
    openedMarkdownPaths: Object.freeze([...openedMarkdownPaths]),
  });
}

export function enqueueE2eSaveBehavior(behavior: E2eSaveBehavior): void {
  saveBehaviors.push(Object.freeze({ ...behavior }));
}

export function setE2eFolderEmpty(empty: boolean): void {
  folderEmpty = empty;
}

/** 可选的合成工作区根路径/空目录（仅 e2e 夹具；默认 `/fixtures`）。 */
let workspaceRoot = "/fixtures";
let workspaceEmptyDirectories: readonly string[] = [];

export function setE2eWorkspaceFiles(documents: Readonly<Record<string, string>>): void {
  files.clear();
  fixtureSearchStamps.clear();
  for (const [path, markdown] of Object.entries(documents)) writeFixtureFile(path, markdown);
}

export function setE2eWorkspaceRoot(rootPath: string): void {
  workspaceRoot = normalizePath(rootPath);
}

export function setE2eWorkspaceEmptyDirectories(paths: readonly string[]): void {
  workspaceEmptyDirectories = paths.map(normalizePath);
}

export function readE2eMarkdown(path: string): string | null {
  return files.get(path) ?? null;
}

/**
 * 批量存在性夹具（代替原生 `check_workspace_paths_exist`）。
 *
 * 内存树只有文件条目，目录靠后代推断：先做词法的工作区包含判断（不存在的路径没有真实身份，
 * 也不能当工作区外的存在性探针），再判断文件本身或其任一后代存在。输出与输入等长。
 */
export function checkE2eWorkspacePathsExist(
  rootPath: string,
  paths: readonly string[],
): Promise<readonly boolean[]> {
  const root = normalizePath(rootPath);
  return Promise.resolve(
    paths.map((path) => {
      const target = normalizePath(path);
      if (!isSameOrChildPath(target, root)) return false;
      if (files.has(target)) return true;
      const prefix = target.endsWith("/") ? target : `${target}/`;
      for (const existing of files.keys()) {
        if (existing.startsWith(prefix)) return true;
      }
      return false;
    }),
  );
}

// e2e 构建把批量存在性接到内存夹具；生产构建不会加载本模块（注入处也会拒绝）。
setWorkspacePathsExistOverride(checkE2eWorkspacePathsExist);

/**
 * 内存夹具的内容版本令牌。
 *
 * 与原生 `sha256:` 摘要不同不重要：只要同一份夹具内「同一内容 → 同一令牌、不同内容 → 不同令牌」，
 * 版本校验与回滚的语义就与原生一致。
 */
function e2eContentVersion(markdown: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < markdown.length; index += 1) {
    hash ^= markdown.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `e2e:${markdown.length}:${hash.toString(16)}`;
}

/** 未携带基线（`undefined`/`null`）视为不校验，否则必须字节级一致。 */
function matchesVersion(markdown: string, expected: string | null | undefined): boolean {
  return expected === null || expected === undefined || e2eContentVersion(markdown) === expected;
}

/**
 * 批量改写的内存实现（代替原生 `apply_workspace_text_edits`）。
 *
 * 与原生同语义：入口拒绝重复路径，逐文件校验 `expectedVersion`，任一失败即用旧内容回滚
 * 已写文件并上报；失败时 `applied` 只包含回滚失败、仍持有新内容的文件。
 */
export function applyE2eWorkspaceTextEdits(
  rootPath: string,
  edits: readonly WorkspaceTextEditPayload[],
): Promise<WorkspaceTextEditResult> {
  const root = normalizePath(rootPath);
  const seen = new Set<string>();
  const resolved: { readonly path: string; readonly edit: WorkspaceTextEditPayload }[] = [];

  // 与原生一致：入口先把整批校验完（工作区内 + 无重复），一个字节都不写。
  for (const edit of edits) {
    const path = normalizePath(edit.path);
    if (!isSameOrChildPath(path, root)) {
      return Promise.reject(new Error(`${path} is outside opened folder ${root}.`));
    }
    if (seen.has(path)) return Promise.reject(new Error(`Duplicate workspace edit for ${path}.`));
    seen.add(path);
    resolved.push({ path, edit });
  }

  const previous = new Map<string, string>();
  const applied: AppliedWorkspaceTextEdit[] = [];

  for (const { path, edit } of resolved) {
    const before = files.get(path);
    if (before === undefined) {
      return Promise.resolve(
        rollbackTextEdits(applied, previous, {
          path,
          phase: "read",
          code: "read-failed:not-found",
        }),
      );
    }
    if (!matchesVersion(before, edit.expectedVersion)) {
      return Promise.resolve(
        rollbackTextEdits(applied, previous, {
          path,
          phase: "conflict",
          code: "target-changed",
        }),
      );
    }

    previous.set(path, before);
    writeFixtureFile(path, edit.markdown);
    applied.push({ path, version: e2eContentVersion(edit.markdown) });
  }

  return Promise.resolve({ applied, failure: null, rollback: null });
}

/** 失败时把已写文件恢复为旧内容并返回结果（内存写入不会失败，故 `failed` 恒为空）。 */
function rollbackTextEdits(
  applied: readonly AppliedWorkspaceTextEdit[],
  previous: ReadonlyMap<string, string>,
  failure: NonNullable<WorkspaceTextEditResult["failure"]>,
): WorkspaceTextEditResult {
  for (const entry of applied) writeFixtureFile(entry.path, previous.get(entry.path) ?? "");
  return {
    applied: [],
    failure,
    rollback: { restored: applied.map((entry) => entry.path), failed: [] },
  };
}

// e2e 构建把批量写接到内存夹具；生产构建不会加载本模块（注入处也会拒绝）。
setWorkspaceTextEditsOverride(applyE2eWorkspaceTextEdits);
export const readE2eWorkspaceSearchFile: WorkspaceSearchPorts["read"] = async (
  rootPath,
  path,
  metadataOnly,
  livePath,
) => {
  if (!isSameOrChildPath(path, rootPath)) return { kind: "skipped", reason: "outside-workspace" };
  const document = documentAt(path);
  if (!document?.version) return { kind: "skipped", reason: "missing" };
  const stamp = readE2eWorkspaceSearchStamp(path);
  const evidence = stamp ? { searchStamp: stamp } : {};
  if (metadataOnly || document.filePath === livePath)
    return { kind: "eligible", filePath: document.filePath, ...evidence };
  if (new TextEncoder().encode(document.markdown).byteLength > WORKSPACE_SEARCH_MAX_BYTES) {
    return { kind: "skipped", reason: "too-large" };
  }
  return { kind: "read", document: { ...document, version: document.version }, ...evidence };
};
setWorkspaceSearchReaderOverride(readE2eWorkspaceSearchFile);

function createE2eFileAdapter(): FileServiceAdapter {
  return {
    async openMarkdownFile() {
      return documentAt(DEFAULT_FIXTURE_PATH);
    },
    async openMarkdownFolder() {
      return fixtureFolder();
    },
    async readMarkdownFile(path) {
      openedMarkdownPaths.push(path);
      const document = documentAt(path);
      if (!document) {
        throw new Error(`Fixture does not exist: ${path}`);
      }
      return document;
    },
    async readWorkspaceMarkdownFile(rootPath, path) {
      const document = path.startsWith(`${rootPath}/`) ? documentAt(path) : null;
      if (!document) throw new Error(`Workspace fixture does not exist: ${path}`);
      return document;
    },
    async refreshMarkdownFolder() {
      return fixtureFolder();
    },
    async createMarkdownTreeItem(input) {
      treeMutationCounts.create += 1;
      const held = heldCreateReceipt;
      try {
        const name = requireFixtureChildName(input.name);
        const path = joinPath(
          input.parentPath,
          input.kind === "markdown" ? withDefaultMarkdownExtension(name) : name,
        );
        if (findFileTreeNode(fixtureFolder().tree, path))
          throw new Error(`${path} already exists.`);
        if (input.kind === "markdown") {
          requireFixtureMarkdownName(basename(path));
          writeFixtureFile(path, "");
        } else {
          workspaceEmptyDirectories = [...workspaceEmptyDirectories, path];
        }
        return { folder: fixtureFolder(), affectedPath: path };
      } finally {
        // Keep even a conflict pending so tests can leave and revisit the input.
        if (held) await held.promise;
      }
    },
    async renameMarkdownTreeItem(input) {
      treeMutationCounts.rename += 1;
      const tree = fixtureFolder().tree;
      const source = findFileTreeNode(tree, input.path);
      if (!source) throw new Error(`Missing fixture: ${input.path}`);
      const name = fileTreeRenameTargetName(source, requireFixtureChildName(input.name));
      if (source.kind === "markdown") requireFixtureMarkdownName(name);
      if (source.kind === "asset") {
        const original = fileTreeNameExtension(source.name);
        if (!FIXTURE_IMAGE_EXTENSIONS.test(original ?? ""))
          throw new Error("Only Markdown files and image assets can be renamed here.");
        if (fileTreeNameExtension(name)?.toLowerCase() !== original?.toLowerCase())
          throw new Error(`Images must keep their file extension (.${original}).`);
      }
      const nextPath = `${input.path.slice(0, input.path.lastIndexOf("/"))}/${name}`;
      if (findFileTreeNode(tree, nextPath)) {
        throw new Error(`${nextPath} already exists.`);
      }
      const members = Array.from(files).filter(([path]) => isSameOrChildPath(path, input.path));
      for (const [path, markdown] of members) {
        removeFixtureFile(path);
        writeFixtureFile(`${nextPath}${path.slice(input.path.length)}`, markdown);
      }
      workspaceEmptyDirectories = workspaceEmptyDirectories.map((path) =>
        isSameOrChildPath(path, input.path) ? `${nextPath}${path.slice(input.path.length)}` : path,
      );
      const result = { folder: fixtureFolder(), affectedPath: nextPath };
      await heldRenameReceipt?.promise;
      return result;
    },
    async moveMarkdownTreeItem(input) {
      if (isSameOrChildPath(input.parentPath, input.path)) {
        throw new Error(`Cannot move ${input.path} into its own subtree.`);
      }
      const nextPath = joinPath(input.parentPath, basename(input.path));
      const moved = [...files.keys()].filter((path) => isSameOrChildPath(path, input.path));
      const movedPaths = new Set(moved);
      const conflicts = [...files.keys()].some(
        (path) => !movedPaths.has(path) && isSameOrChildPath(path, nextPath),
      );
      if (conflicts) {
        throw new Error(`${nextPath} already exists.`);
      }
      // 内存夹具模拟原生移动：文件夹下的文档随前缀一起搬到新路径。
      for (const path of moved) {
        const markdown = files.get(path) ?? "";
        removeFixtureFile(path);
        writeFixtureFile(`${nextPath}${path.slice(input.path.length)}`, markdown);
      }
      return { folder: fixtureFolder(), affectedPath: nextPath };
    },
    async deleteMarkdownTreeItem(input) {
      treeMutationCounts.delete += 1;
      for (const path of files.keys())
        if (isSameOrChildPath(path, input.path)) removeFixtureFile(path);
      workspaceEmptyDirectories = workspaceEmptyDirectories.filter(
        (path) => !isSameOrChildPath(path, input.path),
      );
      return { folder: fixtureFolder(), affectedPath: null };
    },
  };
}

function createE2eNativeSaveAdapter(): NativeSaveAdapter {
  let previous:
    | {
        sequence: number;
        throughSequence: number;
        batchId: number;
        generation: number;
        sourcePath: string | null;
        path: string;
        original?: string;
        version: string;
      }
    | undefined;
  return createOrderedDesktopSaveAdapter(async (job, protection) => {
    activeNativeJobs += 1;
    maxConcurrentNativeJobs = Math.max(maxConcurrentNativeJobs, activeNativeJobs);
    nativeSaveCount += 1;
    try {
      const behavior = saveBehaviors.shift() ?? { status: "success" as const };
      if (behavior.delayMs && behavior.delayMs > 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, behavior.delayMs));
      }
      const selected =
        behavior.actualPath ??
        (job.destination.kind === "current-path"
          ? job.destination.path
          : (job.destination.suggestedPath ??
            `/fixtures/saved-${job.orderingToken.runtimeSequence}.md`));
      const name = basename(selected);
      const extensionAdded = job.destination.kind === "prompt" && !name.slice(1).includes(".");
      const path = extensionAdded ? `${selected}.md` : selected;
      const earlier = previous;
      previous = undefined;
      const { runtimeSequence } = job.orderingToken;
      const sameDocument =
        earlier?.batchId === protection.batchId &&
        earlier.generation === job.documentGeneration &&
        earlier.sourcePath === protection.sourcePath;
      const continuous =
        sameDocument &&
        earlier.sequence === protection.previousConfirmedSequence &&
        earlier.throughSequence + 1 === runtimeSequence;
      saveLog.push(
        Object.freeze({
          checkpointSequence: job.checkpointSequence,
          filePath: behavior.status === "success" || behavior.status === "warning" ? path : null,
          markdownLf: job.markdownLf,
          runtimeSequence: job.orderingToken.runtimeSequence,
          status: behavior.status,
        }),
      );

      if (behavior.status === "failure") {
        if (continuous && job.destination.kind === "current-path" && earlier.path === path) {
          previous = { ...earlier, throughSequence: runtimeSequence };
        }
        return {
          status: "not-committed",
          disposition: "failed",
          runtimeSequence: job.orderingToken.runtimeSequence,
          phase: "rename",
          errorCode: "e2e-rename-failed",
        };
      }
      if (behavior.status === "cancel") {
        if (continuous && job.destination.kind === "prompt") {
          previous = { ...earlier, throughSequence: runtimeSequence };
        }
        return {
          status: "not-committed",
          disposition: "cancelled",
          runtimeSequence: job.orderingToken.runtimeSequence,
          phase: "dialog",
        };
      }
      if (behavior.status === "indeterminate") {
        return {
          status: "indeterminate",
          runtimeSequence: job.orderingToken.runtimeSequence,
          errorCode: "e2e-transport-unknown",
        };
      }

      if (protection.protectedPaths.includes(path)) {
        return {
          status: "not-committed",
          disposition: "failed",
          runtimeSequence: job.orderingToken.runtimeSequence,
          phase: "validation",
          errorCode: "save-target-locked",
        };
      }
      if (extensionAdded && files.has(path)) {
        return {
          status: "not-committed",
          disposition: "failed",
          runtimeSequence: job.orderingToken.runtimeSequence,
          phase: "validation",
          errorCode: "save-target-extension-collision",
        };
      }
      const original =
        job.destination.kind === "current-path" ? job.destination.expectedVersion : undefined;
      // Legacy fixtures can inject a different receipt path. The checkpoint's version
      // still describes the requested file, while the fixture writes the selected path.
      const versionPath = job.destination.kind === "current-path" ? job.destination.path : path;
      const matchingPredecessor =
        sameDocument &&
        versionPath === path &&
        earlier.path === versionPath &&
        original !== undefined &&
        (original === earlier.original || original === earlier.version);
      if (matchingPredecessor && !continuous) {
        return {
          status: "not-committed",
          disposition: "failed",
          runtimeSequence,
          phase: "validation",
          errorCode: "save-predecessor-unconfirmed",
        };
      }
      const expected = matchingPredecessor ? earlier.version : original;
      const persisted = files.get(versionPath);
      if (
        expected !== undefined &&
        (persisted === undefined || e2eContentVersion(persisted) !== expected)
      ) {
        return {
          status: "conflict",
          runtimeSequence: job.orderingToken.runtimeSequence,
          filePath: versionPath,
          reason: persisted === undefined ? "target-missing" : "target-changed",
        };
      }
      writeFixtureFile(path, job.markdownLf);
      const version = e2eContentVersion(job.markdownLf);
      if (versionPath === path) {
        previous = {
          sequence: runtimeSequence,
          throughSequence: runtimeSequence,
          batchId: protection.batchId,
          generation: job.documentGeneration,
          sourcePath: protection.sourcePath,
          path,
          version,
          ...(original === undefined ? {} : { original }),
        };
      }
      return {
        status: "committed",
        runtimeSequence: job.orderingToken.runtimeSequence,
        filePath: path,
        version,
        warnings:
          behavior.status === "warning"
            ? [
                {
                  code: "asset-directory-registration-failed",
                  message: "E2E asset registration warning",
                },
              ]
            : [],
      };
    } finally {
      activeNativeJobs -= 1;
    }
  });
}

function documentAt(path: string): MarkdownDocumentFile | null {
  const markdown = files.get(path);
  // 版本令牌是批量改写的前提：没有它原生端口会拒绝写入（宁可不写，也不做无基线覆盖）。
  return markdown === undefined
    ? null
    : { filePath: path, markdown, version: e2eContentVersion(markdown) };
}

// Keep these extension sets aligned with the native file commands.
const FIXTURE_MARKDOWN_EXTENSIONS = /^(md|mdx|markdown|mdown|mkd)$/iu;
const FIXTURE_IMAGE_EXTENSIONS = /^(png|jpg|jpeg|webp|gif|svg)$/iu;

function requireFixtureChildName(rawName: string): string {
  const name = rawName.trim();
  if (!name) throw new Error("Name cannot be empty.");
  if (!isFileTreeChildName(name)) throw new Error("Name must be a single file or folder name.");
  return name;
}

function isFixtureMarkdownName(name: string): boolean {
  return FIXTURE_MARKDOWN_EXTENSIONS.test(fileTreeNameExtension(name) ?? "");
}

function requireFixtureMarkdownName(name: string): void {
  if (!isFixtureMarkdownName(name))
    throw new Error("Markdown files must use .md, .mdx, or .markdown.");
}

/** 建树用的可变节点（对外仍以只读的文件树节点形状返回）。 */
interface MutableFixtureNode {
  readonly name: string;
  readonly path: string;
  readonly kind: "directory" | "markdown" | "asset";
  readonly children?: MutableFixtureNode[];
  readonly mtimeMs?: number;
  readonly size?: number;
  readonly searchStamp?: string | undefined;
}

function fixtureFolder(): MarkdownFolder {
  const rootPath = normalizePath(workspaceRoot);
  const rootName = rootPath.slice(rootPath.lastIndexOf("/") + 1) || rootPath;
  const tree: MutableFixtureNode = {
    kind: "directory",
    name: rootName,
    path: rootPath,
    children: [],
  };
  const directories = new Map<string, MutableFixtureNode>([[rootPath, tree]]);
  const rootSegments = rootPath.split("/").filter((segment) => segment.length > 0);

  const ensureDirectoryChain = (path: string): MutableFixtureNode => {
    const segments = path.split("/").filter((segment) => segment.length > 0);
    let parent = tree;
    for (let index = rootSegments.length; index < segments.length; index += 1) {
      const nodePath = `/${segments.slice(0, index + 1).join("/")}`;
      const name = segments[index]!;
      const existing = directories.get(nodePath);
      if (existing) {
        parent = existing;
        continue;
      }
      const directory: MutableFixtureNode = {
        kind: "directory",
        name,
        path: nodePath,
        children: [],
      };
      directories.set(nodePath, directory);
      parent.children!.push(directory);
      parent = directory;
    }
    return parent;
  };

  if (folderEmpty) return { rootPath, rootName, tree };

  // 目录节点由文件路径推导：拖拽需要真实的文件夹行做放置目标，分组展示也需要真实的层级。
  // ES2022 target: sorting this fresh array is local and cannot mutate fixture state.
  // oxlint-disable-next-line unicorn/no-array-sort
  const sortedPaths = [...files.keys()].sort();

  for (const path of sortedPaths) {
    if (!isSameOrChildPath(path, rootPath) || path === rootPath) continue;
    const segments = path.split("/").filter((segment) => segment.length > 0);
    const name = segments.at(-1);
    if (!name) continue;
    const parentBasePath = `/${segments.slice(0, -1).join("/")}`;
    const parent = ensureDirectoryChain(parentBasePath);
    const markdown = files.get(path) ?? "";
    const isMarkdown = isFixtureMarkdownName(name);
    parent.children!.push({
      kind: isMarkdown ? "markdown" : "asset",
      name,
      path,
      mtimeMs: 1_000,
      size: markdown.length,
      searchStamp: isMarkdown ? readE2eWorkspaceSearchStamp(path) : undefined,
    });
  }

  for (const dirPath of workspaceEmptyDirectories) {
    if (dirPath !== rootPath && !isSameOrChildPath(dirPath, rootPath)) continue;
    ensureDirectoryChain(dirPath);
  }

  sortFixtureChildren(tree);

  return { rootPath, rootName, tree };
}

function sortFixtureChildren(node: MutableFixtureNode): void {
  if (!node.children) return;
  // ES2022 target: local fixture array only.
  // oxlint-disable-next-line unicorn/no-array-sort
  node.children.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  for (const child of node.children) sortFixtureChildren(child);
}
