/**
 * @file target.ts
 * @description 本地引用目标的唯一解析实现（纯逻辑，无 I/O）。
 *
 * 文档引用索引、点击打开与链接校验都必须经过这里，避免三处各自一套解码规则：
 * - 百分号解码：逐段解码所有 `%XX`，但 `%2F` 保持编码（否则会把编码的斜杠变成路径分隔符）；
 * - query 一律剥离，fragment 单独返回；
 * - 尖括号包裹的地址去掉尖括号；
 * - 绝对路径只有在打开工作区时才按工作区根解析，否则按文件系统绝对路径。
 */

import { dirname, isSameOrChildPath, joinPath, normalizePath } from "../path.ts";

/** 解析后的目标构成。 */
export interface ReferenceTargetParts {
  /** 去掉尖括号与 query、完成百分号解码后的路径文本。 */
  readonly pathText: string;
  /** 锚点（解码后）；没有则为 null。 */
  readonly fragment: string | null;
  /** 是否是外部协议或 `//` 开头的协议相对地址。 */
  readonly isExternal: boolean;
  /** 是否只指向当前文档内的锚点（`#section`）。 */
  readonly isSelfAnchor: boolean;
}

/** 绝对路径的归属。 */
export type ReferencePathKind = "workspace-relative" | "filesystem-absolute" | "outside-workspace";

/** 路径解析结果。 */
export interface ResolvedReferencePath {
  /** 规范化后的绝对路径（已按 `normalizePath` 规整 `.`/`..`）。 */
  readonly absolutePath: string;
  readonly kind: ReferencePathKind;
}

const HTTP_URL_PATTERN = /^https?:\/\//iu;
const EXTERNAL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z\d+.-]*:/u;
const WINDOWS_ABSOLUTE_PATTERN = /^[a-zA-Z]:[\\/]/u;

/** 判断是否是标准 HTTP/HTTPS 链接。 */
export function isHttpLink(href: string): boolean {
  return HTTP_URL_PATTERN.test(href.trim());
}

/**
 * 判断是否是外部自定义协议（`mailto:`、`vscode:`、`file:` 等）。
 *
 * Windows 盘符绝对路径（`C:/notes/a.md`）不算外部协议。
 */
export function isExternalSchemeLink(href: string): boolean {
  const value = href.trim();
  return EXTERNAL_SCHEME_PATTERN.test(value) && !WINDOWS_ABSOLUTE_PATTERN.test(value);
}

/** 解码一个路径段：所有 `%XX` 都解码，只有 `%2F` 保留原样。 */
function decodeSegment(segment: string): string {
  if (!segment.includes("%")) return segment;
  const bytes: number[] = [];
  let hasEscape = false;
  // 按**码点**遍历：文件名里的 emoji 是代理对，按 UTF-16 码元切分会把它劈成两个孤立半区。
  const points = Array.from(segment);
  for (let index = 0; index < points.length; index += 1) {
    const char = points[index]!;
    if (char === "%" && index + 2 < points.length) {
      const hex = `${points[index + 1] ?? ""}${points[index + 2] ?? ""}`;
      if (/^[0-9a-fA-F]{2}$/u.test(hex)) {
        const code = Number.parseInt(hex, 16);
        if (code !== 0x2f) {
          bytes.push(code);
          index += 2;
          hasEscape = true;
          continue;
        }
      }
    }
    for (const byte of new TextEncoder().encode(char)) bytes.push(byte);
  }
  if (!hasEscape) return segment;
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * 解码引用路径文本。
 *
 * 逐段解码，所以 `%2F` 不会跨段生效；`%23` → `#`、`%20` → 空格。
 */
export function decodeReferencePath(pathText: string): string {
  return pathText
    .split("/")
    .map((segment) => decodeSegment(segment))
    .join("/");
}

/** 解码锚点片段。 */
function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/**
 * 解析引用目标为「路径文本 + 锚点 + 归属」。
 *
 * 不做存在性判断，也不依赖当前文档位置。
 */
export function parseReferenceTarget(raw: string): ReferenceTargetParts {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { pathText: "", fragment: null, isExternal: false, isSelfAnchor: false };
  }
  if (isHttpLink(trimmed) || isExternalSchemeLink(trimmed) || trimmed.startsWith("//")) {
    return { pathText: "", fragment: null, isExternal: true, isSelfAnchor: false };
  }

  // 尖括号包裹：内部整段都是路径，`#`/`?` 是文件名的一部分，不拆 query 与 fragment。
  if (trimmed.startsWith("<")) {
    const closeIndex = trimmed.indexOf(">");
    if (closeIndex > 0) {
      const inner = trimmed.slice(1, closeIndex);
      const pathText = decodeReferencePath(inner);
      return {
        pathText,
        fragment: null,
        isExternal: false,
        isSelfAnchor: pathText.trim().length === 0,
      };
    }
  }

  const hashIndex = trimmed.indexOf("#");
  const beforeFragment = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const fragment = hashIndex >= 0 ? decodeFragment(trimmed.slice(hashIndex + 1)) : null;
  const queryIndex = beforeFragment.indexOf("?");
  const encodedPath = queryIndex >= 0 ? beforeFragment.slice(0, queryIndex) : beforeFragment;
  const pathText = decodeReferencePath(encodedPath);

  return {
    pathText,
    fragment,
    isExternal: false,
    isSelfAnchor: pathText.trim().length === 0,
  };
}

/** 兼容旧调用点的拆分形式（不含 query，fragment 已解码）。 */
export function splitLinkHref(href: string): { path: string; fragment: string | null } {
  const parts = parseReferenceTarget(href);
  return { path: parts.pathText, fragment: parts.fragment };
}

