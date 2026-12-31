import { Facet, type EditorState, type Extension } from "@codemirror/state";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { readEditorMessageTranslator } from "../../plugins/editor-messages.ts";
import { readBlockRanges, type BlockRange } from "./block-move.ts";
import { blockWidgetCoveredRanges } from "../state/projection-field.ts";
import {
  foldToggleTheme,
  foldableToggleAt,
  rangeIsFolded,
  toggleFold,
  type FoldToggleRange,
} from "./fold-toggle.ts";

/**
 * 块工具栏与折叠控件：
 *
 * 遵循 Typora 纯粹 Markdown 写作哲学与第一性原理：
 * - 普通段落（Paragraph）100% 纯文本，首行不挂载任何 Widget；
 *   彻底消除负边距（-4.5rem）、DOM 污染与行内格式化上下文（IFC）破坏，
 *   使整段所有行的行盒和选区表现 100% 绝对平齐同构；
 * - 仅可折叠行（标题 Heading 与嵌套列表 List item）挂载轻量 FoldToggleWidget，
 *   在左侧 Gutter 渲染 ▾/▸ 折叠按钮，其净流宽为 0，不推挤正文文本。
 */

export interface BlockToolbarOptions {
  /** 自定义文案(保留兼容接口) */
  readonly addBlockLabel?: string;
  readonly dragBlockLabel?: string;
}

/** 文案覆盖 facet(保留兼容接口) */
export const blockToolbarLabelsFacet = Facet.define<BlockToolbarOptions, BlockToolbarOptions>({
  combine: (values) => Object.assign({}, ...values),
});

/** 折叠按钮 Widget(仅在可折叠行挂载) */
export interface FoldToggleLabels {
  readonly expand: string;
  readonly collapse: string;
}

/** 库默认英文：编辑器包不假设宿主语言。 */
export const DEFAULT_FOLD_TOGGLE_LABELS: FoldToggleLabels = Object.freeze({
  expand: "Expand",
  collapse: "Collapse",
});

/**
 * 读取编辑器文案 translator；未注入时退回英文。
 *
 * 这里只解析无插值参数的固定折叠按钮文案。动态参数文案必须按各自参数单独解析，
 * 不能复用本函数的返回值（否则不同参数会串用同一条译文）。
 */
function resolveFoldToggleLabels(state: EditorState): FoldToggleLabels {
  const translate = readEditorMessageTranslator(state);
  if (!translate) return DEFAULT_FOLD_TOGGLE_LABELS;
  return {
    expand: translate("editor.fold.expand", DEFAULT_FOLD_TOGGLE_LABELS.expand),
    collapse: translate("editor.fold.collapse", DEFAULT_FOLD_TOGGLE_LABELS.collapse),
  };
}

class FoldToggleWidget extends WidgetType {
  private readonly blockFrom: number;
  private readonly fold: FoldToggleRange;
  private readonly foldCollapsed: boolean;

  constructor(
    blockFrom: number,
    fold: FoldToggleRange,
    foldCollapsed: boolean,
    readonly labels: FoldToggleLabels = DEFAULT_FOLD_TOGGLE_LABELS,
  ) {
    super();
    this.blockFrom = blockFrom;
    this.fold = fold;
    this.foldCollapsed = foldCollapsed;
  }

  eq(other: FoldToggleWidget): boolean {
    return (
      other instanceof FoldToggleWidget &&
      this.matches(other.blockFrom, other.fold, other.foldCollapsed, other.labels)
    );
  }

  matches(blockFrom: number, fold: FoldToggleRange, collapsed: boolean, labels: FoldToggleLabels) {
    return (
      this.blockFrom === blockFrom &&
      this.fold.lineFrom === fold.lineFrom &&
      this.fold.kind === fold.kind &&
      this.foldCollapsed === collapsed &&
      this.labels.expand === labels.expand &&
      this.labels.collapse === labels.collapse
    );
  }

