/**
 * @file format.ts
 * @description 引用地址的格式化实现（纯逻辑，不做任何 I/O）。
 *
 * 与 `target.ts` 的解析链路严格对称：解析侧把一条地址拆成「路径文本 + query/fragment」并逐段解码，
 * 格式化侧只产出**路径部分**，`?query`/`#fragment` 由调用方（计划层）从原地址原样拼回，
 * 因此这里永远不会重新编码 fragment。
 *
 * 地址风格是**原地址的风格提示**，不是自由选择：改写链接时只在目标与源的新相对关系下
 * 尽量保持原风格，保不住时静默降级为普通相对地址（相对地址在任何基准下都能表达）。
 * 唯一的例外是工作区根绝对地址：它靠工作区根定位，工作区根不可得就只能降级。
 */

import {
  basename,
  dirname,
  isSameOrChildPath,
  isSamePath,
  normalizePath,
  relativePathFromRoot,
} from "../path.ts";
import { decodeReferencePath, parseReferenceTarget } from "./target.ts";

/**
 * 引用地址的风格。
 *
 * - `workspace-absolute`：`/` 开头，按工作区根解析（`/docs/a.md`）；
 * - `dot-relative`：`./` 开头（`./a.md`、`./sub/a.md`）；
 * - `bare`：裸文件名（`a.md`），只在同目录成立；
 * - `relative`：普通相对地址，必要时带 `../`。
 */
export type ReferenceTargetStyle = "workspace-absolute" | "dot-relative" | "bare" | "relative";

/** 由原地址推断出的风格提示。 */
export interface ReferenceTargetStyleHint {
  readonly style: ReferenceTargetStyle;
  /** 原地址是否被尖括号包裹（`<a b.md>`）。 */
  readonly angleBrackets: boolean;
  /**
   * 是否按段做百分号编码。
   *
   * 原地址里出现 `%` 说明作者已经在用编码写法，改写后继续按段编码才不会把编码风格弄丢；
   * 否则保持字面字符（与仓库既有的「解码后按字面比较」行为一致）。
   *
   * 这是**原地址的风格提示**，不是最终决定：新名字可能引入空格、`#`、`?` 等必须转义的字符，
   * 那类情况下 {@link formatReferenceTarget} 会在输出上再自检一次并强制按段编码。
   */
  readonly encodeSegments: boolean;
}

/** 一条地址拆成「路径前缀 + 原样保留的后缀」。 */
export interface ReferenceTargetSuffixSplit {
  /** 路径前缀（尖括号包裹时含尖括号）；query/fragment 不在这里。 */
  readonly pathPrefix: string;
  /** `?query` / `#fragment` 原文，未解码、未重新编码。 */
  readonly suffix: string;
}

/** 格式化输入。 */
export interface FormatReferenceTargetInput {
  /** 目标的规范化绝对路径（移动/改名之后）。 */
  readonly absolutePath: string;
  /** 源文档的规范化绝对路径（移动/改名之后）。 */
  readonly documentPath: string;
  /** 工作区根；为空表示没有工作区语义，根绝对地址会降级。 */
  readonly workspaceRoot: string | null;
  readonly style: ReferenceTargetStyle;
  readonly angleBrackets: boolean;
  readonly encodeSegments: boolean;
}

/** 能安全表示「当前目录」的相对段。 */
const CURRENT_DIRECTORY_SEGMENT = ".";
/** 指向父目录的相对段。 */
const PARENT_DIRECTORY_SEGMENT = "..";
const WINDOWS_DRIVE_SEGMENT_PATTERN = /^[A-Za-z]:$/u;
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/u;
const UNC_ROOT_PATTERN = /^\/\/[^/]+\/[^/]+/u;
const WINDOWS_ROOT_PATTERN = /^[A-Za-z]:\//u;
const HEX_ESCAPE_PATTERN = /^[\dA-Fa-f]{2}$/u;

/**
 * 把一条地址拆成路径前缀与后缀。
 *
 * - 尖括号地址：内部的 `#`/`?` 属于文件名，整段（含尖括号）都是路径前缀；
 * - 普通地址：在首个 `?` 或 `#` 处切分，后缀原样保留（不重新编码 fragment）。
 */
