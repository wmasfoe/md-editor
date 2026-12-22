/**
 * @file reference-definitions.ts
 * @description 文档级引用定义索引（`[label]: destination`）与链接标签归一化。
 *
 * 职责边界：
 * - 纯解析层：不依赖 DOM、编辑器状态或范围记录；输入是源码 + Lezer 语法树（或记录 + 源码）。
 * - 供范围索引在构建/增量更新时判定「简写引用 `[label]` 是否命中有效定义」；
 * - 供链接投影/交互层按归一化标签查目的地（首个定义优先、大小写与空白归一）。
 *
 * 代码块、转义、行内代码里的「伪定义/伪引用」不会出现在语法树的 `LinkReference` / 简写
 * `Link` 节点里，因此天然不进入索引与识别路径。
 */

import type { SyntaxNode, Tree } from "@lezer/common";
import { characterEntities } from "character-entities";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";

/** 采集/解析到的单条引用定义（标签已归一化，目的地已去尖括号与首尾空白）。 */
export interface ReferenceDefinitionEntry {
  /** 归一化标签（小写、折叠空白、去外层方括号）。 */
  readonly label: string;
  /** 定义目的地原文（已去 `<…>` 包裹与首尾空白）。 */
  readonly destination: string;
  /** 定义节点在源码中的完整范围（`[label]: dest` 的语法节点区间）。 */
  readonly sourceRange: SourceRange;
  /** 定义所在顶层语法块范围；用于增量更新时判断定义是否被编辑。 */
  readonly blockRange: SourceRange;
}

/** 归一化标签 → 文档内**首个**有效定义。 */
export type ReferenceDefinitionIndex = ReadonlyMap<string, ReferenceDefinitionEntry>;

/** 简写引用候选 `[label]`（无论当前是否存在定义都记录，供定义增删时定向失效）。 */
export interface ShortcutReferenceCandidate {
  /** 归一化标签。 */
  readonly label: string;
  /** 简写 Link 节点范围。 */
  readonly sourceRange: SourceRange;
  /** 所在顶层语法块范围。 */
  readonly blockRange: SourceRange;
}

export interface ReferenceDefinitionState {
  readonly entries: readonly ReferenceDefinitionEntry[];
  readonly definitions: ReferenceDefinitionIndex;
  readonly signature: string;
}

/** CommonMark 标签归一化只折叠 ASCII 空白（`\s` 会误折 NBSP / 全角空格）。 */
const ASCII_WHITESPACE_RUN = /[ \t\r\n]+/gu;
const ASCII_WHITESPACE_EDGE = /^[ \t\r\n]+|[ \t\r\n]+$/gu;

/** 仅剥离成对的外层 `[...]` 一次；已去掉外层括号的内容不得再二次剥离。 */
function stripOuterBrackets(raw: string): string {
  return raw.length >= 2 && raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
}

/**
 * Unicode full case folding（按码点逐字符执行，避免上下文相关的 final sigma 残留）：
 * `toLowerCase().toUpperCase().toLowerCase()` 会展开 `ẞ`/`ß` → `ss`、`ﬀ`/`ﬁ`/`ﬃ` → `ff`/`fi`/`ffi`，
 * 且让 `İ` 与 `i\u0307` 等价；点号无点 `ı` 在默认 full case folding 中不映射到 `i`，显式保留。
 */
function foldReferenceLabelCase(value: string): string {
  let folded = "";
  for (const character of value) {
    if (character === "\u0131") {
      folded += character;
      continue;
    }
    folded += character.toLowerCase().toUpperCase().toLowerCase();
  }
  return folded;
}

/** 对已剥离外层方括号的标签内容做空白折叠（仅 ASCII 空白）与大小写归一化。 */
function normalizeReferenceLabelContent(raw: string): string {
  const collapsed = raw.replace(ASCII_WHITESPACE_EDGE, "").replace(ASCII_WHITESPACE_RUN, " ");
  return foldReferenceLabelCase(collapsed);
}

/**
 * 归一化引用标签（对齐 CommonMark label 匹配规则）：
 * 剥离外层方括号一次、折叠内部连续 ASCII 空白为单个空格、去除首尾 ASCII 空白、
 * 按 Unicode full case folding 做大小写不敏感匹配。
 */
export function normalizeReferenceLabel(raw: string): string {
  return normalizeReferenceLabelContent(stripOuterBrackets(raw));
}

/**
 * Markdown 字符串中的单次转义/字符引用匹配：
 * - 反斜杠转义 ASCII 标点（CommonMark 可转义标点集合）；
 * - 十进制 `&#` 1–7 位 / 十六进制 `&#x` 1–6 位数字引用（超长不匹配，按字面保留）；
 * - 具名字符引用 `&name;`（1–31 位字母数字，名称查表仍区分大小写）。
 * 一次 `replace` 完成解码，产出文本不会再次被扫描（`&amp;amp;` → `&amp;`）。
 */