  ignoreEvent(): boolean {
    return false;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "cm-md-fold-toggle";
    fold.dataset.collapsed = String(this.foldCollapsed);
    fold.setAttribute("aria-expanded", String(!this.foldCollapsed));
    const label = this.foldCollapsed ? this.labels.expand : this.labels.collapse;
    fold.setAttribute("aria-label", label);
    fold.title = label;
    fold.tabIndex = -1;
    fold.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    fold.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleFold(view, this.blockFrom, this.fold.kind);
    });
    return fold;
  }
}

/**
 * 构建块工具栏 / 折叠控件的行装饰集。
 *
 * 导出供单测：该函数对 state 纯函数化（不触 DOM，widget 只在 `toDOM` 时才需 DOM），
 * 因此可在 node 环境下锁定「块 widget 覆盖行不得挂行装饰」这一契约。
 *
 * ⚠️ **调用前提**：`blocks` 必须是 `readBlockRanges(state)` 的**升序**输出
 *（内部单调游标依赖 `pos` 非递减）；如需用于非升序输入，应先自行排序。
 */
export function blockDecorationsFromRanges(
  state: EditorState,
  blocks: readonly BlockRange[],
): DecorationSet {
  return buildBlockDecorations(state, blocks, Decoration.none);
}

function buildBlockDecorations(
  state: EditorState,
  blocks: readonly BlockRange[],
  mapped: DecorationSet,
): DecorationSet {
  // 块 widget 覆盖的源范围 —— 判据来自**投影层拥有的渲染契约**（`spec.block === true` 且跨文本），
  // 不再用块工具栏自己的 kind 名单（该名单已随本次迁移删除）。
  // 真实缺陷：旧名单只含 4 个 kind，漏掉 setext 标题 / 引用定义 / 脚注定义（三者同为
  // 整块 replace widget），于是在块 widget 同位置挂 `Decoration.line` 与 replace 装饰冲突
  // → 幻影行 / 块消失（与专注模式同一类错误，同一判据修复）。
  const widgetCoveredRanges = blockWidgetCoveredRanges(state);
  // blocks 与覆盖范围均按 from 升序 ⇒ 单调游标 O(blocks + ranges)，不用逐块 some()
  let widgetIndex = 0;
  const isWidgetCovered = (pos: number): boolean => {
    for (;;) {
      const candidate = widgetCoveredRanges[widgetIndex];
      if (candidate === undefined || candidate.to > pos) {
        break;
      }
      widgetIndex += 1;
    }
    const range = widgetCoveredRanges[widgetIndex];
    return range !== undefined && range.from <= pos;
  };

  // 折叠按钮是固定文案，且同一次装饰构建里所有可折叠块共用同一份译文：
  // 首次需要时按需解析一次，避免逐块重复调用 translator/i18next（长文档每键 O(blocks) 文案查找）。
  // 刻意不跨构建缓存：不同编辑器拥有独立构建，语言切换、translator 版本变化或
  // 稳定闭包读取最新 locale 时都会在下一次装饰构建重新解析，不会串用旧译文。
  let foldToggleLabels: FoldToggleLabels | undefined;
  const readFoldToggleLabels = (): FoldToggleLabels => {
    foldToggleLabels ??= resolveFoldToggleLabels(state);
    return foldToggleLabels;
  };

  const cursor = mapped.iter();
  const retained = new Set<Decoration>();
  const additions = [];
  for (const block of blocks) {
    if (isWidgetCovered(block.from)) {
      continue;
    }

    let mappedLine: Decoration | undefined;
    let mappedToggle: Decoration | undefined;
    while (cursor.value && cursor.from <= block.from) {
      if (cursor.from === block.from) {
        if (cursor.value.spec.widget instanceof FoldToggleWidget) {
          mappedToggle = cursor.value;
        } else {
          mappedLine = cursor.value;
        }
      }
      cursor.next();
    }

    const from = String(block.from);
    const depth = block.depth === undefined ? undefined : String(block.depth);
    const attributes = mappedLine?.spec.attributes;
    // RangeSet.map moves the range, but the DOM attribute still contains the old offset.
    if (
      mappedLine &&
      attributes?.["data-block-from"] === from &&
      attributes["data-list-depth"] === depth
    ) {
      retained.add(mappedLine);
    } else {
      additions.push(
        Decoration.line({
          attributes: {
            "data-block-from": from,
            ...(depth !== undefined ? { "data-list-depth": depth } : {}),
          },
        }).range(block.from),
      );
    }

    // A heading's fold can end at a distant heading. Re-read foldability even for a
    // mapped line whose own text and block range are unchanged.
    const fold = foldableToggleAt(state, block.from);
    if (!fold) {
      continue;
    }
    const folded = rangeIsFolded(state, fold);
    const labels = readFoldToggleLabels();
    const widget = mappedToggle?.spec.widget;
    if (
      mappedToggle &&
      widget instanceof FoldToggleWidget &&
      widget.matches(block.from, fold, folded, labels)
    ) {
      retained.add(mappedToggle);
    } else {
      additions.push(
        Decoration.widget({
          side: -1,
          widget: new FoldToggleWidget(block.from, fold, folded, labels),
        }).range(block.from),
      );
    }
  }

  if (retained.size === mapped.size && additions.length === 0) {
    return mapped;
  }
  return mapped.update({
    filter: (_from, _to, value) => retained.has(value),
    add: additions,
    sort: true,
  });
}

