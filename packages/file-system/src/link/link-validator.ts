/**
 * @fileoverview 本地相对链接与图片可达性探针 (LinkValidator)
 *
 * 遵循原则（吸收 VMark 实践）：
 * 1. 只查本地相对路径（外部 URL、mailto、纯锚点 # 跳过）；
 * 2. 相对源文件目录基于标准 URL 解码后再查；
 * 3. 异步并行 + 按解析后路径去重探针；
 * 4. 容错降级（Fail-open）：I/O 权限异常判 access-error 而非 missing。
 */

import { isSameOrChildPath } from "../path.ts";
import { parseReferenceTarget, referenceCandidatePaths } from "./target.ts";

export interface LinkDiagnostic {
  readonly from: number;
  readonly to: number;
  readonly rawTarget: string;
  readonly resolvedPath: string;
  readonly anchor?: string;
  readonly kind: "missing" | "anchor-missing" | "access-error";
  readonly message: string;
}

/**
 * 宿主可注入的引用记录（结构对齐 `@md-editor/editor` 的 `MarkdownReference`）。
 *
 * 这里只声明用得到的字段，避免文件系统包反向依赖编辑器包。
 */
export interface InjectedReferenceLink {
  readonly targetRange: { readonly from: number; readonly to: number };
  readonly rawTarget: string;
}

interface LinkValidationBaseOptions {
  /** 当前正在编辑的文档的绝对路径 */
  readonly documentPath: string;
  /** 打开中的工作区根目录；提供后 `/...` 形式的地址按工作区根解析 */
  readonly workspaceRoot?: string | null;
  /**
   * 宿主已抽取好的引用记录。
   *
   * 传入时按记录校验（语法与渲染一致）；不传则退回内联扫描。两条路径共用同一套目标解析。
   */
  readonly references?: readonly InjectedReferenceLink[];
  /** 可选：用于比对跨文档标题锚点的文件内容读取器 */
  readonly readFile?: (absolutePath: string) => Promise<string | null>;
}

export type LinkValidationOptions = LinkValidationBaseOptions &
  (
    | {
        readonly probeTargets: (
          targets: readonly { readonly path: string; readonly includeHeadings: boolean }[],
        ) => Promise<
          Readonly<
            Record<
              string,
              {
                readonly exists: boolean;
                readonly headingLines: string | null;
                readonly accessError?: boolean;
              }
            >
          >
        >;
        readonly fileExists?: never;
      }
    | {
        /** 磁盘或存储层的文件存在性探针 */
        readonly fileExists: (absolutePath: string) => Promise<boolean>;
        readonly probeTargets?: never;
      }
  );

interface ExtractedLink {
  readonly from: number;
  readonly to: number;
  readonly rawUrl: string;
}

/**
 * 从 Markdown 文本中正则扫描所有标准内联链接与图片 `[...](...)` 和 `![...](...)`
 */
function extractMarkdownLinks(markdown: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  // 匹配形如 `[text](url)` 或 `![alt](url)`
  const linkRegex = /!?\[(?:[^\]\\]|\\.)*\]\((<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\)/gu;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(markdown)) !== null) {
    let url = match[1].trim();
    // 剥离尖括号包围 `<path>`
    if (url.startsWith("<") && url.endsWith(">")) {
      url = url.slice(1, -1).trim();
    }
    // match.index 是整个匹配的起始，寻找括号内 url 的偏移
    const parenIndex = match[0].indexOf("(");
    const urlOffsetInMatch = match[0].indexOf(match[1], parenIndex);
    const from = match.index + urlOffsetInMatch;
    const to = from + match[1].length;

    links.push({ from, to, rawUrl: url });
  }

  return links;
}

/**
 * 校验 Markdown 文本中的本地相对链接
 */
