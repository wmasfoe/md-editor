/**
 * @file prose-separator.ts
 * @description 段落分隔空行的**折叠显示**与**不可停靠**：段距装饰、纵向导航、鼠标落点、选区吸附。
 *
 * ## 折叠的是什么
 *
 * 段落之间的空行是 CommonMark 的块分隔（`paragraph` 由空行终止），它不是内容，而是**块级
 * 排版间距**。这里只折「两个相邻顶层正文段之间间隙里的第一条空行」（判定唯一来源：
 * `prose-block.ts` 的 `isProseSeparatorLine` + `prose-pending.ts` 的本次操作身份），
 * 其余空行保持整行高、保持可停靠 —— 用户手写的空行因此不会被压掉。
 *
 * ## 为什么必须同时让它不可停靠
 *
 * CodeMirror 的 selection 可以落在任何真实行上；只把行高压扁仍会让光标停在一条视觉上
 * 「不存在」的行上。因此导航（↑ / ↓）、段边界吸附与鼠标点击都使用同一份折叠行集合跳过它。
 * 这里不用 CSS `display:none` / `height:0` 的障眼法，也不改文档字节（纯显示层）。
 *
 * ## 段距的取值
 *
 * 只改分隔行的 `line-height`（不碰 margin / padding，避免破坏 CodeMirror 高度图）：
 * 宿主既有正文行高 + 宿主既有段落间距 token。这样「Enter 分段的段距」稳定大于
 * 「Shift+Enter 的文字基线行距」，视觉强度由主题 token 决定，不在这里硬编码数值。
 */

import {
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Annotation,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  Direction,
  keymap,
  ViewPlugin,
  type EditorView,
  type Command,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import { isBlankLineText, isProseSeparatorLine, proseSeparatorTarget } from "./prose-block.ts";
import { pendingSeparatorLines } from "./prose-pending.ts";
import { proseHardBreakMarkerBefore } from "../projections/hard-break-projection.ts";
import { containerTaskHardBreakMarkerBefore } from "./container-line-break.ts";

/**
 * 折叠行的显示：宿主正文行高 + 段落间距 token。
 *
 * - `--theme-editor-line-height-em`（Desk / Web / uTools 均提供 `1.62em`）是正文行高；
 * - `--theme-editor-paragraph-spacing`（`1.0em`–`1.02em`）是宿主既有的段落间距，主题里可调；
 * - 宿主未提供时回落到 `1.62em + 1em`，与默认主题一致。
 *
 * 只写 `line-height`：行框高度就是唯一的几何来源，不加 margin / padding，
 * CodeMirror 的高度图与点击落点因此不会被破坏。
 */
export const PROSE_SEPARATOR_LINE_STYLE =
  "line-height: calc(var(--theme-editor-line-height-em, 1.62em) + var(--theme-editor-paragraph-spacing, 1em));";

/** 折叠行的标记属性：鼠标点击重定向与 e2e 断言共用这一个稳定选择器。 */
export const PROSE_SEPARATOR_ATTRIBUTE = "data-md-prose-separator";

/**
 * 行装饰是**模块常量**：每次重算只引用同一实例，不为每行新建 Decoration（长文档滚动 /
 * 键入时重复分配是实打实的开销）。
 */
const STRUCTURAL_SEPARATOR_DECORATION = Decoration.line({
  attributes: {
    style: PROSE_SEPARATOR_LINE_STYLE,
    [PROSE_SEPARATOR_ATTRIBUTE]: "structural",
  },
});

const PENDING_SEPARATOR_DECORATION = Decoration.line({
  attributes: {
    style: PROSE_SEPARATOR_LINE_STYLE,
    [PROSE_SEPARATOR_ATTRIBUTE]: "pending",
  },
});

/** 某一位置（任意行内偏移）是否落在折叠的分隔行上。 */
export function caretOnProseSeparator(state: EditorState, position: number): boolean {
  if (position < 0 || position > state.doc.length) {
    return false;
  }
  const line = state.doc.lineAt(position);
  if (isProseSeparatorLine(state, line.number)) {
    return true;
  }
  return pendingSeparatorLines(state).includes(line.from);
}

/**
 * 折叠装饰：只算**视口内**的空行（`visibleRanges`），在文档变化 / 视口滚动 / 模式切换 /
 * 解析覆盖度变化时重算。视口外的行不渲染，因此不必为长文档的每次键入遍历全部块。
 */
function buildSeparatorDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  if (state.field(editorModeField, false) === "source") {
    return Decoration.none;
  }
  const doc = state.doc;
  const pending = new Set(pendingSeparatorLines(state));
  const seen = new Set<number>();
  const ranges: ReturnType<Decoration["range"]>[] = [];
  const push = (position: number, decoration: Decoration): void => {
    if (seen.has(position)) {
      return;
    }
    seen.add(position);
    ranges.push(decoration.range(position));
  };
  for (const visible of view.visibleRanges) {
    const first = doc.lineAt(visible.from).number;
    const last = doc.lineAt(Math.max(visible.from, visible.to)).number;
    for (let number = first; number <= last; number += 1) {
      const line = doc.line(number);
      // 快速路径：非空行（绝大多数行）直接跳过，只有空行才做结构判定。
      if (!isBlankLineText(line.text)) {
        continue;
      }
      if (isProseSeparatorLine(state, number)) {
        // 结构分隔优先：它两侧都是正文段，装饰语义更明确（临时身份与之重合时按结构算）。
        push(line.from, STRUCTURAL_SEPARATOR_DECORATION);
      }
    }
  }
  for (const position of pending) {
    if (position < 0 || position > doc.length) {
      continue;
    }
    const line = doc.lineAt(position);
    if (line.from !== position || !isBlankLineText(line.text)) {
      continue;
    }
    if (!seen.has(position)) {
      push(position, PENDING_SEPARATOR_DECORATION);
    }
  }
  if (ranges.length === 0) {
    return Decoration.none;
  }
  return Decoration.set(
    ranges.toSorted((left, right) => left.from - right.from),
    true,
  );
}

