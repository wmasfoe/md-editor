/**
 * @file inline-html-projection.ts
 * @description 正文安全行内 HTML 标签的视觉投影（`<br>` / `<kbd>` / `<u>` …）。
 *
 * ## 投影什么
 *
 * 只有 **D5 白名单内、且不带任何属性** 的行内标签参与投影：
 * - 成对标签（`<kbd>x</kbd>`、`<u>y</u>` …）：非激活态隐藏开/闭标记，给内容加语义样式类；
 * - 空标签（`<br>` / `<br/>` / `<br />`）：非激活态替换为真实 `<br>` 节点；
 * - 允许成对投影的标签集合是白名单的**子集**（见 `INLINE_PROJECTION_TAGS`）：只包含
 *   纯样式语义、无需属性的标签。`<a href>`、`<img src>` 这类带 URL 属性的标签不投影
 *   （源码可见），以免在可编辑区里引入可点击/可加载的外部资源。
 *
 * 带属性、白名单外、危险标签（script/style/…）**一律不投影**：源码原样可见、不可执行。
 * 属性解析不做「尽量理解」，只接受 `<name>` / `</name>` / `<name/>`（忽略空白）这一种形态；
 * 其余一律当不识别 → 保留源码（fail-closed）。
 *
 * ## 光标与编辑
 *
 * 激活判据是**选区触及**（含折叠光标）开闭标记之间的整段区间：一旦光标进入（或选区覆盖），
 * 该对（含其内部嵌套的对）全部恢复源码，可以直接查看、修改、删除标签本身；光标离开即恢复
 * 呈现。装饰只替换呈现、不动文档，源偏移与源码往返不受影响。
 *
 * ## 为什么是 ViewPlugin 而不是布局投影记录
 *
 * 成对标签在语法树里是**两个独立** `HTMLTag` 节点（没有包裹它们的节点），配对需要看同一
 * 内联容器（同一个父节点）里的兄弟标签。范围索引按节点产记录，无法天然表达「一对」；
 * 这里与 `hard-break-projection.ts` 同口径：直接从语法树快照派生装饰，只在文档 / 选区 /
 * 视口 / 模式 / 语法树变化时重算（组字期间只 map 不重建，避免打断输入法）。
 */

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { isAllowedHtmlTag } from "@md-editor/shared/html-safety";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { hasWysiwygProjectionFeature } from "../state/projection-field.ts";

/**
 * 参与投影的行内标签（白名单的安全子集，且只允许无属性形态）。
 *
 * 刻意不含 `a` / `img`（URL 属性）与 `code`（避免与 Markdown 行内代码样式混淆）；
 * `br` 单独走空标签路径。
 */
const INLINE_PROJECTION_TAGS: ReadonlySet<string> = new Set([
  "br",
  "kbd",
  "u",
  "s",
  "del",
  "sup",
  "sub",
  "small",
  "mark",
  "strong",
  "em",
  "b",
  "i",
  "span",
]);

/** 无属性开标签 / 自闭合标签：`<kbd>`、`<br/>`、`<br />`。 */
const OPEN_TAG_PATTERN = /^<([A-Za-z][A-Za-z0-9-]*)\s*(\/?)>$/u;
/** 闭标签：`</kbd>`。 */
const CLOSE_TAG_PATTERN = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>$/u;

/** 一对（或一个空标签）行内 HTML 的投影描述（纯数据，便于单测）。 */
export interface InlineHtmlProjection {
  readonly name: string;
  readonly open: SourceRange;
  /** 空标签（`<br>`）为 null。 */
  readonly close: SourceRange | null;
  readonly content: SourceRange | null;
  /** 当前是否处于「显形源码」状态（选区触及该区间）。 */
  readonly active: boolean;
}

interface ParsedInlineHtmlTag {
  readonly name: string;
  readonly kind: "open" | "close";
  readonly range: SourceRange;
}

interface PairFrame {
  readonly name: string;
  readonly range: SourceRange;
  pair: PendingPair | null;
  readonly parent: PairFrame | null;
}

interface PendingPair {
  readonly name: string;
  readonly open: SourceRange;
  readonly close: SourceRange;
  readonly frame: PairFrame | null;
  active: boolean;
}

