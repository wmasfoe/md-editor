/**
 * @file cell-history.ts
 * @description 表格单元格（contenteditable）的**单一**按单元格撤销 / 重做历史。
 *
 * ## 为什么需要统一历史
 *
 * 单元格内的编辑混合了两类来源：
 *
 * - 浏览器原生输入（键入、退格、删除、粘贴、IME 组合）；
 * - 我们自己的 DOM 操作（Shift+Enter 插入 `<br>`）。
 *
 * 实测（Chromium 149 / WebKit 26.5）：浏览器原生撤销历史**不**覆盖手动插入的
 * `<br>`；此前只记录换行的私有历史又抢在原生输入历史之前执行，导致
 * “输入甲、Shift+Enter、输入乙，Cmd+Z” 先删换行拼成 `甲乙` 而不是先撤 `乙`。
 * 两套并行历史的时间顺序无法对齐，还会持有失效 DOM 节点引用。
 *
 * 因此这里维护**一份**以逻辑内容为准的历史：
 *
 * - 快照 = 逻辑内容（`readCellEditorContent`，复用保留原标签写法 / 转义的序列化）
 *   + 视觉坐标下的光标 / 选区位置（不保存 DOM 节点引用，DOM 重建后仍可还原）；
 * - 通过 `beforeinput` / `input` 捕捉输入并归类：相邻普通输入合并为一步，
 *   IME 组合上屏算一步，换行插入 / 删除换行 / 选区替换各有独立撤销边界；
 * - 程序化的换行插入经 `applyCellHistoryEdit` 进入同一栈（独立边界）；
 * - 直接接管单元格内的 Cmd/Ctrl+Z 与重做键，不再放行原生撤销，避免双历史重复执行；
 * - 每个 editor 元素一份（WeakMap），限制长度；失焦 / 外部重写 / 跨格时重置，
 *   不跨单元格或文档误操作。
 */
import {
  readCellEditorContent,
  readCellVisualSelection,
  setCellEditorContent,
  writeCellVisualSelection,
} from "./cell-dom.ts";
import { findLineBreakSegments } from "./line-break-tags.ts";

const NODE_ELEMENT = 1;
const MAX_HISTORY_ENTRIES = 50;

/** 一次编辑步骤的类别；决定是否与上一步合并。 */
export type CellEditKind =
  | "initial"
  | "insertText"
  | "deleteContentBackward"
  | "deleteContentForward"
  | "break"
  | "breakDelete"
  | "composition"
  | "paste"
  | "replace"
  | "other";

interface CellSnapshot {
  readonly content: string;
  /** 视觉坐标（文本逐字符计 1，语义 `<br>` 计 1，行盒填充不计）。 */
  anchor: number;
  head: number;
  kind: CellEditKind;
}

interface PendingInput {
  readonly inputType: string;
  readonly selection: { readonly anchor: number; readonly head: number } | null;
  readonly collapsed: boolean;
}

interface CellHistoryState {
  entries: CellSnapshot[];
  index: number;
  pendingInput: PendingInput | null;
  composing: boolean;
  pendingComposition: boolean;
  compositionBase: { readonly anchor: number; readonly head: number } | null;
}

/**
 * 单元格编辑器元素 → 撤销/组字状态。
 *
 * §6.1 例外（已登记）：弱键生命周期元数据。`TableGridWidget` 是 DOM 的 owner，但撤销栈
 * 必须跟着被销毁的编辑器元素一起消失，用 WeakMap 才能保证回收；若强行塞进 widget 实例，
 * 已脱离文档的单元格会把状态泄漏到下一次渲染。重置条件：元素被回收即整条记录消失
 * （`historyByEditor.delete` 在提交/销毁路径显式清理）；弱引用回收由引擎保证；
 * 本模块只读写该侧表，不持有 DOM 本身，也不跨模块暴露。文档隔离：不与任何文档级索引共享。
 */
const historyByEditor = new WeakMap<HTMLElement, CellHistoryState>();

/** 可合并的普通输入类别（连续键入 / 连续同向删除）。 */
function isMergeableKind(kind: CellEditKind): boolean {
  return (
    kind === "insertText" || kind === "deleteContentBackward" || kind === "deleteContentForward"
  );
}

function countBreaks(content: string): number {
  let count = 0;
  for (const segment of findLineBreakSegments(content)) {
    if (segment.kind === "break") {
      count += 1;
    }
  }
  return count;
}

/** 浏览器可能合成的非 `<br>` 元素（块级结构）会干扰视觉坐标，先规范化。 */
function hasUnsupportedElement(editor: HTMLElement): boolean {
  for (const child of editor.childNodes) {
    if (child.nodeType !== NODE_ELEMENT) {
      continue;
    }
    const tag = (child as HTMLElement).tagName?.toUpperCase?.() ?? "";
    if (tag !== "BR") {
      return true;
    }
  }
  return false;
}