export async function validateMarkdownRelativeLinks(
  markdown: string,
  options: LinkValidationOptions,
): Promise<readonly LinkDiagnostic[]> {
  const { documentPath, readFile, workspaceRoot } = options;
  // 宿主注入了引用记录就按它校验（语法与渲染一致）；否则退回内联扫描。
  // 两条路径共用下方的 parseReferenceTarget / resolveReferencePath。
  const extracted: ExtractedLink[] = options.references
    ? options.references.map((reference) => ({
        from: reference.targetRange.from,
        to: reference.targetRange.to,
        rawUrl: reference.rawTarget,
      }))
    : extractMarkdownLinks(markdown);

  if (extracted.length === 0) {
    return [];
  }

  // 1. 过滤：只保留本地相对路径（跳过外部 URL、跳过同文件纯锚点 `#...`）
  interface Candidate {
    readonly link: ExtractedLink;
    readonly cleanPath: string;
    readonly anchor?: string;
    /** 候选绝对路径（按优先级，至少一条）。 */
    readonly paths: readonly string[];
  }

  const candidates: Candidate[] = [];
  const pathsToProbe = new Map<string, boolean>();

  for (const item of extracted) {
    const parts = parseReferenceTarget(item.rawUrl);
    if (parts.isExternal || parts.isSelfAnchor) {
      continue;
    }

    // 与索引、点击共用同一条候选链：绝对地址先工作区根、再文件系统路径。
    const allPaths = referenceCandidatePaths({
      pathText: parts.pathText,
      documentPath,
      workspaceRoot,
    }).map((candidate) => candidate.absolutePath);
    // 有工作区时只探测根内候选：根外备用路径不该被一句链接触发读取（含标题提取）。
    const paths = workspaceRoot
      ? allPaths.filter((path) => isSameOrChildPath(path, workspaceRoot))
      : allPaths;

    candidates.push({
      link: item,
      cleanPath: parts.pathText,
      anchor: parts.fragment ?? undefined,
      paths,
    });
    for (const path of paths) {
      pathsToProbe.set(
        path,
        pathsToProbe.get(path) === true || (Boolean(parts.fragment) && path.endsWith(".md")),
      );
    }
  }

  // 2. 异步并行探针存在性（按解析后路径去重）
  const existenceMap = new Map<
    string,
    { exists: boolean; accessError?: boolean; headingLines?: string | null }
  >();
  if (options.probeTargets) {
    try {
      const result = await options.probeTargets(
        [...pathsToProbe].map(([path, includeHeadings]) => ({ path, includeHeadings })),
      );
      for (const [path] of pathsToProbe) {
        const probe = result[path];
        existenceMap.set(path, probe ?? { exists: false });
      }
    } catch {
      for (const [path] of pathsToProbe)
        existenceMap.set(path, { exists: false, accessError: true });
    }
  } else {
    const pending = [...pathsToProbe.keys()];
    const workerCount = Math.min(8, pending.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (pending.length > 0) {
          const absPath = pending.pop();
          if (!absPath) break;
          try {
            const exists = await options.fileExists(absPath);
            existenceMap.set(absPath, { exists });
          } catch {
            // Fail-open: 权限/沙箱异常标记 accessError
            existenceMap.set(absPath, { exists: false, accessError: true });
          }
        }
      }),
    );
  }

  // 3. 构建诊断列表
  const diagnostics: LinkDiagnostic[] = [];

  for (const candidate of candidates) {
    // 候选链上任何一条存在就算命中；只有全都不存在才报缺失。
    const probed = candidate.paths.map((path) => ({
      path,
      probe: existenceMap.get(path),
    }));
    // 目标选择只看「是否存在」，与点击打开一致：首选存在但读不了时，报告**这个目标**的读取错误，
    // 而不是悄悄换成备用文件再按它的标题通过。
    const hit = probed.find((entry) => entry.probe?.exists);
    const readableHit = hit && !hit.probe?.accessError ? hit : null;
    const chosen = hit ?? probed.find((entry) => entry.probe) ?? null;
    const resolvedPath = (readableHit ?? chosen)?.path ?? candidate.paths[0]!;
    const probe = (readableHit ?? chosen)?.probe;

    const accessError = Boolean(chosen?.probe?.accessError);
    if (accessError) {
      diagnostics.push({
        from: candidate.link.from,
        to: candidate.link.to,
        rawTarget: candidate.link.rawUrl,
        resolvedPath,
        anchor: candidate.anchor,
        kind: "access-error",
        message: `无法访问目标文件（权限受限或路径不可读）：${candidate.cleanPath}`,
      });
      continue;
    }

    if (!probe?.exists) {
      diagnostics.push({
        from: candidate.link.from,
        to: candidate.link.to,
        rawTarget: candidate.link.rawUrl,
        resolvedPath,
        anchor: candidate.anchor,
        kind: "missing",
        message: `目标文件不存在：${candidate.cleanPath}`,
      });
      continue;
    }

    // 4. 若目标存在且带有锚点，且提供了 readFile，比对锚点有效性
    if (
      candidate.anchor &&
      (readFile || probe?.headingLines !== undefined) &&
      resolvedPath.endsWith(".md")
    ) {
      try {
        const targetContent = probe?.headingLines ?? (await readFile?.(resolvedPath));
        if (targetContent !== null && targetContent !== undefined) {
          const headingSlugFound = checkHeadingSlugExists(targetContent, candidate.anchor);
          if (!headingSlugFound) {
            diagnostics.push({
              from: candidate.link.from,
              to: candidate.link.to,
              rawTarget: candidate.link.rawUrl,
              resolvedPath,
              anchor: candidate.anchor,
              kind: "anchor-missing",
              message: `目标文件内未找到锚点标题 #${candidate.anchor}`,
            });
          }
        }
      } catch {
        // readFile 失败不打断主链
      }
    }
  }

  return diagnostics;
}

/**
 * 校验 Markdown 文本中是否存在对应 slug 的标题
 */
function checkHeadingSlugExists(markdown: string, anchor: string): boolean {
  const headingRegex = /^#{1,6}\s+(.+)$/gmu;
  let match: RegExpExecArray | null;
  const targetAnchor = anchor.trim().toLowerCase();

  while ((match = headingRegex.exec(markdown)) !== null) {
    const title = match[1].trim();
    // 简易 slug 规则：去标点、空格转中划线
    const slug = title
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fa5\s-]/gu, "")
      .replace(/\s+/gu, "-");
    if (slug === targetAnchor || title.toLowerCase() === targetAnchor) {
      return true;
    }
  }

  return false;
}