const CHARACTER_ESCAPE_OR_REFERENCE =
  /\\([!-/:-@[-`{-~])|&(#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi;

const REPLACEMENT_CHARACTER = "\uFFFD";
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;

/**
 * 数字字符引用规范化（对齐 compiler 的 `normalizeCodePoint` 与 CommonMark §2.5）：
 * 仅 U+0000、代理项、越界码点回退到 U+FFFD；其余合法 Unicode 码点（包括 C0/C1 控制与
 * 非字符）原样保留，由上层链接安全校验决定是否可点击，不能用替换字符指向别的资源。
 */
function normalizeNumericCodePoint(codePoint: number): string {
  if (
    !Number.isFinite(codePoint) ||
    codePoint === 0 ||
    codePoint > MAX_CODE_POINT ||
    (codePoint >= SURROGATE_START && codePoint <= SURROGATE_END)
  ) {
    return REPLACEMENT_CHARACTER;
  }
  return String.fromCodePoint(codePoint);
}

/**
 * 解析单个转义/字符引用匹配。实体表为纯数据实现，不访问 DOM
 * （Worker / Quick Look / Node 均可运行）。
 */
function decodeCharacterEscapeOrReference(
  match: string,
  escaped: string | undefined,
  reference: string | undefined,
): string {
  if (escaped !== undefined) {
    return escaped;
  }
  if (reference === undefined) {
    return match;
  }
  if (reference.charCodeAt(0) === 35 /* '#' */) {
    const second = reference.charCodeAt(1);
    // 'x' / 'X' 前缀表示十六进制，其余为十进制（长度由上面的正则限定）。
    const hex = second === 120 || second === 88;
    const digits = reference.slice(hex ? 2 : 1);
    return normalizeNumericCodePoint(Number.parseInt(digits, hex ? 16 : 10));
  }
  return Object.hasOwn(characterEntities, reference) ? characterEntities[reference] : match;
}

/**
 * 规范化 Markdown 链接目的地（显式链接与引用定义共用）：去首尾空白与两侧尖括号包裹，
 * 再按 CommonMark 字符串规则**单次**反转义/解码字符实体
 *（`doc\(1\).md` → `doc(1).md`、`/a?x=1&amp;y=2` → `/a?x=1&y=2`）。
 * 仅用于解析得到的链接目标；源码原文与定义标题保持不动。
 */
export function normalizeReferenceDestination(raw: string): string {
  const trimmed = raw.trim();
  const unwrapped =
    trimmed.length >= 2 && trimmed.startsWith("<") && trimmed.endsWith(">")
      ? trimmed.slice(1, -1)
      : trimmed;
  return unwrapped.replace(CHARACTER_ESCAPE_OR_REFERENCE, decodeCharacterEscapeOrReference);
}

function sourceRangeOf(node: { readonly from: number; readonly to: number }): SourceRange {
  return { from: node.from, to: node.to };
}

function topLevelBlockRange(node: SyntaxNode): SourceRange {
  let current = node;
  while (current.parent && current.parent.name !== "Document") {
    current = current.parent;
  }
  return sourceRangeOf(current);
}

function directChild(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) {
      return child;
    }
  }
  return null;
}

/**
 * 从 `LinkReference` 语法节点读取一条有效定义；缺少标签或目的地节点时返回 `null`。
 * 标签为空（`[]: url`）不算合法定义。
 */
function readDefinitionNode(
  node: SyntaxNode,
  source: string,
  blockRange?: SourceRange,
): ReferenceDefinitionEntry | null {
  const labelNode = directChild(node, "LinkLabel");
  const urlNode = directChild(node, "URL");
  if (!labelNode || !urlNode) {
    return null;
  }
  const label = normalizeReferenceLabel(source.slice(labelNode.from, labelNode.to));
  if (!label) {
    return null;
  }
  return {
    label,
    destination: normalizeReferenceDestination(source.slice(urlNode.from, urlNode.to)),
    sourceRange: sourceRangeOf(node),
    blockRange: blockRange ?? topLevelBlockRange(node),
  };
}

/**
 * 扫描语法树中的引用定义（可限定到 `ranges`，用于增量更新时只扫描脏区）。
 * 返回按源码位置升序、按位置去重后的全部有效定义（含重名定义，供「首个优先」重建）。
 */
export function collectReferenceDefinitions(
  source: string,
  tree: Tree,
  ranges?: readonly SourceRange[],
): ReferenceDefinitionEntry[] {
  const entriesByFrom = new Map<number, ReferenceDefinitionEntry>();
  const scan = (range?: SourceRange): void => {
    tree.iterate({
      ...(range ? { from: range.from, to: range.to } : {}),
      enter(node) {
        if (node.name !== "LinkReference") {
          return;
        }
        const entry = readDefinitionNode(node.node, source);
        if (entry && !entriesByFrom.has(entry.sourceRange.from)) {
          entriesByFrom.set(entry.sourceRange.from, entry);
        }
        return false;
      },
    });
  };
  if (!ranges) {
    scan();
  } else {
    for (const range of ranges) {
      scan(range);
    }
  }
  return [...entriesByFrom.values()].toSorted(
    (left, right) => left.sourceRange.from - right.sourceRange.from,
  );
}

/** 按文档顺序合并（并去重）引用定义条目。 */
export function mergeReferenceDefinitionEntries(
  entries: readonly ReferenceDefinitionEntry[],
): ReferenceDefinitionEntry[] {
  const byRange = new Map<string, ReferenceDefinitionEntry>();
  for (const entry of entries) {
    const key = `${entry.sourceRange.from}:${entry.sourceRange.to}`;
    if (!byRange.has(key)) {
      byRange.set(key, entry);
    }
  }
  return [...byRange.values()].toSorted(
    (left, right) => left.sourceRange.from - right.sourceRange.from,
  );
}

/** 由全部定义条目构建「首个定义优先」的归一化标签索引。 */
export function indexReferenceDefinitions(
  entries: readonly ReferenceDefinitionEntry[],
): ReferenceDefinitionIndex {
  const definitions = new Map<string, ReferenceDefinitionEntry>();
  for (const entry of entries) {
    if (!definitions.has(entry.label)) {
      definitions.set(entry.label, entry);
    }
  }
  return definitions;
}

/** 引号定义索引签名：用于投影层检测定义目的地变化并重算引用式链接装饰。 */
export function referenceDefinitionSignature(definitions: ReferenceDefinitionIndex): string {
  return JSON.stringify([...definitions.values()].map((entry) => [entry.label, entry.destination]));
}

/** 组装可冻结的引用定义状态。 */
export function createReferenceDefinitionState(
  entries: readonly ReferenceDefinitionEntry[],
): ReferenceDefinitionState {
  const definitions = indexReferenceDefinitions(entries);
  return {
    entries,
    definitions,
    signature: referenceDefinitionSignature(definitions),
  };
}

/** 记录某标签集合中哪些标签在旧/新定义索引中的存在性发生变化。 */
export function changedReferenceDefinitionLabels(
  previous: ReferenceDefinitionIndex,
  next: ReferenceDefinitionIndex,
): ReadonlySet<string> {
  const changed = new Set<string>();
  for (const label of previous.keys()) {
    if (!next.has(label)) {
      changed.add(label);
    }
  }
  for (const label of next.keys()) {
    if (!previous.has(label)) {
      changed.add(label);
    }
  }
  return changed;
}

/**
 * 识别简写引用形态的 `Link` 节点（`[label]`：恰好两个 `LinkMark`，无 URL / LinkTitle / LinkLabel），
 * 返回归一化标签；不是该形态（行内链接、完整/折叠引用、图片、空标签）时返回 `null`。
 */
export function readShortcutReferenceLabel(
  node: SyntaxNode,
  children: readonly SyntaxNode[],
  source: string,
): string | null {
  if (node.name !== "Link") {
    return null;
  }
  let marks = 0;
  let open: SyntaxNode | null = null;
  let close: SyntaxNode | null = null;
  for (const child of children) {
    if (child.name === "URL" || child.name === "LinkTitle" || child.name === "LinkLabel") {
      return null;
    }
    if (child.name === "LinkMark") {
      marks += 1;
      open ??= child;
      close = child;
    }
  }
  if (marks !== 2 || !open || !close) {
    return null;
  }
  // 切片已经位于外层 `[` `]` 之间，不能再二次剥离末尾转义的 `]`。
  const label = normalizeReferenceLabelContent(source.slice(open.to, close.from));
  return label || null;
}

/**
 * 解析一条引用式使用记录的有效标签：
 * - 完整引用 `[text][label]` 用 `LinkLabel`（`label` segment）；
 * - 折叠 `[text][]` 的 label 为空时回退到链接文字（`contentRange`，对齐 CommonMark）；
 * - 简写 `[label]` 没有 `LinkLabel`，直接用链接文字。
 */
export function referenceUseLabel(
  record: MarkdownRangeRecord,
  doc: { sliceString(from: number, to: number): string },
): string | null {
  const labelSegment = record.segments.find((segment) => segment.role === "label");
  if (labelSegment) {
    // `LinkLabel` segment 文本自带外层括号，只在这里剥离一次。
    const rawLabel = stripOuterBrackets(doc.sliceString(labelSegment.from, labelSegment.to));
    const normalized = normalizeReferenceLabelContent(rawLabel);
    if (normalized) {
      return normalized;
    }
  }
  const content = record.contentRange;
  if (!content) {
    return null;
  }
  // `contentRange` 已位于链接外层括号内部，直接归一化内容（含末尾转义 `]`）。
  const normalized = normalizeReferenceLabelContent(doc.sliceString(content.from, content.to));
  return normalized || null;
}