function normalizeEditorForHistory(editor: HTMLElement): void {
  if (!hasUnsupportedElement(editor)) {
    return;
  }
  // 先在块级 DOM 上按同一视觉行语义记录选区，再改写成规范的文本 + <br> DOM，
  // 最后按视觉坐标还原光标/选区：不跳光标、不吞行、不丢文字。
  const selection = readCellVisualSelection(editor);
  const content = readCellEditorContent(editor);
  setCellEditorContent(editor, content);
  if (selection && writeCellVisualSelection(editor, selection.anchor, selection.head)) {
    return;
  }
  let length = 0;
  for (const segment of findLineBreakSegments(content)) {
    length += segment.kind === "break" ? 1 : segment.text.length;
  }
  writeCellVisualSelection(editor, length, length);
}

function readSelectionOrFallback(editor: HTMLElement): { anchor: number; head: number } {
  const selection = readCellVisualSelection(editor);
  if (selection) {
    return { anchor: selection.anchor, head: selection.head };
  }
  let length = 0;
  for (const segment of findLineBreakSegments(readCellEditorContent(editor))) {
    length += segment.kind === "break" ? 1 : segment.text.length;
  }
  return { anchor: length, head: length };
}

function ensureCellHistory(editor: HTMLElement): CellHistoryState {
  let state = historyByEditor.get(editor);
  if (state) {
    return state;
  }
  const content = readCellEditorContent(editor);
  const selection = readSelectionOrFallback(editor);
  state = {
    entries: [{ content, anchor: selection.anchor, head: selection.head, kind: "initial" }],
    index: 0,
    pendingInput: null,
    composing: false,
    pendingComposition: false,
    compositionBase: null,
  };
  historyByEditor.set(editor, state);
  return state;
}

/** 进入某单元格编辑时预先建立基准快照（首次编辑前的逻辑内容与选区）。 */
export function prepareCellHistory(editor: HTMLElement): void {
  ensureCellHistory(editor);
}

/** 丢弃某个单元格的历史（失焦提交 / 外部重写内容时调用）。 */
export function resetCellHistory(editor: HTMLElement): void {
  historyByEditor.delete(editor);
}

function trimHistory(state: CellHistoryState): void {
  while (state.entries.length > MAX_HISTORY_ENTRIES) {
    state.entries.shift();
    state.index = Math.max(0, state.index - 1);
  }
}

function pushIndependentEntry(
  state: CellHistoryState,
  content: string,
  selection: { readonly anchor: number; readonly head: number },
  kind: CellEditKind,
  preSelection: { readonly anchor: number; readonly head: number } | null,
): void {
  const current = state.entries[state.index];
  if (current && preSelection) {
    // 撤销应回到这次编辑发生前光标所在位置。
    current.anchor = preSelection.anchor;
    current.head = preSelection.head;
  }
  state.entries.length = state.index + 1;
  state.entries.push({ content, anchor: selection.anchor, head: selection.head, kind });
  state.index = state.entries.length - 1;
  trimHistory(state);
}

/** 把一次 DOM 修改快照记入历史（自动判断是否与上一步合并）。 */
function recordEdit(
  editor: HTMLElement,
  nextContent: string,
  kind: CellEditKind,
  options: {
    readonly preSelection: { readonly anchor: number; readonly head: number } | null;
    readonly collapsed: boolean;
  },
): void {
  const state = ensureCellHistory(editor);
  const current = state.entries[state.index];
  if (!current) {
    return;
  }
  if (nextContent === current.content) {
    return;
  }
  const postSelection = readSelectionOrFallback(editor);
  // 只有 collapsed 的普通连续键入 / 同向删除才允许合并，且选区未移动。
  const canMerge =
    isMergeableKind(kind) &&
    options.collapsed &&
    current.kind === kind &&
    options.preSelection !== null &&
    options.preSelection.anchor === current.anchor &&
    options.preSelection.head === current.head;
  if (canMerge) {
    const merged: CellSnapshot = {
      content: nextContent,
      anchor: postSelection.anchor,
      head: postSelection.head,
      kind,
    };
    state.entries[state.index] = merged;
    state.entries.length = state.index + 1;
    return;
  }
  pushIndependentEntry(state, nextContent, postSelection, kind, options.preSelection);
}

/**
 * 包装一次程序化 DOM 编辑（如 Shift+Enter 插行），作为**独立**撤销边界进入同一历史。
 * `mutate` 应返回是否实际修改了 DOM。
 */
