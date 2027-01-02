/**
 * @file view-adapter.ts
 * @description 渲染器视图适配层：把 CodeMirror `EditorView` 收敛到 `RendererViewAdapter` 窄接口，
 * 并维护 renderer → controller 的所属关系登记（`controllerByRenderer`）。
 *
 * 控制器不直接依赖本模块（仅 `index.ts` 的工厂在装配时使用 `DomRendererViewAdapter`），
 * 反向的 controller 引用是 **type-only**，因此本模块与 `controller` 之间无运行期环。
 */

import type { EditorState, StateEffect, Transaction, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { flushActiveTableCell } from "../wysiwyg/widgets/table/index.ts";
import {
  settleActiveTableCells,
  startTableCellComposition,
} from "../wysiwyg/widgets/table/commit.ts";
import { setTableCellsReadOnly } from "../wysiwyg/widgets/table/dom.ts";
import { readRendererTransactionOrigin } from "../origin.ts";
import type { CodeMirrorRendererController } from "./controller.ts";
import type { CodeMirrorRenderer, RendererViewAdapter, RendererViewFactoryInput } from "./types.ts";

export type DomRendererViewFactoryInput = RendererViewFactoryInput & {
  /** Widget-owned IME is isolated from CodeMirror's native text input events. */
  readonly onWidgetCompositionSettled?: (canApply: boolean) => void;
};

/** Installs the exact transaction whose change set was checked by the caller. */
export function dispatchViewTransaction(view: EditorView, transaction: Transaction): void {
  view.dispatch(transaction);
}

export class DomRendererViewAdapter implements RendererViewAdapter {
  readonly #view: EditorView;
  readonly #onWidgetCompositionSettled: DomRendererViewFactoryInput["onWidgetCompositionSettled"];
  #widgetComposition: { editor: Element; finish: () => void; observer: MutationObserver } | null =
    null;

  constructor(input: DomRendererViewFactoryInput) {
    this.#onWidgetCompositionSettled = input.onWidgetCompositionSettled;
    this.#view = new EditorView({
      state: input.state,
      parent: input.parent,
      dispatchTransactions(transactions, view) {
        // Undo/redo can bypass transaction filters. Reject before updating either
        // the Markdown or CodeMirror's history. Disk reconciliation is authorized separately.
        if (
          transactions.some((transaction) => {
            if (!transaction.docChanged || !transaction.startState.readOnly) return false;
            const kind = readRendererTransactionOrigin(transaction)?.kind;
            return kind !== "reconcile" && kind !== "external-reconcile";
          })
        )
          return;
        const readOnly = view.state.readOnly;
        view.update(transactions);
        if (readOnly !== view.state.readOnly) setTableCellsReadOnly(view.dom, view.state.readOnly);
      },
    });
    this.#view.contentDOM.addEventListener("keydown", this.#guardImeModifiedEnter, true);
    this.#view.dom.addEventListener("compositionstart", this.#startWidgetComposition, true);
    this.#view.dom.addEventListener("compositionend", this.#endWidgetComposition, true);
    this.#view.dom.addEventListener("focusout", this.#blurWidgetComposition, true);
  }

  #startWidgetComposition = (event: CompositionEvent): void => {
    const editor =
      event.target instanceof Element && event.target.closest(".cm-md-table-widget__cell-editor");
    if (editor) {
      if (this.#widgetComposition?.editor === editor) return;
      this.#finishWidgetComposition(false);
      const observer = new MutationObserver(() => {
        if (!this.#view.dom.contains(editor)) this.#finishWidgetComposition(false);
      });
      observer.observe(this.#view.dom, { childList: true, subtree: true });
      this.#widgetComposition = { editor, finish: startTableCellComposition(editor), observer };
    }
  };

  #endWidgetComposition = (event: CompositionEvent): void => {
    const composing = this.#widgetComposition;
    if (
      composing !== null &&
      event.target instanceof Node &&
      composing.editor.contains(event.target)
    ) {
      queueMicrotask(() =>
        queueMicrotask(() => {
          if (this.#widgetComposition !== composing) return;
          this.#finishWidgetComposition(this.#view.dom.contains(composing.editor));
        }),
      );
    }
  };

  #blurWidgetComposition = (event: FocusEvent): void => {
    const composing = this.#widgetComposition;
    if (
      composing &&
      event.target instanceof Node &&
      composing.editor.contains(event.target) &&
      !(event.relatedTarget instanceof Node && composing.editor.contains(event.relatedTarget))
    ) {
      // A final IME event can still arrive after focus leaves. Keep the draft and
      // reject the queued replacement so it cannot outlive the cell's editing session.
      this.#onWidgetCompositionSettled?.(false);
    }
  };

  #finishWidgetComposition(commit: boolean): void {
    const composing = this.#widgetComposition;
    if (!composing) return;
    this.#widgetComposition = null;
    composing.observer.disconnect();
    let settled = false;
    try {
      composing.finish();
      settled = commit && this.settlePendingEdits();
    } finally {
      this.#onWidgetCompositionSettled?.(settled);
    }
  }

  #guardImeModifiedEnter = (event: KeyboardEvent): void => {
    if (
      event.target === this.#view.contentDOM &&
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      (event.isComposing || event.keyCode === 229 || this.isComposing)
    ) {
      // Skip both the structured paragraph keymap and CodeMirror's fallback,
      // while leaving the browser free to commit the IME composition.
      event.stopImmediatePropagation();
    }
  };

  get state(): EditorState {
    return this.#view.state;
  }

  get editorView(): EditorView {
    return this.#view;
  }

  get isComposing(): boolean {
    return this.#view.compositionStarted || this.#widgetComposition?.editor.isConnected === true;
  }

  dispatch(spec: TransactionSpec): void {
    this.#view.dispatch(spec);
  }

  dispatchTransaction(transaction: Transaction): void {
    dispatchViewTransaction(this.#view, transaction);
  }

  setState(state: EditorState): void {
    this.#view.setState(state);
  }

  scrollSnapshot(): StateEffect<unknown> {
    return this.#view.scrollSnapshot();
  }

  getScrollTop(): number {
    return this.#view.scrollDOM.scrollTop;
  }

  setScrollTop(value: number): void {
    this.#view.scrollDOM.scrollTop = value;
  }

  getCursorCoordinates(pos: number): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  } | null {
    const coords = this.#view.coordsAtPos(pos);
    if (!coords) {
      return null;
    }
    return {
      top: coords.top,
      bottom: coords.bottom,
      left: coords.left,
      right: coords.right,
    };
  }

  getViewportRect(): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  } | null {
    const rect = this.#view.scrollDOM.getBoundingClientRect?.();
    if (!rect) {
      return null;
    }
    return {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
    };
  }

  getLineBlockTop(pos: number): number | null {
    try {
      const clampedPos = Math.max(0, Math.min(pos, this.#view.state.doc.length));
      return this.#view.lineBlockAt(clampedPos).top;
    } catch {
      return null;
    }
  }

  hasFocus(): boolean {
    return this.#view.hasFocus;
  }

  focus(): void {
    this.#view.focus();
  }

  requestMeasure(afterMeasure?: () => void): void {
    this.#view.requestMeasure();
    if (afterMeasure) {
      const frame = this.#view.dom.ownerDocument.defaultView;
      if (frame) {
        frame.requestAnimationFrame(afterMeasure);
      } else {
        queueMicrotask(afterMeasure);
      }
    }
  }

  clearDomSelection(): void {
    const dom = this.#view.contentDOM;
    const win = dom.ownerDocument?.defaultView;
    const sel = win?.getSelection();
    if (sel && sel.rangeCount > 0) {
      sel.removeAllRanges();
    }
    const internalView = this.#view as unknown as {
      observer?: {
        clearSelectionRange?: () => void;
        clear?: () => void;
      };
      inputState?: {
        mouseSelection?: { destroy?: () => void } | null;
        draggedContent?: unknown;
        lastSelectionTime?: number;
        lastSelectionOrigin?: unknown;
      };
    };
    internalView.observer?.clearSelectionRange?.();
    internalView.observer?.clear?.();
    if (internalView.inputState?.mouseSelection) {
      internalView.inputState.mouseSelection.destroy?.();
      internalView.inputState.mouseSelection = null;
    }
    if (internalView.inputState) {
      internalView.inputState.draggedContent = null;
      internalView.inputState.lastSelectionTime = 0;
      internalView.inputState.lastSelectionOrigin = null;
    }
    if (this.#view.hasFocus) {
      this.#view.focus();
    }
  }

  flushPendingEdits(): boolean {
    return flushActiveTableCell(this.#view);
  }

  settlePendingEdits(): boolean {
    if (this.isComposing) return false;
    // A host can request a checkpoint before CodeMirror's DOM observer gets its turn.
    // Flush that input before settling table cells so both edits reach the same document snapshot.
    const view = this.#view as unknown as { observer?: { forceFlush?: () => void } };
    view.observer?.forceFlush?.();
    return settleActiveTableCells(this.#view);
  }

  destroy(): void {
    this.#view.contentDOM.removeEventListener("keydown", this.#guardImeModifiedEnter, true);
    this.#view.dom.removeEventListener("compositionstart", this.#startWidgetComposition, true);
    this.#view.dom.removeEventListener("compositionend", this.#endWidgetComposition, true);
    this.#view.dom.removeEventListener("focusout", this.#blurWidgetComposition, true);
    this.#widgetComposition?.observer.disconnect();
    this.#widgetComposition = null;
    this.#view.destroy();
  }
}

/** renderer → controller 的所属关系（门面是冻结对象，只有此处能反查内部控制器）。 */
export const controllerByRenderer = new WeakMap<CodeMirrorRenderer, CodeMirrorRendererController>();