class ProseSeparatorDecorationView {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = buildSeparatorDecorations(view);
  }

  update(update: ViewUpdate): void {
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    if (update.docChanged || update.viewportChanged || modeChanged) {
      this.decorations = buildSeparatorDecorations(update.view);
    }
  }
}

const separatorDecorationPlugin = ViewPlugin.fromClass(ProseSeparatorDecorationView, {
  decorations: (value) => value.decorations,
});

// ─────────────────────────────────────────────────────────────────────────────
// 折叠行不可落点：鼠标点击重定向 + 选区吸附
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 当前隐藏硬换行标记（正文段落或任务项）：复用两套投影的唯一范围识别，
 * 让横向/纵向导航与选区吸附使用同一可见边界口径。
 */
function hiddenHardBreakMarkerBefore(
  state: EditorState,
  position: number,
): { readonly from: number; readonly to: number } | null {
  return (
    proseHardBreakMarkerBefore(state, position) ??
    containerTaskHardBreakMarkerBefore(state, position)
  );
}

/** 选区导航的移动方向（文档位置增减，不是按键名）。 */
export type ProseNavigationDirection = "backward" | "forward";

/**
 * 位置是否落在**不可停靠的隐藏导航边界**上：折叠的自动段间分隔行，或隐藏硬换行标记与
 * 它的换行之间的那个「反斜杠之后、换行之前」位置。
 *
 * 两类边界都只在 WYSIWYG 显示层存在，源码模式一律不生效。判定复用各投影层已有的唯一口径
 * （`caretOnProseSeparator` 与 `hiddenHardBreakMarkerBefore`：正文段落及任务项硬换行），
 * 不按字符形状另猜一套。
 */
export function isHiddenProseNavigationPosition(state: EditorState, position: number): boolean {
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  if (position < 0 || position > state.doc.length) {
    return false;
  }
  if (caretOnProseSeparator(state, position)) {
    return true;
  }
  // `hiddenHardBreakMarkerBefore` 在位置前一个字符不是 `\` 时 O(1) 早退；只有被当作
  // 硬换行隐藏、且后面紧贴换行的那个位置才属于边界内部，反斜杠之前（2）与换行之后（4）都可停靠。
  return hiddenHardBreakMarkerBefore(state, position) !== null;
}