export function applyCellHistoryEdit(
  editor: HTMLElement,
  kind: CellEditKind,
  mutate: () => boolean,
): boolean {
  const state = ensureCellHistory(editor);
  const preContent = readCellEditorContent(editor);
  const preSelection = readSelectionOrFallback(editor);
  const result = mutate();
  state.pendingInput = null;
  if (!result) {
    return result;
  }
  const nextContent = readCellEditorContent(editor);
  if (nextContent === preContent) {
    return result;
  }
  const postSelection = readSelectionOrFallback(editor);
  pushIndependentEntry(state, nextContent, postSelection, kind, preSelection);
  return result;
}

function restoreSnapshot(editor: HTMLElement, snapshot: CellSnapshot): void {
  setCellEditorContent(editor, snapshot.content);
  if (!writeCellVisualSelection(editor, snapshot.anchor, snapshot.head)) {
    const fallback = readSelectionOrFallback(editor);
    void fallback;
  }
}

/** 单元格内撤销一步；无历史或已在最早状态时返回 false。 */
export function undoCellHistory(editor: HTMLElement): boolean {
  const state = historyByEditor.get(editor);
  if (!state || state.index <= 0) {
    return false;
  }
  state.index -= 1;
  state.pendingInput = null;
  state.pendingComposition = false;
  state.composing = false;
  restoreSnapshot(editor, state.entries[state.index]!);
  return true;
}

/** 单元格内重做一步；无可重做状态时返回 false。 */
export function redoCellHistory(editor: HTMLElement): boolean {
  const state = historyByEditor.get(editor);
  if (!state || state.index >= state.entries.length - 1) {
    return false;
  }
  state.index += 1;
  state.pendingInput = null;
  state.pendingComposition = false;
  state.composing = false;
  restoreSnapshot(editor, state.entries[state.index]!);
  return true;
}

function editorFromEvent(event: Event): HTMLElement | null {
  const target = event.target as Element | null;
  if (!target || typeof target.closest !== "function") {
    return null;
  }
  return target.closest<HTMLElement>(".cm-md-table-widget__cell-editor");
}

function classifyInput(
  inputType: string,
  previousContent: string,
  nextContent: string,
): CellEditKind {
  const previousBreaks = countBreaks(previousContent);
  const nextBreaks = countBreaks(nextContent);
  if (nextBreaks < previousBreaks) {
    return "breakDelete";
  }
  if (nextBreaks > previousBreaks) {
    return "break";
  }
  if (inputType === "insertText" || inputType === "insertReplacementText") {
    return "insertText";
  }
  if (inputType === "deleteContentBackward" || inputType === "deleteWordBackward") {
    return "deleteContentBackward";
  }
  if (inputType === "deleteContentForward" || inputType === "deleteWordForward") {
    return "deleteContentForward";
  }
  if (inputType.startsWith("insertFromPaste") || inputType.startsWith("insertFromDrop")) {
    return "paste";
  }
  if (inputType.startsWith("deleteByCut") || inputType.startsWith("deleteByDrag")) {
    return "breakDelete";
  }
  return "other";
}

/** `beforeinput`：记录输入前的选区与 inputType，供 `input` 归类 / 合并判断。 */
export function handleCellBeforeInput(event: Event): void {
  const editor = editorFromEvent(event);
  if (!editor) {
    return;
  }
  const inputEvent = event as InputEvent;
  const inputType = inputEvent.inputType ?? "";
  const state = ensureCellHistory(editor);
  if (
    state.composing ||
    inputEvent.isComposing ||
    inputType.startsWith("insertComposition") ||
    inputType === "deleteCompositionText"
  ) {
    state.pendingInput = null;
    return;
  }
  const selection = readSelectionOrFallback(editor);
  state.pendingInput = {
    inputType,
    selection,
    collapsed: selection.anchor === selection.head,
  };
}

/** `input`：把本次 DOM 变更记入统一历史（组合输入期间延后到上屏事件）。 */
export function handleCellInput(event: Event): void {
  const editor = editorFromEvent(event);
  if (!editor) {
    return;
  }
  const inputEvent = event as InputEvent;
  const inputType = inputEvent.inputType ?? "";
  const state = historyByEditor.get(editor);
  if (!state) {
    // 没有在 beforeinput 初始化过（例如合成事件）：确保有基础快照后再记录。
    ensureCellHistory(editor);
  }
  const activeState = historyByEditor.get(editor);
  if (!activeState) {
    return;
  }
  if (
    activeState.composing ||
    inputEvent.isComposing ||
    inputType === "insertCompositionText" ||
    inputType === "deleteCompositionText"
  ) {
    return;
  }
  if (activeState.pendingComposition) {
    activeState.pendingComposition = false;
    finalizeComposition(editor, activeState);
    return;
  }
  normalizeEditorForHistory(editor);
  const pending = activeState.pendingInput;
  activeState.pendingInput = null;
  const current = activeState.entries[activeState.index];
  if (!current) {
    return;
  }
  const nextContent = readCellEditorContent(editor);
  const collapsed = pending ? pending.collapsed : true;
  let kind = classifyInput(inputType, current.content, nextContent);
  if (
    !collapsed &&
    (kind === "insertText" || kind === "deleteContentBackward" || kind === "deleteContentForward")
  ) {
    // 选区替换是独立撤销边界，不与相邻普通输入合并。
    kind = "replace";
  }
  const preSelection = pending?.selection ?? null;
  recordEdit(editor, nextContent, kind, { preSelection, collapsed });
}