function parseInlineHtmlTag(raw: string, range: SourceRange): ParsedInlineHtmlTag | null {
  const open = OPEN_TAG_PATTERN.exec(raw);
  if (open) {
    const name = open[1]!.toLowerCase();
    if (!isAllowedHtmlTag(name) || !INLINE_PROJECTION_TAGS.has(name)) return null;
    return { name, kind: "open", range };
  }
  const close = CLOSE_TAG_PATTERN.exec(raw);
  if (close) {
    const name = close[1]!.toLowerCase();
    // `</br>` 不是合法 HTML（br 是空元素）：不参与配对，也不该把外层栈冲掉。
    if (name === "br") return null;
    if (!isAllowedHtmlTag(name) || !INLINE_PROJECTION_TAGS.has(name)) return null;
    return { name, kind: "close", range };
  }
  return null;
}

/** 选区（含折叠光标）是否触及闭区间 `[from, to]`。 */
function selectionTouches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

/**
 * 收集 `[from, to]` 可见范围内的行内 HTML 投影（成对标签按同一父节点内的栈配对）。
 *
 * 配不上对（错配嵌套、跨块、缺闭标签）的标签不产出投影 —— 保留源码，不做半截呈现。
 */
export function collectInlineHtmlProjections(
  state: EditorState,
  from: number,
  to: number,
): readonly InlineHtmlProjection[] {
  if (state.field(editorModeField, false) === "source") {
    return [];
  }
  const start = Math.max(0, Math.min(from, state.doc.length));
  const end = Math.max(0, Math.min(to, state.doc.length));
  if (start >= end) {
    return [];
  }
  const groups = collectTagsByParent(state, start, end);
  const projections: InlineHtmlProjection[] = [];
  for (const tags of groups.values()) {
    projections.push(...projectGroup(state, tags));
  }
  return projections
    .filter((projection) => overlapsRange(projection, start, end))
    .toSorted((left, right) => left.open.from - right.open.from);
}

/**
 * 配对必须以**整个内联容器（父节点）**为单位收集，不能只看可见区：
 * 一对 `<u>`/`</u>` 跨出视口时，只收集可见一侧会得到 0 条投影 —— 滚动到只露闭标签时
 * 源码 `</u>` 会露出来、内容样式也丢。先找出可见区触及的 `HTMLTag` 的父节点，
 * 再把每个父节点的全部子标签收进来配对。
 */
function collectTagsByParent(
  state: EditorState,
  from: number,
  to: number,
): Map<SyntaxNode, ParsedInlineHtmlTag[]> {
  const tree = syntaxTree(state);
  const parentKeys = new Map<string, SyntaxNode>();
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name !== "HTMLTag") return;
      const parent = node.node.parent;
      if (parent) parentKeys.set(nodeKey(parent), parent);
    },
  });
  const groups = new Map<SyntaxNode, ParsedInlineHtmlTag[]>();
  for (const parent of parentKeys.values()) {
    const key = nodeKey(parent);
    tree.iterate({
      from: parent.from,
      to: parent.to,
      enter(node) {
        if (node.name !== "HTMLTag") return;
        const childParent = node.node.parent;
        if (!childParent || nodeKey(childParent) !== key) return;
        const raw = state.sliceDoc(node.from, node.to);
        const parsed = parseInlineHtmlTag(raw, { from: node.from, to: node.to });
        if (!parsed) return;
        const list = groups.get(parent);
        if (list) list.push(parsed);
        else groups.set(parent, [parsed]);
      },
    });
  }
  return groups;
}

/** 语法树节点身份键：同一节点的不同包装实例对象身份不同，必须用位置+名字比较。 */
function nodeKey(node: SyntaxNode): string {
  return `${node.from}:${node.to}:${node.name}`;
}

function overlapsRange(projection: InlineHtmlProjection, from: number, to: number): boolean {
  const end = projection.close?.to ?? projection.open.to;
  return projection.open.from <= to && end >= from;
}

