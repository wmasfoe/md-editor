/**
 * @file selection-replacement.ts
 * @description 选区替换端口：宿主拿到「用户已授权替换这段选区」的意向后，由编辑器落地。
 *
 * ## 为什么在 editor 包而不是宿主
 *
 * 一次「用新文本替换这段选区」的动作同时涉及三件编辑器语义：文档版本是否仍是同一个、
 * 那段源码现在还是不是原文、这次改动能否被一次撤销。宿主（MCP 桥、AI 提供方、插件、
 * 语音输入）只应提供**意图与依据**（版本 + 范围 + 原文 + 新文本），不应自己算出
 * 「替换后的整篇文本」再走整篇替换 —— 那会绕过原文校验，也会把一次局部修改放大成
 * 整篇重渲染。
 *
 * 与 `document-protocol.ts` 同一协作者范式：不持有状态，视图与文档版本由 controller 通过
 * 窄 context 提供；落地走 `commitIsolatedViewEdit` 的单事务原语。
 *
 * ## 插入范围临时高亮（insertionHighlight）
 *
 * 可选字段 `highlightInserted` 让宿主在替换成功后为非空插入范围请求一次克制的
 * 临时视图反馈，默认关闭。标记是视图层装饰（`StateField<DecorationSet>` + `StateEffect`），
 * 不写入文档，也不进入 Undo 历史；清除交易显式标注 `Transaction.addToHistory.of(false)`。
 * 任何后续文档变更（继续输入、撤销/重做、新一次写入）都会在同一个 StateField 更新里立即
 * 撤掉旧装饰并取消旧定时器；视图销毁同样立即取消定时器，避免残留与泄漏。
 */

