/**
 * @file reference-index.ts
 * @description 工作区引用索引（纯函数，不做任何 I/O）。
 *
 * 输入是「已经抽取好引用的文档集合」，输出四张表：
 * - `forward`：源文档 → 出链；
 * - `reverse`：目标文档 → 入链（与 `forward` 共用同一批边对象：`from` 是源、`to` 是目标）；
 * - `attachments`：图片、PDF 等非 Markdown 目标（只在内部记录，图上不画节点）；
 * - `unresolved`：拿不到工作区内目标的引用（目标缺失，或落在工作区外）。
 *
 * 同一对文档的同一目标只产出一条边，`count` 是引用处数，`locations` 保留**每一处**的源内
 * 范围与原始地址，供侧栏「点边列出每一处并跳到正文位置」使用。
 *
 * 目标解析复用 `@md-editor/file-system` 的唯一实现（`parseReferenceTarget` /
 * `resolveReferencePath`），本模块不自行解码、截断或拼接地址。存在性判定是异步 I/O，
 * 宿主先批量查好再以同步谓词 `pathExists` 注入，因此索引本身保持纯函数、可直接单测。
 */

import type {
  MarkdownReference,
  MarkdownReferenceKind,
  MarkdownSourceRange,
} from "@md-editor/editor";
import {
  basename,
  collectReferenceTargetCandidatesSync,
  isSameOrChildPath,
  normalizePath,
  parseReferenceTarget,
  referenceCandidatePaths,
  resolveReferenceTargetSync,
} from "@md-editor/file-system";
import type { ReferenceOccurrence } from "./reference-extraction";

/** 文档内容的来源：磁盘读取，或打开文档的编辑缓冲区快照。 */
export type ReferenceDocumentSource = "disk" | "buffer";

/** 索引输入的一份文档。 */
export interface ReferenceIndexDocument {
  readonly path: string;
  /**
   * 正文快照。
   *
   * 索引只读 `references`（位置一律用源码偏移表达），不依赖正文；扫描命中缓存时正文不入
   * 内存，因此这里可选。
   */
  readonly markdown?: string;
  readonly references: readonly MarkdownReference[];
  /**
   * 与 `references` 一一对应的 1 起行号。
   *
   * 行号只能由读过正文的一方（扫描器 / 覆盖层）算出来：索引与缓存都不保留正文，
   * 但「引用位置」列表需要行号来区分同一文档里的多处引用。
   */
  readonly referenceLines?: readonly number[];
  readonly referenceOccurrences?: readonly ReferenceOccurrence[];
  readonly retrySourceDigest?: Promise<string | null>;
  readonly source: ReferenceDocumentSource;
}

/** 一处引用在源文档内的位置。 */
export interface ReferenceLocation {
  /** 引用所在的源文档。 */
  readonly sourcePath: string;
  readonly kind: MarkdownReferenceKind;
  /** 整条引用语法（含方括号）的源内范围。 */
  readonly sourceRange: MarkdownSourceRange;
  /** 目标地址文本的源内范围（引用式使用指向定义里的地址）。 */
  readonly targetRange: MarkdownSourceRange;
  /** 地址原文，未解码、未剥离 query。 */
  readonly rawTarget: string;
  /** 引用所在行号（1 起）；正文不可得时为 `null`。 */
  readonly line: number | null;
  /** 用当前正文重新定位时，只采用身份仍能匹配的引用。 */
  readonly occurrence?: ReferenceOccurrence;
}

/** 文档之间的合并边：同一对文档的多处引用合并为一条，计数与全部位置都保留。 */
export interface ReferenceEdge {
  /** 引用来源文档的规范化绝对路径。 */
  readonly from: string;
  /** 引用目标文档的规范化绝对路径。 */
  readonly to: string;
  /** 引用处数。 */
  readonly count: number;
  readonly locations: readonly ReferenceLocation[];
}