function projectGroup(
  state: EditorState,
  tags: readonly ParsedInlineHtmlTag[],
): readonly InlineHtmlProjection[] {
  const stack: PairFrame[] = [];
  const pairs: PendingPair[] = [];

  for (const tag of tags) {
    if (tag.kind === "open") {
      // `<br>` 是空标签：不需要配对，直接产出换行投影（仍记录父帧以便随外层一起显形）。
      if (tag.name === "br") {
        const pair: PendingPair = {
          name: tag.name,
          open: tag.range,
          close: tag.range,
          frame: stack.at(-1) ?? null,
          active: selectionTouches(state, tag.range.from, tag.range.to),
        };
        pairs.push(pair);
        continue;
      }
      stack.push({ name: tag.name, range: tag.range, pair: null, parent: stack.at(-1) ?? null });
      continue;
    }
    const top = stack.at(-1);
    if (!top || top.name !== tag.name) {
      // 错配（缺闭标签 / 交叉嵌套）：放弃本组后续配对，保留源码。
      stack.length = 0;
      continue;
    }
    stack.pop();
    const pair: PendingPair = {
      name: tag.name,
      open: top.range,
      close: tag.range,
      frame: top.parent,
      active: selectionTouches(state, top.range.from, tag.range.to),
    };
    top.pair = pair;
    pairs.push(pair);
  }

  // 外层未闭合（frame.pair 仍为 null）时，内层标签/换行不投影：保留源码，不做半截呈现。
  const validPairs = pairs.filter((pair) => ancestorsClosed(pair.frame));
  // 外层显形时内层一并显形：否则会出现「外层源码可见、内层标签被隐藏」的半截呈现。
  for (const pair of validPairs) {
    for (let frame = pair.frame; frame; frame = frame.parent) {
      if (frame.pair?.active) {
        pair.active = true;
        break;
      }
    }
  }
  return validPairs.map(toProjection);
}

function ancestorsClosed(frame: PairFrame | null): boolean {
  for (let current = frame; current; current = current.parent) {
    if (current.pair === null) return false;
  }
  return true;
}

function toProjection(pair: PendingPair): InlineHtmlProjection {
  const isVoid = pair.name === "br" && pair.open.from === pair.close.from;
  return {
    name: pair.name,
    open: pair.open,
    close: isVoid ? null : pair.close,
    content: isVoid ? null : { from: pair.open.to, to: pair.close.from },
    active: pair.active,
  };
}

/** 空标签 `<br>` 的换行呈现（真实 `<br>` 节点，不吞事件）。 */
class InlineHtmlBreakWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof InlineHtmlBreakWidget;
  }

  toDOM(): HTMLElement {
    return document.createElement("br");
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const HIDDEN_TAG = Decoration.replace({});

/** 把投影描述映射为 CodeMirror 装饰。 */
export function buildInlineHtmlDecorations(
  projections: readonly InlineHtmlProjection[],
): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  for (const projection of projections) {
    if (projection.active) continue;
    if (projection.close === null) {
      decorations.push(
        Decoration.replace({ widget: new InlineHtmlBreakWidget(), inclusive: false }).range(
          projection.open.from,
          projection.open.to,
        ),
      );
      continue;
    }
    decorations.push(HIDDEN_TAG.range(projection.open.from, projection.open.to));
    decorations.push(HIDDEN_TAG.range(projection.close.from, projection.close.to));
    if (projection.content && projection.content.to > projection.content.from) {
      decorations.push(
        Decoration.mark({
          class: `cm-md-inline-html cm-md-inline-html--${projection.name}`,
        }).range(projection.content.from, projection.content.to),
      );
    }
  }
  return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true);
}

function visibleProjections(view: EditorView): readonly InlineHtmlProjection[] {
  const seen = new Set<number>();
  const projections: InlineHtmlProjection[] = [];
  for (const visible of view.visibleRanges) {
    for (const projection of collectInlineHtmlProjections(view.state, visible.from, visible.to)) {
      if (seen.has(projection.open.from)) continue;
      seen.add(projection.open.from);
      projections.push(projection);
    }
  }
  return projections;
}

function projectionEnabled(state: EditorState): boolean {
  return (
    state.field(editorModeField, false) !== "source" && hasWysiwygProjectionFeature(state, "html")
  );
}

class InlineHtmlPresentation {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = projectionEnabled(view.state)
      ? buildInlineHtmlDecorations(visibleProjections(view))
      : Decoration.none;
  }

  update(update: ViewUpdate): void {
    // 组字期间只 map：替换装饰会重建 DOM 节点并取消输入法（同 visible-marks / hard-break）。
    if (update.view.composing) {
      this.decorations = this.decorations.map(update.changes);
      return;
    }
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    if (
      !update.docChanged &&
      !update.selectionSet &&
      !update.viewportChanged &&
      !modeChanged &&
      !treeChanged
    ) {
      return;
    }
    this.decorations = projectionEnabled(update.state)
      ? buildInlineHtmlDecorations(visibleProjections(update.view))
      : Decoration.none;
  }
}

export const inlineHtmlProjectionPlugin: Extension = ViewPlugin.fromClass(InlineHtmlPresentation, {
  decorations: (plugin) => plugin.decorations,
});
