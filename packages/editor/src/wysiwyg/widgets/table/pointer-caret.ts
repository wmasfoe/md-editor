/**
 * @file pointer-caret.ts
 * @description 表格单元格指针激活：格式显示态按屏幕落点映射回源码偏移、显式放置光标，
 * 并抑制同一手势的兼容鼠标事件覆盖落点；鼠标/笔保持格内拖选，触屏保留自然滚动，键盘不变。
 *
 * 为什么不能只切 DOM 再让浏览器默认落点：
 * 格式显示态隐藏了 Markdown 定界符（`**` / `` ` `` / `[](...)`），切换成源码 DOM 后
 * 同一屏幕坐标对应的是**不同布局**下的字符，浏览器默认命中会把光标放到错误位置；
 * 因此在替换 DOM 前先用格式 DOM 的节点→源码映射算出精确偏移，再显式放置。
 */
import {
  activateCellEditor,
  getCellEditorDisplayMode,
  placeCellEditorCaretAtSourceOffset,
} from "./dom.ts";
import { caretPositionAtPoint, mapCellFormattedPointToSource } from "./inline-content.ts";

/** 上一次进行中的单元格内拖选清理函数（新 pointerdown 到来时先解绑，避免监听器泄漏）。 */
let activeDragCleanup: (() => void) | null = null;

/**
 * 指针按下时的单元格编辑准备：
 * - 源码态：沿用既有焦点行为；
 * - 格式显示态：先按当前屏幕落点映射精确源码偏移，再切回源码并显式放置光标；
 *   主指针（鼠标/笔/首次触屏 tap）成功后取消本次可取消的 pointerdown 默认动作：
 *   按 W3C Pointer Events 3 §11 这抑制同一手势随后合成的兼容 mousedown/mouseup 命中，
 *   不覆盖已映射的落点；§8 说明该取消不关闭滚动/缩放（由 touch-action 决定）。
 *   鼠标/笔继续自管格内拖选；触屏不做自定义拖选，返回以保留原生手势。
 *   非主键保留原生行为；按钮/手柄/菜单/缩放抓手由上层排除，不进入本函数。
 *   已经处于源码态的单元格直接提前返回，不拦截任何原生触屏/鼠标/键盘行为。
 */
export function prepareCellEditorForPointer(event: Event): void {
  const target = event.target;
  if (!target || (typeof Element !== "undefined" && !(target instanceof Element))) {
    return;
  }
  const element = target as Element;
  if (element.closest?.(".cm-md-table-widget__resize-grip")) {
    return;
  }
  const editor =
    element.closest?.<HTMLElement>(".cm-md-table-widget__cell-editor") ??
    element
      .closest?.<HTMLElement>(".cm-md-table-widget__cell")
      ?.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
  if (!editor) {
    return;
  }
  if (getCellEditorDisplayMode(editor) !== "formatted") {
    if (target !== editor) {
      editor.focus();
    }
    return;
  }
  const pointer = event as Partial<PointerEvent>;
  const clientX = typeof pointer.clientX === "number" ? pointer.clientX : Number.NaN;
  const clientY = typeof pointer.clientY === "number" ? pointer.clientY : Number.NaN;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    activateCellEditor(editor);
    if (target !== editor) {
      editor.focus();
    }
    return;
  }
  const sourceOffset = mapCellFormattedPointToSource(editor, clientX, clientY);
  if (sourceOffset === null) {
    activateCellEditor(editor);
    if (target !== editor) {
      editor.focus();
    }
    return;
  }
  const pointerType = pointer.pointerType ?? "mouse";
  const button = pointer.button ?? 0;
  const primary = pointer.isPrimary !== false && button === 0;
  activateCellEditor(editor);
  editor.focus();
  placeCellEditorCaretAtSourceOffset(editor, sourceOffset);
  if (!primary) {
    return;
  }
  // 取消本次可取消的 pointerdown 默认动作：
  // - 鼠标/笔：避免原生 mousedown 命中覆盖显式映射落点（拖选改为本模块接管）；
  // - 触屏：抑制同一手势后续合成的兼容 mousedown/mouseup 把落点覆盖回旧命中
  //   （W3C Pointer Events 3 §11）；不阻止滚动/缩放（§8，取决于 touch-action）。
  event.preventDefault();
  if (pointerType === "touch") {
    // 触屏不做自定义拖选，保留原生手势与选择行为。
    return;
  }
  beginInCellDragSelection(editor, pointer.pointerId);
}

/**
 * 单元格内拖选：锚点保持在显式放置的映射落点，移动期间用源码 DOM 的实时命中位置扩选。
 * 指针移出本单元格时不干预（交回既有跨格拖选逻辑清除原生选区）。
 */
function beginInCellDragSelection(editor: HTMLElement, pointerId: number | undefined): void {
  activeDragCleanup?.();
  const document = editor.ownerDocument;
  const cell = editor.closest(".cm-md-table-widget__cell");
  const onMove = (moveEvent: Event): void => {
    const move = moveEvent as Partial<PointerEvent>;
    if (pointerId !== undefined && move.pointerId !== undefined && move.pointerId !== pointerId) {
      return;
    }
    if (typeof move.clientX !== "number" || typeof move.clientY !== "number") {
      return;
    }
    if (cell && cellAtPoint(document, move.clientX, move.clientY) !== cell) {
      return;
    }
    const position = caretPositionAtPoint(document, move.clientX, move.clientY);
    if (!position) {
      return;
    }
    const { node, offset } = position;
    if (node !== editor && !editor.contains(node)) {
      return;
    }
    const selection = document.getSelection?.();
    if (!selection) {
      return;
    }
    selection.extend(node, offset);
  };
  const cleanup = (): void => {
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("pointerup", cleanup, true);
    document.removeEventListener("pointercancel", cleanup, true);
    if (activeDragCleanup === cleanup) {
      activeDragCleanup = null;
    }
  };
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("pointerup", cleanup, true);
  document.addEventListener("pointercancel", cleanup, true);
  activeDragCleanup = cleanup;
}

function cellAtPoint(document: Document, clientX: number, clientY: number): Element | null {
  const hit = document.elementFromPoint?.(clientX, clientY);
  return hit?.closest?.(".cm-md-table-widget__cell") ?? null;
}