/** 便宜的前置过滤：只有空行或紧跟反斜杠的位置才可能命中隐藏边界。 */
function couldBeHiddenProseNavigationPosition(state: EditorState, position: number): boolean {
  if (position < 0 || position > state.doc.length) {
    return false;
  }
  if (position > 0 && state.sliceDoc(position - 1, position) === "\\") {
    return true;
  }
  return isBlankLineText(state.doc.lineAt(position).text);
}

/**
 * 把落在隐藏边界上的位置解析成移动方向上的有效停靠点。
 *
 * - 折叠的自动段间分隔只算**一个边界**：向后到上一行行末，向前到下一行行首；只按相邻行
 *   推进一层，因此用户手写的额外空行仍然可停靠，不会被一步跳过；
 * - 硬换行的隐藏反斜杠与它的 LF 是**同一个视觉边界**：向后回到反斜杠之前（上一行尾），
 *   向前越过 LF 到下一行首，绝不落在隐藏字节上。
 *
 * 连续隐藏时循环继续，直到落在可停靠位置。移动本身不修改文档。
 */
export function resolveProseNavigationLanding(
  state: EditorState,
  position: number,
  direction: ProseNavigationDirection,
): number {
  let current = position;
  // 防御异常文档结构导致的死循环：最多跨过全文档行数 + 1 个隐藏边界。
  const maxSteps = state.doc.lines + 1;
  for (let step = 0; step < maxSteps; step += 1) {
    const marker = hiddenHardBreakMarkerBefore(state, current);
    if (marker) {
      current =
        direction === "forward"
          ? Math.min(state.doc.length, marker.to + state.lineBreak.length)
          : marker.from;
      continue;
    }
    if (!caretOnProseSeparator(state, current)) {
      return current;
    }
    const line = state.doc.lineAt(current);
    if (direction === "forward") {
      if (line.number >= state.doc.lines) {
        return state.doc.length;
      }
      current = state.doc.line(line.number + 1).from;
    } else {
      if (line.number <= 1) {
        return 0;
      }
      current = state.doc.line(line.number - 1).to;
    }
  }
  return current;
}

/** 选区吸附选项。 */
export interface SnapSelectionOffProseSeparatorsOptions {
  /** 鼠标拖动中保持指针优先的旧行为，只对扩张端做原有吸附。 */
  readonly pointer?: boolean;
  /**
   * 是否解析隐藏硬换行边界（默认解析）。程序化把光标直接放到「反斜杠之后、换行之前」
   * 是硬换行既有命令（End / Delete 等）依赖的落点，非选择导航事务不在这里改写它。
   */
  readonly resolveHardBreak?: boolean;
}

/**
 * 光标吸附：落在隐藏边界上的**空光标**吸附到移动方向上的有效停靠点；非空选区按**实际移动
 * 方向与原 anchor/head** 解析落点，保留锚点，回缩到锚点时彻底折叠。
 *
 * - 空光标（`range.empty`）：一律吸附。优先按 `previous` 对应 range 的 head 增减判断实际方向，
 *   无 previous / head 未变时回退到 `bias`（向后 → 上一段末，向前 → 下一段首），避免
 *   「→ 落到折叠行又被弹回」；程序化 `setSelection` 等无方向路径默认取上方段末。
 * - 非空选区：只解析落在隐藏边界上的 **head**（anchor 永不移动）。方向取 `previous` 的
 *   head 到当前 head 的实际移动方向；解析结果等于 anchor 时返回空光标（彻底折叠），
 *   而不是停在 anchor 旁边的隐藏字节上。鼠标拖动（`pointer`）收缩方向保持旧语义，
 *   避免指针坐标与吸附事务互相拉扯。
 */