export function splitReferenceTargetSuffix(rawTarget: string): ReferenceTargetSuffixSplit {
  if (rawTarget.startsWith("<")) {
    const closeIndex = rawTarget.indexOf(">");
    if (closeIndex > 0) {
      return {
        pathPrefix: rawTarget.slice(0, closeIndex + 1),
        suffix: rawTarget.slice(closeIndex + 1),
      };
    }
  }

  const queryIndex = rawTarget.indexOf("?");
  const hashIndex = rawTarget.indexOf("#");
  const cutIndex =
    queryIndex < 0 ? hashIndex : hashIndex < 0 ? queryIndex : Math.min(queryIndex, hashIndex);
  if (cutIndex < 0) return { pathPrefix: rawTarget, suffix: "" };
  return { pathPrefix: rawTarget.slice(0, cutIndex), suffix: rawTarget.slice(cutIndex) };
}

/** 由原地址推断风格、尖括号与编码习惯。 */
export function inferReferenceTargetStyle(rawTarget: string): ReferenceTargetStyleHint {
  const { pathPrefix } = splitReferenceTargetSuffix(rawTarget);
  const angleBrackets =
    pathPrefix.length >= 2 && pathPrefix.startsWith("<") && pathPrefix.endsWith(">");
  const pathText = angleBrackets ? pathPrefix.slice(1, -1) : pathPrefix;
  return {
    style: classifyPathText(pathText),
    angleBrackets,
    encodeSegments: pathText.includes("%"),
  };
}

/**
 * 格式化引用地址的**路径部分**。
 *
 * 规则（与 PRD §4.1 一致）：
 * - `workspace-absolute`：`/` + 相对工作区根路径；工作区根不可得或目标在根外时降级 `relative`；
 * - `relative`：相对 `dirname(documentPath)` 计算，必要时 `../`；
 * - `dot-relative`：同目录 → `./name`，目标在源目录下 → `./sub/name`，其余降级 `relative`；
 * - `bare`：同目录 → `name`，其余静默降级 `relative`；
 * - 输出一律 `/` 分隔；`encodeSegments` 为真时按段编码（保留 `%2F` 语义），否则保留字面字符；
 * - **输出自检**：新地址里出现空格、`#`、`?`、`<`、`>` 或裸 `%` 时强制按段编码——
 *   改名/移动到这类名字后，原地址的编码习惯不能决定新地址是否安全；
 * - **解析链路自检**：结果必须能被 `parseReferenceTarget` 还原成原路径文本，且不能被判成
 *   外部协议（POSIX 下含冒号的文件名 `foo:bar.md` 会被当成 `foo:` 协议，整条地址作废）；
 * - 尖括号按输入保持。
 */
export function formatReferenceTarget(input: FormatReferenceTargetInput): string {
  const absolutePath = normalizePath(input.absolutePath);
  const documentDirectory = dirname(normalizePath(input.documentPath));
  const root = input.workspaceRoot ? normalizePath(input.workspaceRoot) : null;
  const pathText = buildPathText({
    absolutePath,
    documentDirectory,
    root,
    style: input.style,
  });
  // 风格提示只说明原作者的书写习惯；新名字可能把它变成坏地址，所以这里必须对**结果**再判一次。
  const encode = input.encodeSegments || pathTextNeedsEscaping(pathText, input.angleBrackets);
  let output = encode ? encodePathText(pathText, true) : pathText;
  // 输出自检：结果解码后必须还原成原路径文本。文件名里**字面**含 `%XX`（如 `a%41b.md`）时，
  // 照搬合法转义会被解析端解成另一个文件（`aAb.md`）；此时改用「`%` 一律写 `%25`」重编一次。
  // 尖括号地址同样走这条自检（包裹内的 `%XX` 一样会被解码）。
  if (decodeReferencePath(output) !== pathText) {
    output = encodePathText(pathText, false);
  }
  // 解析链路自检：上面的自检只看「解码后是否还原」，看不见**解析链路**本身的判定。
  // POSIX 下改名为含冒号的名字（`docs/foo:bar.md`、`docs/foo:bar/b.md`）时，字面输出会被
  // `parseReferenceTarget` 按 `isExternalSchemeLink` 判成外部协议，整条地址作废；
  // 按段编码把冒号写成 `%3A` 才能还原字面量，且不引入尖括号（尖括号会让计划层拼回的
  // query/fragment 失去解析语义）。重编也救不回来时保留原输出，交给计划层的往返守卫兜底。
  const wrap = (text: string): string => (input.angleBrackets ? `<${text}>` : text);
  if (!parsesBackToPathText(wrap(output), pathText)) {
    const encoded = encodePathText(pathText, false);
    if (parsesBackToPathText(wrap(encoded), pathText)) output = encoded;
  }
  return input.angleBrackets ? `<${output}>` : output;
}