import {
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import type { DocumentProtocolContext } from "./document-protocol.ts";
import { normalizeLineEndings } from "@md-editor/shared";
import { planBlockInsertion } from "../../wysiwyg/editing/block-insertion.ts";

/** 端口只需要协议上下文里的视图、文档版本、生命周期与组合输入态。 */
export type SelectionReplacementPortContext = Pick<
  DocumentProtocolContext,
  | "view"
  | "clientId"
  | "commitIsolatedEdit"
  | "documentGeneration"
  | "contentRevision"
  | "destroyed"
  | "compositionActive"
>;

/**
 * 一次待落地的选区替换。
 *
 * `documentGeneration` / `contentRevision` / `from` / `to` / `originalText` 是**授权时的依据**，
 * 缺一不可：只比版本会漏掉「版本同步但范围换了」，只比原文会漏掉「范围外改了文档」。
 */
export interface EditorSelectionSnapshot {
  readonly clientId: string;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly head: number;
  readonly anchor: number;
  /**
   * Opaque, serializable edit-access token bound to the host-owned document edit signal
   * observed when this snapshot was captured. Optional for hosts without document edit
   * protection; safe to pass through `structuredClone`, `postMessage`, and IPC. When the
   * host provides `getEditSignal`, prepared edits must carry the current token or they
   * fail closed as stale across lock/unlock transitions.
   */
  readonly editAccessToken?: string;
}

export interface SelectionReplacementRequest extends Pick<
  EditorSelectionSnapshot,
  "clientId" | "documentGeneration" | "contentRevision" | "from" | "to" | "editAccessToken"
> {
  /** 授权时该范围里的原文；落地时逐字符比对。 */
  readonly originalText: string;
  /** 用于替换的新文本（可以是空串 = 删除选区）。 */
  readonly replacement: string;
  /**
   * 替换成功后是否对插入的非空区间做一次短暂高亮（默认 `false`）。
   *
   * 仅作为视图层反馈：不改变文档内容、不新增 Undo 历史条目。
   */
  readonly highlightInserted?: boolean;
}

export type SelectionReplacementResult =
  | {
      readonly status: "applied";
      readonly from: number;
      readonly to: number;
      readonly insertedLength: number;
    }
  /** 依据已过期：不改文档，宿主据此提示用户重新发起。 */
  | { readonly status: "stale"; readonly reason: "document" | "selection" | "original-text" }
  /** 组合输入（IME）进行中：推迟到组合结束后由宿主重试，绝不打断拼音上屏。 */
  | { readonly status: "composing" }
  | { readonly status: "noop" }
  | { readonly status: "rejected" }
  | { readonly status: "destroyed" };

export type InsertBlockResult =
  | SelectionReplacementResult
  | { readonly status: "invalid-block" }
  | { readonly status: "unsupported-position" };

type SelectionTarget = Pick<
  SelectionReplacementRequest,
  "clientId" | "documentGeneration" | "contentRevision" | "from" | "to" | "originalText"
>;

/** 正常动效时长；与 `core-css.ts` 的 `md-insertion-highlight-fade` 动画时长保持一致。 */
export const INSERTION_HIGHLIGHT_MS = 480;
/** `prefers-reduced-motion: reduce` 下不做渐变动画，仅静态轻显这一段时长。 */
export const INSERTION_HIGHLIGHT_REDUCED_MS = 240;

const INSERTION_HIGHLIGHT_CLASS = "cm-md-insertion-highlight";
const INSERTION_HIGHLIGHT_ATTR = "data-insertion-highlight";

interface InsertionHighlightPayload {
  readonly token: object;
  readonly from: number;
  readonly to: number;
}

interface InsertionHighlightSpec extends Record<string, unknown> {
  readonly class: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly insertionHighlightToken: object;
}

const setInsertionHighlightEffect = StateEffect.define<InsertionHighlightPayload>();
const clearInsertionHighlightEffect = StateEffect.define<object>();

const activeHighlightTimers = new Map<object, ReturnType<typeof setTimeout>>();

function decorationToken(decorations: DecorationSet): object | null {
  let token: object | null = null;
  decorations.between(0, Number.MAX_SAFE_INTEGER, (_from, _to, value) => {
    const candidate = (value.spec as { readonly insertionHighlightToken?: unknown })
      .insertionHighlightToken;
    if (typeof candidate === "object" && candidate !== null) {
      token = candidate;
      return false;
    }
    return undefined;
  });
  return token;
}

function activeTokenInState(state: EditorState): object | null {
  const decorations = state.field(insertionHighlightField, false);
  return decorations ? decorationToken(decorations) : null;
}

function cancelHighlightTimer(token: object | null): void {
  if (!token) return;
  const handle = activeHighlightTimers.get(token);
  if (handle === undefined) return;
  activeHighlightTimers.delete(token);
  globalThis.clearTimeout(handle);
}

/**
 * 视图层插入范围临时高亮状态。
 *
 * 更新优先级：同事务携带显式设置效果（写入交易本身）时建立新装饰；清除效果只撤掉
 * 匹配的 token，迟到的旧清除不会误伤新一次写入；其余任何 `tr.docChanged` 立即清空。
 */
export const insertionHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, transaction) {
    let setValue: InsertionHighlightPayload | null = null;
    let clearToken: object | null = null;
    let sawClear = false;
    for (const effect of transaction.effects) {
      if (effect.is(setInsertionHighlightEffect)) {
        setValue = effect.value;
      } else if (effect.is(clearInsertionHighlightEffect)) {
        sawClear = true;
        clearToken = effect.value;
      }
    }
    if (setValue !== null) {
      cancelHighlightTimer(decorationToken(decorations));
      const docLength = transaction.state.doc.length;
      const from = Math.max(0, Math.min(setValue.from, docLength));
      const to = Math.max(from, Math.min(setValue.to, docLength));
      if (from >= to) {
        return Decoration.none;
      }
      const spec: InsertionHighlightSpec = {
        class: INSERTION_HIGHLIGHT_CLASS,
        attributes: { [INSERTION_HIGHLIGHT_ATTR]: "true" },
        insertionHighlightToken: setValue.token,
      };
      return Decoration.set([Decoration.mark(spec).range(from, to)]);
    }
    const mapped = decorations.map(transaction.changes);
    const activeToken = decorationToken(decorations);
    if (sawClear) {
      // 只有匹配当前 token（或显式无 token）的清除才生效；旧定时器的迟到清除
      // 绝不能抹掉后来居上的新一次写入高亮。
      if (clearToken === null || activeToken === clearToken) {
        cancelHighlightTimer(activeToken);
        return Decoration.none;
      }
      return mapped;
    }
    if (transaction.docChanged) {
      cancelHighlightTimer(activeToken);
      return Decoration.none;
    }
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field),
});

type MatchMedia = (query: string) => { readonly matches?: boolean };

function resolveMatchMedia(): MatchMedia | null {
  const scope = globalThis as {
    readonly matchMedia?: MatchMedia;
    readonly window?: { readonly matchMedia?: MatchMedia };
  };
  const probe = scope.matchMedia ?? scope.window?.matchMedia;
  return typeof probe === "function" ? probe : null;
}