export function snapSelectionOffProseSeparators(
  state: EditorState,
  selection: EditorSelection = state.selection,
  bias: "above" | "below" = "above",
  previous?: EditorSelection,
  options?: SnapSelectionOffProseSeparatorsOptions,
): EditorSelection | null {
  if (state.field(editorModeField, false) === "source") {
    return null;
  }
  const ranges = selection.ranges;
  // 快路径：三个端点都不可能是隐藏边界时直接返回，避免每次选区变化都做结构判定。
  const candidates = ranges.flatMap((range) => [range.anchor, range.head]);
  if (!candidates.some((position) => couldBeHiddenProseNavigationPosition(state, position))) {
    return null;
  }
  const shouldResolve = (position: number): boolean => {
    if (caretOnProseSeparator(state, position)) {
      return true;
    }
    return (
      options?.resolveHardBreak !== false && hiddenHardBreakMarkerBefore(state, position) !== null
    );
  };
  const resolve = (position: number, direction: ProseNavigationDirection): number =>
    shouldResolve(position) ? resolveProseNavigationLanding(state, position, direction) : position;
  let changed = false;
  const next = ranges.map((range, index) => {
    const old = previous?.ranges[index];
    if (!range.empty) {
      if (!old || range.head === old.head) {
        return range;
      }
      const growing = Math.abs(range.head - range.anchor) > Math.abs(old.head - old.anchor);
      if (options?.pointer && !growing) {
        return range;
      }
      const direction: ProseNavigationDirection = range.head > old.head ? "forward" : "backward";
      const head = resolve(range.head, direction);
      if (head === range.head) {
        return range;
      }
      changed = true;
      if (head === range.anchor) {
        return EditorSelection.cursor(
          range.anchor,
          range.assoc,
          range.bidiLevel ?? undefined,
          range.goalColumn,
        );
      }
      return EditorSelection.range(
        range.anchor,
        head,
        range.goalColumn,
        range.bidiLevel ?? undefined,
        range.assoc,
      );
    }
    const direction: ProseNavigationDirection =
      old && old.empty && old.head !== range.head
        ? range.head > old.head
          ? "forward"
          : "backward"
        : bias === "below"
          ? "forward"
          : "backward";
    const head = resolve(range.head, direction);
    if (head === range.head) {
      return range;
    }
    changed = true;
    return EditorSelection.cursor(head, range.assoc, undefined, range.goalColumn);
  });
  return changed ? EditorSelection.create(next, selection.mainIndex) : null;
}

/**
 * 视图 dispatch 收口处的同步吸附：**文档未变**的选区事务（方向键 / PageUp·PageDown /
 * Shift+↑↓ / 鼠标点击 / 程序化 setSelection / 撤销重做恢复的选区）在提交前就把落在折叠行
 * 上的空选区重排到最近段边界。
 *
 * 文档变化的事务不在这里处理（需要新文档的语法树才能精确判定），由
 * `ProseSeparatorSelectionGuard` 在微任务里用最终状态补齐 —— 微任务先于下一个输入事件
 * 执行，所以键入 / 退格 / 粘贴永远发生在有效落点上。
 */
export const proseSeparatorSelectionFilter: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (transaction.docChanged || !transaction.selection) {
      return transaction;
    }
    const before = transaction.startState.selection.main.head;
    const after = transaction.newSelection.main.head;
    const bias = after > before ? "below" : "above";
    const fixed = snapSelectionOffProseSeparators(
      transaction.startState,
      transaction.newSelection,
      bias,
      transaction.startState.selection,
      {
        pointer: transaction.isUserEvent("select.pointer"),
        // 硬换行内部位置由专用左右键导航命令解析；程序化 setSelection / End 等既有落点不改写。
        resolveHardBreak: false,
      },
    );
    if (!fixed) {
      return transaction;
    }
    // 重建事务时把原事务的注解**全量**带过去（`Transaction` 的公开 API 只能按类型查）。
    const annotations =
      (
        transaction as unknown as {
          readonly annotations?: readonly Annotation<unknown>[];
        }
      ).annotations ?? [];
    return {
      selection: fixed,
      effects: transaction.effects,
      annotations: [...annotations],
      scrollIntoView: transaction.scrollIntoView,
    };
  },
);

/**
 * 正在按下鼠标的视图：拖动过程中 CM 会按指针位置不断重置选区，此时**不能**由微任务吸附
 * （会被指针立刻改回去，形成 dispatch 自激）。改为 mouseup 之后再吸附一次。
 */
const pointerDownViews = new WeakSet<EditorView>();

function eventDocument(view: EditorView): Document | null {
  return view.dom.ownerDocument ?? null;
}

/** 折叠行上的鼠标按下：重定向到最近段边界并阻止默认落点（含双击 / 三击）。 */
class ProseSeparatorClickBridge {
  readonly #view: EditorView;
  readonly #listener: (event: MouseEvent) => void;