/** 附件引用（图片、PDF 等非 Markdown 目标）。 */
export interface ReferenceAttachment {
  readonly sourcePath: string;
  /** 目标文件的规范化绝对路径。 */
  readonly path: string;
  readonly kind: MarkdownReferenceKind;
  readonly sourceRange: MarkdownSourceRange;
  readonly targetRange: MarkdownSourceRange;
  readonly rawTarget: string;
  /** 目标文件是否存在于磁盘（由宿主注入的存在性谓词判定）。 */
  readonly exists: boolean;
}

/** 未解析原因：目标不存在，或落在当前工作区之外。 */
export type UnresolvedReferenceReason = "missing" | "outside-workspace";

/** 没能成为索引边的引用。 */
export interface UnresolvedReference {
  readonly sourcePath: string;
  readonly rawTarget: string;
  /** 解析出的绝对路径；`outside-workspace` 时也在工作区外。 */
  readonly path: string;
  readonly sourceRange: MarkdownSourceRange;
  readonly reason: UnresolvedReferenceReason;
}

/** 工作区引用索引。 */
export interface ReferenceIndex {
  /** 去重（同一路径 buffer 优先于 disk）并按路径排序的文档。 */
  readonly documents: readonly ReferenceIndexDocument[];
  /** 源文档 → 出链；没有出链的文档不出现在 map 里，消费方按空数组处理。 */
  readonly forward: ReadonlyMap<string, readonly ReferenceEdge[]>;
  /** 目标文档 → 入链；边对象与 `forward` 共享。 */
  readonly reverse: ReadonlyMap<string, readonly ReferenceEdge[]>;
  readonly attachments: readonly ReferenceAttachment[];
  readonly unresolved: readonly UnresolvedReference[];
}

export interface BuildReferenceIndexOptions {
  /**
   * 工作区根目录。
   *
   * 提供时 `/docs/a.md` 这类绝对地址按工作区根解析；未提供时按文件系统绝对路径解析，
   * 与打开链路的语义保持一致。
   */
  readonly workspaceRoot?: string | null;
  /**
   * 目标存在性判定（同步）。
   *
   * 由宿主预取（见 `collectReferenceTargets`）。缺省时只有索引内的文档算存在，
   * 因此未注入时工作区内的非文档目标会被记为 `missing`。
   */
  readonly pathExists?: (absolutePath: string) => boolean;
}

/** 与原生层 `is_markdown_path` 保持一致的扩展名集合。 */
const MARKDOWN_EXTENSIONS = new Set(["md", "mdx", "markdown", "mdown", "mkd"]);