/** 组合输入开始：挂起普通记录，按一次上屏处理。 */
export function handleCellCompositionStart(event: Event): void {
  const editor = editorFromEvent(event);
  if (!editor) {
    return;
  }
  const state = ensureCellHistory(editor);
  state.composing = true;
  state.pendingInput = null;
  state.pendingComposition = false;
  state.compositionBase = readSelectionOrFallback(editor);
}

/** 组合输入结束：合并后续可能到来的提交 input，按一次 `composition` 步骤记录。 */
export function handleCellCompositionEnd(event: Event): void {
  const editor = editorFromEvent(event);
  if (!editor) {
    return;
  }
  const state = historyByEditor.get(editor);
  if (!state) {
    return;
  }
  state.composing = false;
  state.pendingComposition = true;
  const expected = state;
  queueMicrotask(() => {
    if (historyByEditor.get(editor) !== expected || !expected.pendingComposition) {
      return;
    }
    expected.pendingComposition = false;
    finalizeComposition(editor, expected);
  });
}

function finalizeComposition(editor: HTMLElement, state: CellHistoryState): void {
  if (historyByEditor.get(editor) !== state) {
    return;
  }
  normalizeEditorForHistory(editor);
  const current = state.entries[state.index];
  if (!current) {
    return;
  }
  const nextContent = readCellEditorContent(editor);
  if (nextContent === current.content) {
    return;
  }
  // 组合上屏是独立边界，不与相邻键入合并。
  const preSelection = state.compositionBase ?? {
    anchor: current.anchor,
    head: current.head,
  };
  state.compositionBase = null;
  recordEdit(editor, nextContent, "composition", {
    preSelection,
    collapsed: false,
  });
}

const beforeInputListener: EventListener = (event) => handleCellBeforeInput(event);
const inputListener: EventListener = (event) => handleCellInput(event);
const compositionStartListener: EventListener = (event) => handleCellCompositionStart(event);
const compositionEndListener: EventListener = (event) => handleCellCompositionEnd(event);

/** 给表格 wrapper 接入单元格历史事件监听；返回解绑函数（destroy 必须调用）。 */
export function attachCellHistoryListeners(wrapper: HTMLElement): () => void {
  wrapper.addEventListener("beforeinput", beforeInputListener);
  wrapper.addEventListener("input", inputListener);
  wrapper.addEventListener("compositionstart", compositionStartListener);
  wrapper.addEventListener("compositionend", compositionEndListener);
  return () => {
    wrapper.removeEventListener("beforeinput", beforeInputListener);
    wrapper.removeEventListener("input", inputListener);
    wrapper.removeEventListener("compositionstart", compositionStartListener);
    wrapper.removeEventListener("compositionend", compositionEndListener);
  };
}

/**
 * 处理单元格内的撤销/重做快捷键（Cmd/Ctrl+Z、Cmd/Ctrl+Shift+Z、Ctrl+Y）。
 *
 * 返回 true 表示这是撤销/重做快捷键且已由本模块消费（或组合期应放行浏览器），
 * 调用方应立即返回；返回 false 表示未消费（不是撤销/重做键，或本地历史无步可走）。
 *
 * 返回 true 表示本地历史已消费该撤销/重做（阻止冒泡与默认行为）；返回 false 除了
 * “不是撤销/重做键”，也可能表示“是撤销/重做键但本地历史无步可走”——调用方需转交
 * CM6 文档历史（例如矩形粘贴后焦点仍在单元格内，一次撤销要撤掉整次粘贴事务）。
 */
export function handleCellHistoryKeydown(
  event: KeyboardEvent,
  editor: HTMLElement,
  composing: boolean,
): boolean {
  const modKey = event.metaKey || event.ctrlKey;
  const key = event.key;
  if (!modKey || (key !== "z" && key !== "Z" && key !== "y" && key !== "Y")) {
    return false;
  }
  if (composing) {
    return true;
  }
  const redoIntent = key === "y" || key === "Y" || event.shiftKey;
  const applied = redoIntent ? redoCellHistory(editor) : undoCellHistory(editor);
  if (!applied) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  return true;
}