  constructor(view: EditorView) {
    this.#view = view;
    this.#listener = (event) => this.#handle(event);
    // capture 阶段：抢在 CodeMirror 自己的 mousedown（bubble）之前，
    // 拖拽 / 双击 / 三击都不会以折叠行为锚点。
    view.contentDOM.addEventListener("mousedown", this.#listener, { capture: true });
  }

  destroy(): void {
    this.#view.contentDOM.removeEventListener("mousedown", this.#listener, { capture: true });
  }

  #handle(event: MouseEvent): void {
    const view = this.#view;
    if (event.button !== 0) {
      return;
    }
    pointerDownViews.add(view);
    if (view.state.field(editorModeField, false) === "source") {
      return;
    }
    const element = (event.target as Element | null)?.closest?.(".cm-line") ?? null;
    if (!element?.hasAttribute(PROSE_SEPARATOR_ATTRIBUTE)) {
      return;
    }
    const rect = element.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom) {
      return;
    }
    const lineFrom = this.#lineStart(element, rect);
    if (lineFrom === null) {
      return;
    }
    const position = proseSeparatorTarget(
      view.state,
      lineFrom,
      event.clientY < rect.top + rect.height / 2 ? "above" : "below",
    );
    event.preventDefault();
    event.stopPropagation();
    const { state } = view;
    const main = state.selection.main;
    const range = event.shiftKey
      ? EditorSelection.range(main.anchor, position, main.goalColumn)
      : EditorSelection.cursor(position);
    const ranges = state.selection.ranges.slice();
    ranges[state.selection.mainIndex] = range;
    view.dispatch(
      state.update({
        selection: EditorSelection.create(ranges, state.selection.mainIndex),
        annotations: Transaction.addToHistory.of(false),
        userEvent: "select.pointer",
        scrollIntoView: true,
      }),
    );
    view.focus();
  }

  /** 折叠行的行首位置：优先用 DOM 位置换算，失败时退回坐标命中。 */
  #lineStart(element: Element, rect: DOMRect): number | null {
    const { state } = this.#view;
    try {
      const position = this.#view.posAtDOM(element, 0);
      const line = state.doc.lineAt(position);
      if (caretOnProseSeparator(state, line.from)) {
        return line.from;
      }
    } catch {
      // 落在视图外 / 特殊节点：退回坐标换算。
    }
    const position = this.#view.posAtCoords({ x: rect.left + 1, y: rect.top + 1 });
    if (position === null) {
      return null;
    }
    const line = state.doc.lineAt(position);
    return caretOnProseSeparator(state, line.from) ? line.from : null;
  }
}

const separatorClickPlugin = ViewPlugin.fromClass(ProseSeparatorClickBridge);

/**
 * 选区兜底吸附：每次选区变化 / 文档变化后（微任务里）检查一次，把落在折叠行上的落点
 * 吸附到最近段边界。微任务在下一个输入事件之前执行，因此键入 / 退格 / 粘贴永远在吸附后
 * 的有效落点上发生，不会改动段落结构。
 */
class ProseSeparatorSelectionGuard {
  readonly #view: EditorView;
  readonly #onMouseUp: () => void;
  #scheduled = false;
  #destroyed = false;

  constructor(view: EditorView) {
    this.#view = view;
    this.#onMouseUp = () => {
      pointerDownViews.delete(view);
      this.#schedule();
    };
    eventDocument(view)?.addEventListener("mouseup", this.#onMouseUp, true);
    this.#schedule();
  }

  update(update: ViewUpdate): void {
    if (update.selectionSet || update.docChanged) {
      this.#schedule();
    }
  }

  destroy(): void {
    this.#destroyed = true;
    eventDocument(this.#view)?.removeEventListener("mouseup", this.#onMouseUp, true);
  }

  #schedule(): void {
    if (this.#scheduled || this.#destroyed) {
      return;
    }
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#destroyed) {
        return;
      }
      // 拖动中：落点由指针决定，等 mouseup 后再吸附（否则 dispatch 会被指针立刻改回）。
      if (pointerDownViews.has(this.#view)) {
        return;
      }
      const state = this.#view.state;
      const fixed = snapSelectionOffProseSeparators(state, state.selection, "above", undefined, {
        resolveHardBreak: false,
      });
      if (!fixed) {
        return;
      }
      this.#view.dispatch(
        state.update({
          selection: fixed,
          annotations: Transaction.addToHistory.of(false),
          userEvent: "select",
        }),
      );
    });
  }
}