function prefersReducedMotion(): boolean {
  const matchMedia = resolveMatchMedia();
  if (!matchMedia) return false;
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

function scheduleHighlightClear(view: RendererView, token: object): void {
  cancelHighlightTimer(token);
  const delay = prefersReducedMotion() ? INSERTION_HIGHLIGHT_REDUCED_MS : INSERTION_HIGHLIGHT_MS;
  const handle = globalThis.setTimeout(() => {
    activeHighlightTimers.delete(token);
    try {
      if (activeTokenInState(view.state) !== token) return;
      view.dispatch({
        effects: clearInsertionHighlightEffect.of(token),
        annotations: [Transaction.addToHistory.of(false)],
      });
    } catch {
      // The view was destroyed (or replaced) after the timer fired.
    }
  }, delay);
  activeHighlightTimers.set(token, handle);
}

type RendererView = Pick<SelectionReplacementPortContext["view"], "state" | "dispatch">;

/** 立即取消当前视图状态上残留的插入高亮定时器（视图销毁时调用）。 */
export function disposeInsertionHighlight(state: EditorState): void {
  cancelHighlightTimer(activeTokenInState(state));
}

/**
 * 插入范围高亮扩展：StateField + 视图销毁清理插件。
 *
 * 有真实 `EditorView` 时由插件 `destroy()` 取消定时器；状态替身视图没有插件生命周期，
 * 由控制器销毁路径显式调用 `disposeInsertionHighlight`。
 */
export const insertionHighlightExtension: Extension = [
  insertionHighlightField,
  ViewPlugin.fromClass(
    class {
      readonly #view: EditorView;

      constructor(view: EditorView) {
        this.#view = view;
      }

      destroy(): void {
        disposeInsertionHighlight(this.#view.state);
      }
    },
  ),
];

/**
 * 落地一次已授权的选区替换。
 *
 * 顺序刻意如此：先判生命周期（销毁后视图不可用），再判文档版本，最后才读视图文本 ——
 * 前两步失败时不需要触碰视图状态。
 */
function validateSelectionTarget(
  context: SelectionReplacementPortContext,
  request: SelectionTarget,
): Extract<SelectionReplacementResult, { status: "stale" | "composing" | "destroyed" }> | null {
  if (context.destroyed) {
    return { status: "destroyed" };
  }
  if (
    request.clientId !== context.clientId ||
    request.documentGeneration !== context.documentGeneration ||
    request.contentRevision !== context.contentRevision
  ) {
    return { status: "stale", reason: "document" };
  }
  const doc = context.view.state.doc;
  if (
    !Number.isSafeInteger(request.from) ||
    !Number.isSafeInteger(request.to) ||
    request.from < 0 ||
    request.to < request.from ||
    request.to > doc.length
  ) {
    return { status: "stale", reason: "selection" };
  }
  if (doc.sliceString(request.from, request.to) !== request.originalText) {
    return { status: "stale", reason: "original-text" };
  }
  if (context.compositionActive || context.view.isComposing) {
    return { status: "composing" };
  }

  return null;
}

export function insertBlock(
  context: SelectionReplacementPortContext,
  markdown: string,
  snapshot: EditorSelectionSnapshot,
): InsertBlockResult {
  if (!snapshot) return { status: "stale", reason: "document" };
  const invalid = validateSelectionTarget(context, { ...snapshot, originalText: snapshot.text });
  if (invalid) return invalid;
  const { from, to, text } = snapshot;
  const plan = planBlockInsertion(context.view.state, from, to, markdown);
  if (plan.status !== "planned") return { status: plan.status };
  if (plan.insert === text) return { status: "noop" };
  return context.commitIsolatedEdit({
    changes: { from, to, insert: plan.insert },
    userEvent: "edit.insertBlock",
    selection: { anchor: plan.anchor },
  })
    ? { status: "applied", from, to, insertedLength: plan.insert.length }
    : { status: "rejected" };
}

export function applySelectionReplacement(
  context: SelectionReplacementPortContext,
  request: SelectionReplacementRequest,
): SelectionReplacementResult {
  const invalid = validateSelectionTarget(context, request);
  if (invalid) return invalid;
  const replacement = normalizeLineEndings(request.replacement);
  if (replacement === request.originalText) return { status: "noop" };
  const highlightToken = request.highlightInserted && replacement.length > 0 ? {} : null;
  const insertedTo = request.from + replacement.length;
  const committed = context.commitIsolatedEdit({
    changes: { from: request.from, to: request.to, insert: replacement },
    userEvent: "edit.selectionReplacement",
    selection: { anchor: insertedTo },
    ...(highlightToken === null
      ? {}
      : {
          effects: [
            setInsertionHighlightEffect.of({
              token: highlightToken,
              from: request.from,
              to: insertedTo,
            }),
          ],
        }),
  });
  if (!committed) return { status: "rejected" };
  if (highlightToken !== null) {
    scheduleHighlightClear(context.view, highlightToken);
  }

  return {
    status: "applied",
    from: request.from,
    to: request.to,
    insertedLength: replacement.length,
  };
}