/**
 * 输出经**解析链路**能还原成原路径文本吗。
 *
 * 与 `decodeReferencePath` 的差别正是这次自检要补的洞：解析链路会先把整条地址判成
 * 外部协议 / 纯锚点（`foo:bar.md` → `external`），那类地址根本不会进入解码步骤。
 */
function parsesBackToPathText(output: string, pathText: string): boolean {
  const parsed = parseReferenceTarget(output);
  if (parsed.isExternal || parsed.isSelfAnchor) return false;
  return parsed.pathText === pathText;
}

/**
 * 这段路径文本按字面输出会不会写坏地址（需要按段编码）。
 *
 * - 普通地址：空格（含制表/换行）、`#`、`?`、`<`、`>` 都有语法含义——`#`/`?` 会被
 *   {@link splitReferenceTargetSuffix} 与 `parseReferenceTarget` 切成 fragment/query，
 *   空格与尖括号会让 Markdown 渲染端不再把它当链接；裸 `%` 则是一个坏掉的转义序列；
 * - 尖括号地址：内部只有 `<`、`>` 与换行会破坏包裹，空格与 `#` 都是合法文件名字符，保持字面更可读。
 */
function pathTextNeedsEscaping(pathText: string, angleBrackets: boolean): boolean {
  return pathText.split("/").some((segment) => {
    // `.`/`..`/盘符段是结构而不是文件名，编码它们只会把地址写坏。
    if (isStructuralSegment(segment)) return false;
    if (angleBrackets) return /[<>\r\n]/u.test(segment);
    return /[\s<>#?]/u.test(segment) || hasBarePercentEscape(segment);
  });
}

/** 结构性段（空段、`.`、`..`、盘符）：编码它们会把地址写坏，一律保持字面。 */
function isStructuralSegment(segment: string): boolean {
  return (
    segment.length === 0 ||
    segment === CURRENT_DIRECTORY_SEGMENT ||
    segment === PARENT_DIRECTORY_SEGMENT ||
    WINDOWS_DRIVE_SEGMENT_PATTERN.test(segment)
  );
}

/** 段里是否存在不构成合法转义的裸 `%`（`100%.md`），这种段必须重新编码才能还原文件名字面量。 */
function hasBarePercentEscape(segment: string): boolean {
  let index = segment.indexOf("%");
  while (index >= 0) {
    if (!HEX_ESCAPE_PATTERN.test(segment.slice(index + 1, index + 3))) return true;
    index = segment.indexOf("%", index + 3);
  }
  return false;
}

function classifyPathText(pathText: string): ReferenceTargetStyle {
  if (pathText.startsWith("/") || WINDOWS_ABSOLUTE_PATTERN.test(pathText)) {
    // 盘符绝对路径也归入「绝对」一类：改写时优先尝试工作区根写法，
    // 保不住（工作区根不可得/目标在根外）再降级成相对地址。
    return "workspace-absolute";
  }
  if (pathText.startsWith("./")) return "dot-relative";
  if (pathText.includes("/")) return "relative";
  if (pathText === CURRENT_DIRECTORY_SEGMENT || pathText === PARENT_DIRECTORY_SEGMENT) {
    return "relative";
  }
  return "bare";
}

function buildPathText(input: {
  readonly absolutePath: string;
  readonly documentDirectory: string;
  readonly root: string | null;
  readonly style: ReferenceTargetStyle;
}): string {
  const { absolutePath, documentDirectory, root, style } = input;

  if (style === "workspace-absolute") {
    if (root && isSameOrChildPath(absolutePath, root)) {
      const relative = relativePathFromRoot(root, absolutePath);
      return relative.length === 0 ? "/" : `/${relative}`;
    }
    return relativePathText(absolutePath, documentDirectory);
  }

  const segments = relativeSegments(documentDirectory, absolutePath);
  if (style === "dot-relative" && segments && !segments.includes(PARENT_DIRECTORY_SEGMENT)) {
    // 目标目录等于源目录时段列表只剩文件名，直接用 `./name`；段为空说明目标就是源文档本身。
    return segments.length === 0 ? `./${basename(absolutePath)}` : `./${segments.join("/")}`;
  }
  if (style === "bare" && segments && segments.length === 1) {
    return segments[0]!;
  }
  return relativePathText(absolutePath, documentDirectory);
}

/** 相对地址文本；跨根（不同盘/不同共享）时只能退化为绝对地址文本。 */
function relativePathText(absolutePath: string, documentDirectory: string): string {
  const segments = relativeSegments(documentDirectory, absolutePath);
  // 跨根时无法用 `../` 表达，只能保留绝对地址；这比编造一个错误相对地址安全。
  if (!segments) return absolutePath;
  // 段列表为空说明目标就是源文档本身，用文件名指回自己而不是输出空地址。
  if (segments.length === 0) return basename(absolutePath);
  return segments.join("/");
}

/** 从 `fromDirectory` 走到 `toPath` 的相对段；根不同时返回 null。 */
function relativeSegments(fromDirectory: string, toPath: string): readonly string[] | null {
  const from = splitRootedPath(fromDirectory);
  const to = splitRootedPath(toPath);
  if (!isSamePath(from.root, to.root)) return null;

  let common = 0;
  while (
    common < from.segments.length &&
    common < to.segments.length &&
    from.segments[common] === to.segments[common]
  ) {
    common += 1;
  }
  return [
    ...from.segments.slice(common).map(() => PARENT_DIRECTORY_SEGMENT),
    ...to.segments.slice(common),
  ];
}

interface RootedPath {
  readonly root: string;
  readonly segments: readonly string[];
}

/** 拆出根前缀与段列表，供相对路径计算使用（与 `path.ts` 的 `normalizePath` 保持同一套根语义）。 */
function splitRootedPath(path: string): RootedPath {
  const normalized = normalizePath(path);
  const root =
    UNC_ROOT_PATTERN.exec(normalized)?.[0] ??
    WINDOWS_ROOT_PATTERN.exec(normalized)?.[0] ??
    (normalized.startsWith("/") ? "/" : "");
  return {
    root,
    segments: normalized
      .slice(root.length)
      .split("/")
      .filter((segment) => segment.length > 0),
  };
}

/** 按段编码；`.`、`..`、盘符段保持字面，避免把结构写成 `%2E`/`C%3A`。 */
function encodePathText(pathText: string, preserveEscapes: boolean): string {
  return pathText
    .split("/")
    .map((segment) =>
      isStructuralSegment(segment) ? segment : encodePathSegment(segment, preserveEscapes),
    )
    .join("/");
}

/**
 * 编码单个路径段。
 *
 * `preserveEscapes` 为真时，已经写好的合法 `%XX` 转义原样保留（`a%2Fb.md` 的 `%2F` 不能被解码成
 * 路径分隔符）；为假时「`%` 一律写 `%25`」——文件名**字面**含 `%XX` 时只有这样才能还原字面量。
 * 其余字符按码点编码：空格、非 ASCII、`#`、`?` 都会变成转义序列。
 */
function encodePathSegment(segment: string, preserveEscapes: boolean): string {
  let encoded = "";
  let index = 0;
  while (index < segment.length) {
    const char = segment[index]!;
    if (char === "%") {
      const hex = segment.slice(index + 1, index + 3);
      if (preserveEscapes && HEX_ESCAPE_PATTERN.test(hex)) {
        encoded += `%${hex}`;
        index += 3;
        continue;
      }
      encoded += "%25";
      index += 1;
      continue;
    }
    // 按码点切分：emoji 等代理对必须整对编码，否则会产生孤立半区。
    const point = String.fromCodePoint(segment.codePointAt(index)!);
    encoded += encodeURIComponent(point);
    index += point.length;
  }
  return encoded;
}