function firstBlockAtOrAfter(blocks: readonly BlockRange[], from: number): number {
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (blocks[middle].from < from) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function blocksInView(view: EditorView, blocks: readonly BlockRange[]): BlockRange[] {
  const { doc, selection } = view.state;
  const ranges: SourceRange[] = view.visibleRanges.map(({ from, to }) => ({
    from: doc.lineAt(from).from,
    to,
  }));
  // CodeMirror also draws the main selection's endpoint lines outside the viewport.
  for (const pos of [selection.main.anchor, selection.main.head]) {
    if (pos < view.viewport.from || pos > view.viewport.to) {
      const { from, to } = view.lineBlockAt(pos);
      ranges.push({ from: doc.lineAt(from).from, to });
    }
  }

  ranges.sort((a, b) => a.from - b.from);
  const result: BlockRange[] = [];
  let index = 0;
  for (const { from, to } of ranges) {
    index = Math.max(index, firstBlockAtOrAfter(blocks, from));
    while (index < blocks.length && blocks[index].from <= to) {
      result.push(blocks[index]);
      index += 1;
    }
  }
  return result;
}

class BlockToolbarViewPlugin {
  decorations = Decoration.none;
  private blocks: readonly BlockRange[] | undefined;
  private ordered = true;

  constructor(view: EditorView) {
    this.refresh(view, Decoration.none);
  }

  private refresh(view: EditorView, mapped: DecorationSet): void {
    // Use complete range-index-derived blocks, so paragraph joins, container depth
    // and adjacent boundaries have the same semantics as block commands.
    const blocks = readBlockRanges(view.state);
    if (this.blocks !== blocks) {
      this.ordered = blocks.every((block, i) => i === 0 || blocks[i - 1].from < block.from);
      this.blocks = blocks;
    }
    this.decorations = this.ordered
      ? buildBlockDecorations(view.state, blocksInView(view, blocks), mapped)
      : blockDecorationsFromRanges(view.state, blocks);
  }

  update(update: ViewUpdate): void {
    // Parse completion, folding, projection and host-language changes arrive as
    // transactions, including those without document or selection changes.
    if (update.transactions.length > 0 || update.viewportChanged) {
      this.refresh(update.view, this.decorations.map(update.changes));
    }
  }
}

/** @internal Exported for differential tests against the full-document builder. */
export const blockToolbarViewPlugin = ViewPlugin.define(
  (view) => new BlockToolbarViewPlugin(view),
  { decorations: (plugin) => plugin.decorations },
);

/** 块工具栏主题(保留空对象保障外部兼容) */
export const blockToolbarTheme = EditorView.baseTheme({});

/** 块工具栏/折叠扩展(挂渲染层) */
export const blockToolbarExtension: Extension[] = [
  blockToolbarViewPlugin,
  blockToolbarTheme,
  foldToggleTheme,
];