const separatorSelectionGuard = ViewPlugin.fromClass(ProseSeparatorSelectionGuard);

// ─────────────────────────────────────────────────────────────────────────────
// 横向导航：左右键 / Shift+左右键跨过折叠分隔与隐藏硬换行边界
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 左右键 / Shift+左右键跨过隐藏导航边界。
 *
 * 复用 CodeMirror 原生的 `view.moveByChar` 计算结果（含软折行、双向文本、原子范围与像素
 * 关联），只在**落点明确命中隐藏边界**时接管：把落点按实际移动方向解析到可见停靠点，
 * 保留 Shift 选区的 anchor；解析结果回到 anchor 时直接折叠成光标。没有命中隐藏边界时
 * 返回 `false`，交回 defaultKeymap 的原生命令，普通字符移动 / 折行 / 多光标语义不变。
 */
function moveHorizontallyAcrossHiddenBoundaries(
  view: EditorView,
  right: boolean,
  extend: boolean,
): boolean {
  const state = view.state;
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  const selection = state.selection;
  // 与 @codemirror/commands 的 cursorCharLeft/Right 使用同一视觉方向口径。
  const ltr = view.textDirectionAt(selection.main.head) === Direction.LTR;
  const forward = right ? ltr : !ltr;
  const direction: ProseNavigationDirection = forward ? "forward" : "backward";
  let changed = false;
  const next = selection.ranges.map((range) => {
    const candidate =
      !extend && !range.empty
        ? EditorSelection.cursor(forward ? range.to : range.from)
        : extend
          ? (() => {
              const moved = view.moveByChar(range, forward);
              return EditorSelection.range(
                range.anchor,
                moved.head,
                moved.goalColumn,
                moved.bidiLevel ?? undefined,
                moved.assoc,
              );
            })()
          : view.moveByChar(range, forward);
    if (!isHiddenProseNavigationPosition(state, candidate.head)) {
      return candidate;
    }
    const head = resolveProseNavigationLanding(state, candidate.head, direction);
    if (head === candidate.head) {
      return candidate;
    }
    changed = true;
    if (extend && head === range.anchor) {
      return EditorSelection.cursor(
        range.anchor,
        candidate.assoc,
        candidate.bidiLevel ?? undefined,
        candidate.goalColumn,
      );
    }
    if (extend) {
      return EditorSelection.range(
        range.anchor,
        head,
        candidate.goalColumn,
        candidate.bidiLevel ?? undefined,
        candidate.assoc,
      );
    }
    return EditorSelection.cursor(head, candidate.assoc, undefined, candidate.goalColumn);
  });
  if (!changed) {
    return false;
  }
  view.dispatch(
    state.update({
      selection: EditorSelection.create(next, selection.mainIndex),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
      scrollIntoView: true,
    }),
  );
  return true;
}

const horizontalCommand =
  (right: boolean, extend = false): Command =>
  (view) =>
    moveHorizontallyAcrossHiddenBoundaries(view, right, extend);

// ─────────────────────────────────────────────────────────────────────────────
// 纵向导航：跨过分隔行，保持原生像素目标列
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 上下键 / Shift+上下键跨过隐藏边界：只改**落点行**，列一律沿用 CodeMirror
 * `view.moveVertically` 的连续原生结果（像素 `goalColumn` + `assoc` + 软折行断点）。
 *
 * 为什么不能自己算列：`goalColumn` 是「光标与 contentDOM 左边缘的**像素**距离」，与源码
 * 字符列是两个单位。把像素列与字符长度混用，宽字符段（M）接窄字符段（i）时无法落在同一条
 * 视觉竖线上，反向按键也回不到原字符位。连续的原生移动天然保留目标列。
 *
 * 只干预**明确命中**隐藏边界的移动：原生命令没有落在隐藏行上时返回 `false`，交回原生
 * （含软折行内部的上下移动、手写可停靠空行、块自身落点）。**整行折叠的分隔行**才继续用
 * 原生 `moveVertically` 跨过；**可见短行的隐藏硬换行标记**只把落点归一到该行反斜杠之前
 * （`marker.from`）并立即停止，不论向上还是向下都不再多跨一行。Shift 扩选保留 anchor，
 * 落点回到 anchor 时直接折叠成光标；不回退到「额外移动一步」伪造结果。
 */
