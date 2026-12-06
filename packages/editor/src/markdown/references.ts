/**
 * @file references.ts
 * @description 从 Markdown 源码抽取文档引用记录（纯函数，不依赖 DOM 或编辑器状态）。
 *
 * 设计约束：
 * 1. 语法必须与渲染一致 —— 默认复用 {@link M1_MARKDOWN_EXTENSIONS}，宿主可注入插件扩展；
 * 2. 代码围栏、缩进代码与行内代码里的「伪链接」不算引用；
 * 3. 引用式链接必须匹配到**有效定义**才算引用（`[普通方括号]` 会产出 `Link` 节点，不能当成链接）。
 *
 * 目标解析（解码、query、工作区根）不在这里做，见 `@md-editor/file-system` 的 `link/target`。
 */

import { parser } from "@lezer/markdown";
import type { MarkdownExtension } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "./extensions.ts";
import type {
  MarkdownReference,
  MarkdownReferenceKind,
  MarkdownSourceRange,
} from "./reference-types.ts";

export interface ExtractMarkdownReferencesOptions {
  /**
   * 额外语法扩展。
   *
   * 宿主在渲染时使用 `[...M1_MARKDOWN_EXTENSIONS, ...pluginExtensions]`，抽取引用时应当传入同一份
   * 插件扩展，否则插件新增的链接语义不会进入引用记录。
   */
  readonly extensions?: readonly MarkdownExtension[];
}

/** 代码类节点：其中出现的方括号/圆括号不是 Markdown 链接。 */
const CODE_NODE_NAMES = new Set(["InlineCode", "CodeBlock", "FencedCode"]);

/** 折叠空白并小写化，对齐 CommonMark 的 label 匹配规则。 */
function normalizeLabel(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim().toLowerCase();
}

/** 去掉包裹地址的尖括号，并给出地址在源码中的真实范围。 */
function unwrapTarget(
  raw: string,
  range: MarkdownSourceRange,
): { rawTarget: string; targetRange: MarkdownSourceRange } {
  if (raw.startsWith("<") && raw.endsWith(">") && raw.length >= 2) {
    return {
      rawTarget: raw.slice(1, -1),
      targetRange: { from: range.from + 1, to: range.to - 1 },
    };
  }
  return { rawTarget: raw, targetRange: range };
}

/**
 * 引用式链接的标签：`[文本][label]`、`[文本][]`、`[文本]` 三种写法都要覆盖。
 *
 * 优先级：非空的 LinkLabel 子节点 → 链接文本部分。空 `[]` 表示「用文本作为标签」。
 */
function resolveUseLabel(
  source: string,
  node: { from: number; to: number },
  labelChild: { from: number; to: number } | null,
): string | null {
  if (labelChild) {
    const labelText = source.slice(labelChild.from, labelChild.to).replace(/^\[|\]$/gu, "");
    if (labelText.trim().length > 0) return labelText;
  }
  const slice = source.slice(node.from, node.to);
  const openBracket = slice.startsWith("![") ? 2 : 1;
  const closeBracket = slice.indexOf("]", openBracket);
  if (closeBracket < 0) return null;
  const textPart = slice.slice(openBracket, closeBracket);
  return textPart.length > 0 ? textPart : null;
}

/**
 * 抽取一份 Markdown 源码里的全部引用记录。
 *
 * 返回顺序与源码顺序一致；同一处语法只产出一条记录（引用式使用与它的定义各一条）。
 */
export function extractMarkdownReferences(
  source: string,
  options: ExtractMarkdownReferencesOptions = {},
): readonly MarkdownReference[] {
  // 注入的扩展是**追加**语义：调用方永远保留编辑器默认语法，传空数组不会把脚注等默认语法弄丢。
  const tree = parser
    .configure([...M1_MARKDOWN_EXTENSIONS, ...(options.extensions ?? [])])
    .parse(source);

  interface PendingUse {
    readonly kind: "link" | "image";
    readonly node: { from: number; to: number };
    readonly label: string;
  }

  const definitions = new Map<
    string,
    { rawTarget: string; targetRange: MarkdownSourceRange; sourceRange: MarkdownSourceRange }
  >();
  const inline: MarkdownReference[] = [];
  const pendingUses: PendingUse[] = [];
  const definitionRecords: MarkdownReference[] = [];

  tree.iterate({
    enter(node) {
      // 代码节点自身不再向下遍历；其内部的伪链接也不会出现在记录里。
      // Lezer 的子树剪枝就是全部「跳过代码」逻辑，不需要再为每个节点做范围查找。
      if (CODE_NODE_NAMES.has(node.name)) return false;

      if (node.name === "LinkReference") {
        const labelNode = node.node.getChild("LinkLabel");
        const urlNode = node.node.getChild("URL");
        if (!labelNode || !urlNode) return;
        const rawUrl = source.slice(urlNode.from, urlNode.to);
        const unwrapped = unwrapTarget(rawUrl, { from: urlNode.from, to: urlNode.to });
        const label = source.slice(labelNode.from, labelNode.to).replace(/^\[|\]$/gu, "");
        const normalized = normalizeLabel(label);
        const sourceRange = { from: node.from, to: node.to };
        definitionRecords.push({
          kind: "reference-definition",
          sourceRange,
          targetRange: unwrapped.targetRange,
          rawTarget: unwrapped.rawTarget,
          label: null,
          definitionLabel: label,
        });
        // 重复定义按 CommonMark 语义保留第一条。
        if (!definitions.has(normalized)) {
          definitions.set(normalized, {
            rawTarget: unwrapped.rawTarget,
            targetRange: unwrapped.targetRange,
            sourceRange,
          });
        }
        return false;
      }

      if (node.name !== "Link" && node.name !== "Image") return;

      const kind: MarkdownReferenceKind = node.name === "Image" ? "image" : "link";
      const urlNode = node.node.getChild("URL");
      if (urlNode) {
        const rawUrl = source.slice(urlNode.from, urlNode.to);
        const unwrapped = unwrapTarget(rawUrl, { from: urlNode.from, to: urlNode.to });
        inline.push({
          kind,
          sourceRange: { from: node.from, to: node.to },
          targetRange: unwrapped.targetRange,
          rawTarget: unwrapped.rawTarget,
          label: null,
          definitionLabel: null,
        });
        // 图片：替代文本里的 `[链接](...)` 只是说明文字，渲染出来不是链接，剪掉子树。
        if (kind === "image") return false;
        // 链接：继续向下遍历，`[![封面](./cover.png)](./b.md)` 的内层图片也要记录。
        return;
      }

      const labelChild = node.node.getChild("LinkLabel");
      const label = resolveUseLabel(source, node, labelChild);
      if (label) {
        pendingUses.push({ kind, node: { from: node.from, to: node.to }, label });
      }
      // 引用式写法同样可能包着图片（`[![封面][img]][ref]`），不要剪掉子树。
      return kind === "image" ? false : undefined;
    },
  });

  const useRecords: MarkdownReference[] = [];
  for (const use of pendingUses) {
    const definition = definitions.get(normalizeLabel(use.label));
    // 没有有效定义就不是链接，只是普通方括号文本。
    if (!definition) continue;
    useRecords.push({
      kind: "reference-use",
      sourceRange: { from: use.node.from, to: use.node.to },
      targetRange: definition.targetRange,
      rawTarget: definition.rawTarget,
      label: use.label,
      definitionLabel: null,
    });
  }

  return [...inline, ...useRecords, ...definitionRecords].toSorted(
    (left, right) => left.sourceRange.from - right.sourceRange.from,
  );
}