function extensionOf(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function isMarkdownTarget(path: string): boolean {
  return MARKDOWN_EXTENSIONS.has(extensionOf(path));
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * 合并同一路径的磁盘文档与缓冲区快照：缓冲区优先，且输出按路径排序保证确定性。
 */
function dedupeDocuments(
  documents: readonly ReferenceIndexDocument[],
): readonly ReferenceIndexDocument[] {
  const byPath = new Map<string, ReferenceIndexDocument>();
  for (const document of documents) {
    const path = normalizePath(document.path);
    const normalized = path === document.path ? document : { ...document, path };
    const existing = byPath.get(path);
    if (!existing || (existing.source === "disk" && normalized.source === "buffer")) {
      byPath.set(path, normalized);
    }
  }
  return [...byPath.values()].toSorted((left, right) => comparePaths(left.path, right.path));
}

/** 解析后的引用目标；`null` 表示外部链接、纯锚点或空地址（不进入索引）。 */
interface ResolvedIndexTarget {
  readonly path: string;
  readonly outsideWorkspace: boolean;
}

/**
 * 解析引用目标为索引使用的绝对路径。
 *
 * 候选链与判定规则来自 `@md-editor/file-system` 的唯一实现（与链接校验、点击打开、链接修复计划共享）：
 * 绝对地址先按工作区根、再回退文件系统绝对路径。`isKnown` 用来判断「候选是否可当作存在」——
 * 它既包括磁盘存在性，也包括「已经是本篇索引里的文档」，否则已经索引的文档会被误判成缺失。
 *
 * 索引比解析结果多需要一件事：候选链只有一条且它就是根外路径时，即使目标不存在也要报
 * `outside-workspace`（不把越界链接当成「缺失」），因此这里额外看一眼候选链。
 */
function resolveIndexTarget(
  documentPath: string,
  reference: MarkdownReference,
  workspaceRoot: string | null,
  isKnown: (path: string) => boolean,
): ResolvedIndexTarget | null {
  // 候选为空表示外部地址、纯锚点或空地址：它们不进入索引。
  const candidates = collectReferenceTargetCandidatesSync({
    rawTarget: reference.rawTarget,
    documentPath,
    workspaceRoot,
  });
  if (candidates.length === 0) return null;

  const resolution = resolveReferenceTargetSync({
    rawTarget: reference.rawTarget,
    documentPath,
    workspaceRoot,
    fileExists: isKnown,
  });
  if (!resolution.absolutePath) return null;

  const escaping = candidates.length === 1 && candidates[0]!.kind === "outside-workspace";
  // 未解析的绝对地址仍沿用一期语义：记录**首选**候选（工作区根优先），而不是 resolver 回退后的
  // 文件系统候选，否则 `/docs/missing.md` 会被记成 `/docs/missing.md` 的绝对路径。
  const path =
    resolution.resolution === "unresolved" ? candidates[0]!.absolutePath : resolution.absolutePath;
  return {
    path: normalizePath(path),
    outsideWorkspace:
      resolution.resolution === "outside-workspace" ||
      (resolution.resolution === "unresolved" && escaping),
  };
}

function createLocation(
  documentPath: string,
  reference: MarkdownReference,
  line: number | null,
  occurrence?: ReferenceOccurrence,
): ReferenceLocation {
  return {
    sourcePath: documentPath,
    kind: reference.kind,
    sourceRange: reference.sourceRange,
    targetRange: reference.targetRange,
    rawTarget: reference.rawTarget,
    line,
    occurrence,
  };
}

/**
 * 建立工作区引用索引。
 *
 * 只有「工作区内、且确实存在」的 Markdown 目标会连成边：目标存在但不在索引的文档集合里
 * （被忽略的目录、非工作区文档）不入图也不报错；目标不存在记为 `unresolved/missing`；
 * 落在工作区外的目标记为 `unresolved/outside-workspace`（工作区索引不越界）。
 */
export function buildReferenceIndex(
  documents: readonly ReferenceIndexDocument[],
  options: BuildReferenceIndexOptions = {},
): ReferenceIndex {
  const normalized = dedupeDocuments(documents);
  const documentPaths = new Set(normalized.map((document) => document.path));
  const workspaceRoot = options.workspaceRoot ?? null;
  const pathExists = options.pathExists ?? (() => false);

  const forwardEdges = new Map<string, Map<string, ReferenceLocation[]>>();
  const attachments: ReferenceAttachment[] = [];
  const unresolved: UnresolvedReference[] = [];

  for (const document of normalized) {
    for (const [referenceIndex, reference] of document.references.entries()) {
      const target = resolveIndexTarget(
        document.path,
        reference,
        workspaceRoot,
        (path) => pathExists(path) || documentPaths.has(normalizePath(path)),
      );
      if (!target) continue;

      if (target.outsideWorkspace) {
        unresolved.push({
          sourcePath: document.path,
          rawTarget: reference.rawTarget,
          path: target.path,
          sourceRange: reference.sourceRange,
          reason: "outside-workspace",
        });
        continue;
      }

      if (!isMarkdownTarget(target.path)) {
        attachments.push({
          sourcePath: document.path,
          path: target.path,
          kind: reference.kind,
          sourceRange: reference.sourceRange,
          targetRange: reference.targetRange,
          rawTarget: reference.rawTarget,
          exists: documentPaths.has(target.path) || pathExists(target.path),
        });
        continue;
      }

      if (!documentPaths.has(target.path)) {
        // 存在但不是索引内的文档（被忽略的目录等）：不做边，也不当作「缺失」。
        if (!pathExists(target.path)) {
          unresolved.push({
            sourcePath: document.path,
            rawTarget: reference.rawTarget,
            path: target.path,
            sourceRange: reference.sourceRange,
            reason: "missing",
          });
        }
        continue;
      }

      let byTarget = forwardEdges.get(document.path);
      if (!byTarget) {
        byTarget = new Map<string, ReferenceLocation[]>();
        forwardEdges.set(document.path, byTarget);
      }
      const locations = byTarget.get(target.path);
      const location = createLocation(
        document.path,
        reference,
        document.referenceLines?.[referenceIndex] ?? null,
        document.referenceOccurrences?.[referenceIndex],
      );
      if (locations) locations.push(location);
      else byTarget.set(target.path, [location]);
    }
  }

  const forward = new Map<string, readonly ReferenceEdge[]>();
  const reverseLists = new Map<string, ReferenceEdge[]>();
  for (const sourcePath of [...forwardEdges.keys()].toSorted(comparePaths)) {
    const byTarget = forwardEdges.get(sourcePath)!;
    const edges = [...byTarget.entries()]
      .map(([to, locations]) => ({
        from: sourcePath,
        to,
        count: locations.length,
        locations,
      }))
      .toSorted((left, right) => comparePaths(left.to, right.to));
    forward.set(sourcePath, edges);
    for (const edge of edges) {
      const incoming = reverseLists.get(edge.to);
      if (incoming) incoming.push(edge);
      else reverseLists.set(edge.to, [edge]);
    }
  }

  const reverse = new Map<string, readonly ReferenceEdge[]>();
  for (const targetPath of [...reverseLists.keys()].toSorted(comparePaths)) {
    const incoming = reverseLists
      .get(targetPath)!
      .toSorted((left, right) => comparePaths(left.from, right.from));
    reverse.set(targetPath, incoming);
  }

  attachments.sort(
    (left, right) =>
      comparePaths(left.sourcePath, right.sourcePath) ||
      left.sourceRange.from - right.sourceRange.from,
  );
  unresolved.sort(
    (left, right) =>
      comparePaths(left.sourcePath, right.sourcePath) ||
      left.sourceRange.from - right.sourceRange.from,
  );

  return { documents: normalized, forward, reverse, attachments, unresolved };
}

/**
 * 列出需要宿主查存在性的目标绝对路径。
 *
 * 只包含「工作区内、但不在文档集合里」的目标：文档之间的边无需 I/O；工作区外的目标不会成为
 * 图上节点，也不去访问（避免越界读取）。结果去重并按路径排序，便于宿主批量查询并保证确定性。
 */
export function collectReferenceTargets(
  documents: readonly ReferenceIndexDocument[],
  options: BuildReferenceIndexOptions = {},
): readonly string[] {
  const normalized = dedupeDocuments(documents);
  const documentPaths = new Set(normalized.map((document) => document.path));
  const workspaceRoot = options.workspaceRoot ?? null;
  const targets = new Set<string>();

  for (const document of normalized) {
    for (const reference of document.references) {
      const parts = parseReferenceTarget(reference.rawTarget);
      if (parts.isExternal || parts.isSelfAnchor || parts.pathText.trim().length === 0) continue;
      // 绝对地址可能同时存在两个候选（工作区根 / 文件系统），两条都要探测，
      // 否则索引会判定「不存在」而校验与打开却成功。
      for (const candidate of referenceCandidatePaths({
        pathText: parts.pathText,
        documentPath: document.path,
        workspaceRoot,
      })) {
        if (candidate.kind === "outside-workspace") continue;
        const path = normalizePath(candidate.absolutePath);
        // 只探测工作区内的候选：根外的备用路径不该因为一句链接就被访问。
        if (workspaceRoot && !isSameOrChildPath(path, workspaceRoot)) continue;
        if (documentPaths.has(path)) continue;
        targets.add(path);
      }
    }
  }

  return [...targets].toSorted(comparePaths);
}