function cursorBeforeHardBreakMarker(
  marker: { readonly from: number },
  stepped: SelectionRange,
): SelectionRange {
  return EditorSelection.cursor(
    marker.from,
    stepped.assoc,
    stepped.bidiLevel ?? undefined,
    stepped.goalColumn,
  );
}

function moveVerticallyAcrossSeparators(
  view: EditorView,
  forward: boolean,
  extend: boolean,
): boolean {
  const state = view.state;
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  const selection = state.selection;
  if (selection.ranges.length !== 1) {
    return false;
  }
  const range: SelectionRange = selection.main;
  // 普通 ↑/↓ 在非空选区上按原生语义折叠到选区边缘（由 defaultKeymap 处理）。
  if (!extend && !range.empty) {
    return false;
  }
  const stepped = view.moveVertically(range, forward);
  if (stepped.head === range.head) {
    return false;
  }
  // 原生纵向步进落在可见行的隐藏硬换行标记内部（反斜杠之后、LF 之前）：无论向上还是向下，
  // 都直接落到该行反斜杠之前（marker.from）并停止，绝不把这一行当成折叠行继续跨过去。
  const steppedMarker = hiddenHardBreakMarkerBefore(state, stepped.head);
  let landing: SelectionRange;
  if (steppedMarker) {
    landing = cursorBeforeHardBreakMarker(steppedMarker, stepped);
  } else if (caretOnProseSeparator(state, stepped.head)) {
    // 只有确实落在整行折叠的分隔行上才继续原生 moveVertically；遇到短行隐藏标记立刻停靠。
    landing = stepped;
    while (caretOnProseSeparator(state, landing.head)) {
      const next = view.moveVertically(landing, forward);
      if (next.head === landing.head) {
        // 同方向已无可停靠行：交回原生，由选区守卫兜底吸附。
        return false;
      }
      const nextMarker = hiddenHardBreakMarkerBefore(state, next.head);
      if (nextMarker) {
        landing = cursorBeforeHardBreakMarker(nextMarker, next);
        break;
      }
      landing = next;
    }
  } else {
    return false;
  }
  const resolved = extend
    ? landing.head === range.anchor
      ? EditorSelection.cursor(range.anchor, landing.assoc, undefined, landing.goalColumn)
      : EditorSelection.range(
          range.anchor,
          landing.head,
          landing.goalColumn,
          landing.bidiLevel ?? undefined,
          landing.assoc,
        )
    : landing;
  view.dispatch(
    state.update({
      selection: EditorSelection.create([resolved], selection.mainIndex),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
      scrollIntoView: true,
    }),
  );
  return true;
}

const verticalCommand =
  (forward: boolean, extend = false): Command =>
  (view) =>
    moveVerticallyAcrossSeparators(view, forward, extend);

export const proseSeparatorKeymap = Prec.highest(
  keymap.of([
    { key: "ArrowLeft", run: horizontalCommand(false) },
    { key: "ArrowRight", run: horizontalCommand(true) },
    { key: "Shift-ArrowLeft", run: horizontalCommand(false, true) },
    { key: "Shift-ArrowRight", run: horizontalCommand(true, true) },
    { key: "ArrowUp", run: verticalCommand(false) },
    { key: "ArrowDown", run: verticalCommand(true) },
    { key: "Shift-ArrowUp", run: verticalCommand(false, true) },
    { key: "Shift-ArrowDown", run: verticalCommand(true, true) },
  ]),
);

/** 段距折叠 + 折叠行不可停靠（导航 / 鼠标 / 选区吸附）的完整扩展。 */
export const proseSeparatorExtension: Extension = [
  separatorDecorationPlugin,
  proseSeparatorSelectionFilter,
  separatorClickPlugin,
  separatorSelectionGuard,
  proseSeparatorKeymap,
];