/** 规范化本地地址为相对路径文本（去尖括号、去 query、解码）。 */
export function normalizeLocalHrefPath(path: string): string {
  return parseReferenceTarget(path).pathText;
}

function isAbsolutePathText(pathText: string): boolean {
  return pathText.startsWith("/") || WINDOWS_ABSOLUTE_PATTERN.test(pathText);
}

/**
 * 把路径文本解析为绝对路径。
 *
 * - 相对路径相对 `documentPath` 所在目录；
 * - `/...` 在提供 `workspaceRoot` 时按工作区根解析，否则按文件系统绝对路径；
 * - 结果落在工作区外时标记 `outside-workspace`。
 */
export function resolveReferencePath(input: {
  readonly pathText: string;
  readonly documentPath: string;
  readonly workspaceRoot?: string | null;
}): ResolvedReferencePath {
  const { pathText, documentPath, workspaceRoot } = input;
  const root = workspaceRoot ? normalizePath(workspaceRoot) : null;

  if (isAbsolutePathText(pathText)) {
    const absolutePath = root ? normalizePath(joinPath(root, pathText)) : normalizePath(pathText);
    if (!root) return { absolutePath, kind: "filesystem-absolute" };
    return {
      absolutePath,
      kind: isSameOrChildPath(absolutePath, root) ? "workspace-relative" : "outside-workspace",
    };
  }

  const documentDirectory = dirname(documentPath);
  const absolutePath = normalizePath(joinPath(documentDirectory, pathText));
  if (!root) return { absolutePath, kind: "filesystem-absolute" };
  return {
    absolutePath,
    kind: isSameOrChildPath(absolutePath, root) ? "workspace-relative" : "outside-workspace",
  };
}

/** 一个候选绝对路径及其归属。 */
export interface ReferencePathCandidate {
  readonly absolutePath: string;
  readonly kind: ReferencePathKind;
}

/**
 * 引用目标的**候选路径链**（按优先级）。
 *
 * 索引、链接校验与点击打开必须共用这条链，否则会出现「点得开、图上没有、lint 报缺失」。
 * 绝对地址先按工作区根解析，再回退文件系统绝对路径；相对地址只解析一次。
 */
export function referenceCandidatePaths(input: {
  readonly pathText: string;
  readonly documentPath: string;
  readonly workspaceRoot?: string | null;
}): readonly ReferencePathCandidate[] {
  const { pathText, documentPath, workspaceRoot } = input;
  if (!isAbsolutePathText(pathText) || !workspaceRoot) {
    return [resolveReferencePath({ pathText, documentPath, workspaceRoot })];
  }

  const root = normalizePath(workspaceRoot);
  const inWorkspace = normalizePath(joinPath(root, pathText));
  const filesystem = normalizePath(pathText);
  if (inWorkspace === filesystem) {
    return [{ absolutePath: inWorkspace, kind: "workspace-relative" }];
  }
  return [
    {
      absolutePath: inWorkspace,
      kind: isSameOrChildPath(inWorkspace, root) ? "workspace-relative" : "outside-workspace",
    },
    {
      absolutePath: filesystem,
      kind: isSameOrChildPath(filesystem, root) ? "workspace-relative" : "filesystem-absolute",
    },
  ];
}

/** 目标解析结果（含存在性判断）。 */
export interface ResolvedReferenceTarget {
  readonly rawTarget: string;
  readonly pathText: string;
  readonly fragment: string | null;
  readonly absolutePath: string | null;
  readonly resolution: "resolved" | "unresolved" | "outside-workspace" | "external" | "self-anchor";
}

/**
 * 解析引用目标并判断它是否存在。
 *
 * `/docs/a.md` 这类绝对地址优先按工作区根解析；工作区内不存在时回退文件系统绝对路径，
 * 与点击打开的语义保持一致。
 */
export async function resolveReferenceTarget(input: {
  readonly rawTarget: string;
  readonly documentPath: string;
  readonly workspaceRoot?: string | null;
  readonly fileExists: (absolutePath: string) => Promise<boolean>;
}): Promise<ResolvedReferenceTarget> {
  const parts = parseReferenceTarget(input.rawTarget);
  if (parts.isExternal) {
    return {
      rawTarget: input.rawTarget,
      pathText: parts.pathText,
      fragment: parts.fragment,
      absolutePath: null,
      resolution: "external",
    };
  }
  if (parts.isSelfAnchor) {
    return {
      rawTarget: input.rawTarget,
      pathText: parts.pathText,
      fragment: parts.fragment,
      absolutePath: null,
      resolution: "self-anchor",
    };
  }

  const root = input.workspaceRoot ?? null;
  const base = {
    rawTarget: input.rawTarget,
    pathText: parts.pathText,
    fragment: parts.fragment,
  };

  // 绝对路径：优先按工作区根解析，工作区内不存在时回退文件系统绝对路径。
  if (isAbsolutePathText(parts.pathText)) {
    if (root) {
      const inWorkspace = normalizePath(joinPath(root, parts.pathText));
      if (await input.fileExists(inWorkspace)) {
        return { ...base, absolutePath: inWorkspace, resolution: "resolved" };
      }
    }
    const filesystem = normalizePath(parts.pathText);
    return {
      ...base,
      absolutePath: filesystem,
      resolution: (await input.fileExists(filesystem)) ? "resolved" : "unresolved",
    };
  }

  const resolvedPath = resolveReferencePath({
    pathText: parts.pathText,
    documentPath: input.documentPath,
    workspaceRoot: root,
  });
  const exists = await input.fileExists(resolvedPath.absolutePath);
  return {
    ...base,
    absolutePath: resolvedPath.absolutePath,
    resolution: !exists
      ? "unresolved"
      : resolvedPath.kind === "outside-workspace"
        ? "outside-workspace"
        : "resolved",
  };
}
