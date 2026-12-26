import { dispatchViewTransaction } from "../../renderer/view-adapter.ts";
import {
  Facet,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  type PluginValue,
  type DecorationSet,
} from "@codemirror/view";
import type { EditorMessageTranslator } from "@md-editor/plugin-sdk/syntax";
import { normalizeLineEndings } from "@md-editor/shared";
import {
  isolatedViewEditFacet,
  isolatedViewEditTransaction,
  type IsolatedEditSpec,
} from "../../renderer/controller/isolated-edit-commit.ts";
import { setEditorModeEffect } from "../../mode.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
import {
  resolveSuggestionLabels,
  suggestionAcceptedAnnotation,
  suggestionLabelsFacet,
  normalizeSuggestionState,
  type SuggestionInput,
  type SuggestionItem,
  type SuggestionState,
} from "./suggestion-model.ts";
import { DiffAdditionWidget, GhostTextWidget } from "./suggestion-widgets.ts";

export type SuggestionViewportPosition = "above" | "below" | "visible";

/**
 * 判定建议项相对于当前编辑器可见视口的物理位置。
 * 1. 若超出 CodeMirror DOM 虚拟化渲染范围，直接判定 above / below
 * 2. 在 DOM 渲染范围内，利用 scrollDOM 与字符真实 DOMRect 计算是否位于屏幕可见视口之上/之下
 * @internal
 */
export function getSuggestionViewportStatus(
  view: EditorView,
  item: SuggestionItem,
): SuggestionViewportPosition {
  const ranges = Array.isArray(view.visibleRanges) ? view.visibleRanges : [];
  if (ranges.length === 0) return "visible";
  if (item.to < ranges[0].from) return "above";
  if (item.from > ranges[ranges.length - 1].to) return "below";

  // 2. 在 DOM 渲染范围内，根据实际屏幕滚动视口 DOMRect 进行物理像素可见性判断
  const scrollDOM = view.scrollDOM;
  if (!scrollDOM || typeof scrollDOM.getBoundingClientRect !== "function") return "visible";

  const scrollRect = scrollDOM.getBoundingClientRect();
  if (scrollRect.height <= 0 || scrollRect.width <= 0) return "visible";

  try {
    const fromCoords = view.coordsAtPos(item.from);
    const toCoords = view.coordsAtPos(item.to);
    if (!fromCoords && !toCoords) return "visible";

    const itemTop = Math.min(fromCoords?.top ?? Infinity, toCoords?.top ?? Infinity);
    const itemBottom = Math.max(fromCoords?.bottom ?? -Infinity, toCoords?.bottom ?? -Infinity);

    if (itemBottom < scrollRect.top + 4) return "above";
    if (itemTop > scrollRect.bottom - 4) return "below";
    return "visible";
  } catch {
    // 当在不可测量更新阶段或无有效几何信息时，安全降级为 visible
    return "visible";
  }
}

/** @internal */
export const setSuggestionEffect = StateEffect.define<SuggestionInput | null>();
/** @internal */
export const clearSuggestionEffect = StateEffect.define<void>();
/** @internal */
export const markSuggestionScrolledEffect = StateEffect.define<boolean>();

/**
 * 展示与采纳共用的公共编辑器校验：
 * - 位置必须是整数，且满足 0 <= from <= to <= doc.length；
 * - 提供 originalText 时，文档当前片段必须与其严格一致；
 * - 合法的文末零宽续写（from === to === doc.length）属于有效目标；
 * - 越界目标一律判为无效，绝不 clamp 到可写位置后继续写入。
 */
function isValidSuggestionTarget(item: SuggestionItem, state: EditorState): boolean {
  return (
    Number.isInteger(item.from) &&
    Number.isInteger(item.to) &&
    item.from >= 0 &&
    item.from <= item.to &&
    item.to <= state.doc.length &&
    (item.originalText === undefined || state.sliceDoc(item.from, item.to) === item.originalText)
  );
}

/** @internal */
export const suggestionField = StateField.define<SuggestionState | null>({
  create() {
    return null;
  },
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setSuggestionEffect)) {
        const normalized = normalizeSuggestionState(effect.value);
        if (!normalized) return null;
        // Keep processed items and their indices; only pending targets need validation
        // against the document produced by this transaction.
        const items = normalized.items.filter(
          (item, index) =>
            index < normalized.activeIndex || isValidSuggestionTarget(item, transaction.state),
        );
        return items.length > normalized.activeIndex ? { ...normalized, items } : null;
      }
      if (effect.is(clearSuggestionEffect)) {
        return null;
      }
      if (effect.is(setEditorModeEffect)) {
        return null;
      }
      if (effect.is(markSuggestionScrolledEffect)) {
        if (!value) return null;
        return {
          ...value,
          hasScrolledIntoView: effect.value,
        };
      }
    }

    if (value === null) {
      return null;
    }

    // Acceptance/dismissal/scroll effects are handled above. Any other document
    // change is direct user editing and invalidates the pending suggestion.
    if (transaction.docChanged) {
      return null;
    }

    // Moving the caret outside every remaining suggestion range (and away from
    // the trigger anchor) dismisses the suggestion automatically.
    if (transaction.selection) {
      const head = transaction.selection.main.head;
      const remainingItems = value.items.slice(value.activeIndex);
      const isInsideAny = remainingItems.some((item) => {
        if (item.from === item.to) {
          return head === item.from;
        }
        return head >= item.from && head <= item.to;
      });
      const isAtAnchor = value.cursorAnchor !== undefined && head === value.cursorAnchor;
      if (!isInsideAny && !isAtAnchor) {
        return null;
      }
    }

    return value;
  },
});

/** @internal Keep the translator live across language changes without storing copy in the queue. */
export const suggestionTranslatorFacet = Facet.define<
  EditorMessageTranslator | undefined,
  EditorMessageTranslator | undefined
>({ combine: (values) => values[0] });

export const suggestionDecorations = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, transaction) {
    const suggestion = transaction.state.field(suggestionField);
    if (!suggestion || suggestion.items.length === 0) {
      return Decoration.none;
    }

    const activeIndex = suggestion.activeIndex;
    const currentItem = suggestion.items[activeIndex];
    // 展示层与采纳层共用同一校验：目标越界或原文不符时不渲染任何装饰，
    // 绝不以 clamp 后的坐标伪造一处可写位置。
    if (!currentItem || !isValidSuggestionTarget(currentItem, transaction.state)) {
      return Decoration.none;
    }

    const from = currentItem.from;
    const to = currentItem.to;
    const totalRemaining = suggestion.items.length - activeIndex;

    // 若修改前后内容完全一致，不渲染无意义的删除/新增标记
    if (from < to && transaction.state.doc.sliceString(from, to) === currentItem.text) {
      return Decoration.none;
    }

    const resolvedLabels = resolveSuggestionLabels(
      transaction.state.facet(suggestionLabelsFacet),
      suggestion.labels,
    );

    const ranges: Range<Decoration>[] = [];

    // P1 原则约束：全篇视口中严格仅渲染 activeIndex 当前一处激活焦点。
    // 队列中的后续项（index > activeIndex）仅保留在 StateField 内存中静默待命，严禁在文档中提前渲染 pending 装饰。
    if (from === to) {
      // Continuation: 纯幽灵文本在光标后
      const displayText = currentItem.text.replace(/^[\r\n]+/u, "");
      if (displayText.trim().length > 0) {
        ranges.push(
          Decoration.widget({
            widget: new GhostTextWidget(displayText, resolvedLabels),
            side: 1,
          }).range(from),
        );
      }
    } else {
      // A named group exposes both the replacement context and the original text.
      // Generic spans and the ARIA deletion role prohibit accessible names.
      const translate = transaction.state.facet(suggestionTranslatorFacet);
      const fallback = "Original text suggested for replacement";
      const label = translate?.("editor.suggestion.originalTextAria", fallback);
      ranges.push(
        Decoration.mark({
          class: "cm-md-ai-diff-deleted",
          attributes: { role: "group", "aria-label": label?.trim() ? label : fallback },
        }).range(from, to),
      );
      ranges.push(
        Decoration.widget({
          widget: new DiffAdditionWidget(currentItem.text, {
            badge: currentItem.badge,
            isActive: true,
            stepLabel: totalRemaining > 1 ? ` (1/${totalRemaining})` : "",
            labels: resolvedLabels,
          }),
          side: 1,
        }).range(to),
      );
    }

    if (ranges.length === 0) {
      return Decoration.none;
    }

    // CodeMirror Decoration.set 要求 Range 严格按 from 升序与 startSide 排序
    ranges.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
    return Decoration.set(ranges);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * IME / 组合输入护栏：与 `canRunCodeBlockCommand`(`code-block-commands.ts:362-365`)、
 * `viewCommand`/`canRunStructuredCommand`(`markdown-commands.ts:87-101`) 同模式。
 *
 * 背景（D-1b，共识评审 pass-1 发现的真实缺陷）：本函数此前**没有** composing 门控，
 * 而它在 keymap facet 中是**第一个** Tab 绑定（`renderer/controller.ts`（keymap 注册）早于 `:554`），
 * 因此 IME 组合期间按 Tab 会被 AI 接受抢走，违反 D2 铁律「瞬时模态态 > 结构语义」中的
 * 第 1 步「IME 组合中 → 放行原生」。
 */
function canAcceptSuggestion(view: EditorView): boolean {
  const projection = view.state.field(wysiwygProjectionField, false);
  return !view.composing && (!projection || projection.compositionGuardRanges.length === 0);
}

/** @internal */
export function acceptSuggestion(view: EditorView): boolean {
  // Reject before revealing an offscreen item or advancing a matching one.
  // Standalone views also reach this point without a renderer commit facet.
  if (view.state.readOnly || !canAcceptSuggestion(view)) {
    return false;
  }
  const suggestion = view.state.field(suggestionField);
  if (!suggestion || suggestion.items.length === 0) {
    return false;
  }

  const activeIndex = suggestion.activeIndex;
  const currentItem = suggestion.items[activeIndex];
  if (!currentItem || !isValidSuggestionTarget(currentItem, view.state)) {
    return false;
  }

  // 视口外两阶段 Tab 交互：
  // 检查建议是否落在当前视口之外。若在视口外且尚未定位，第 1 次 Tab 仅平滑滚动至建议居中，不修改文档文本。
  const status = getSuggestionViewportStatus(view, currentItem);
  const isOutOfViewport = status !== "visible";

  if (isOutOfViewport && !suggestion.hasScrolledIntoView) {
    view.dispatch({
      effects: [
        EditorView.scrollIntoView(currentItem.from, { y: "center" }),
        markSuggestionScrolledEffect.of(true),
      ],
      userEvent: "select.suggestion",
    });
    return true;
  }

  const from = currentItem.from;
  const to = currentItem.to;
  const insertText = normalizeLineEndings(currentItem.text);

  // 防御校验：若在接受时发现文档当前内容与将要插入的文本完全一致（无实质改动），直接推进至下一项或清除
  if (view.state.sliceDoc(from, to) === insertText) {
    const nextActiveIndex = activeIndex + 1;
    const hasMore = nextActiveIndex < suggestion.items.length;
    view.dispatch({
      effects: hasMore
        ? [
            setSuggestionEffect.of({
              items: suggestion.items,
              activeIndex: nextActiveIndex,
              labels: suggestion.labels,
              cursorAnchor: suggestion.cursorAnchor,
            }),
          ]
        : [clearSuggestionEffect.of(undefined)],
    });
    return true;
  }

  const delta = insertText.length - (to - from);
  const replacedText = view.state.sliceDoc(from, to);

  // 对队列中后续尚未处理的建议项，按长度差量进行坐标平移映射
  const nextItems: SuggestionItem[] = suggestion.items.map((item, idx) => {
    if (idx <= activeIndex) {
      return item;
    }
    if (item.from >= to) {
      return {
        ...item,
        from: item.from + delta,
        to: item.to + delta,
      };
    }
    return item;
  });

  const nextActiveIndex = activeIndex + 1;
  const hasMore = nextActiveIndex < nextItems.length;

  const effects: StateEffect<unknown>[] = [];
  if (hasMore) {
    effects.push(
      setSuggestionEffect.of({
        items: nextItems,
        activeIndex: nextActiveIndex,
        labels: suggestion.labels,
        cursorAnchor: suggestion.cursorAnchor,
      }),
    );
  } else {
    effects.push(clearSuggestionEffect.of(undefined));
  }

  const nextCursorPos = from + insertText.length;
  const nextTargetItem = hasMore ? nextItems[nextActiveIndex] : null;

  const edit: IsolatedEditSpec = {
    changes: { from, to, insert: insertText },
    selection: { anchor: nextTargetItem ? nextTargetItem.from : nextCursorPos },
    effects,
    annotations: suggestionAcceptedAnnotation.of({
      id: currentItem.id,
      from,
      to,
      text: insertText,
      originalText: replacedText,
    }),
    userEvent: "input.suggestion",
  };
  const commit = view.state.facet(isolatedViewEditFacet);
  if (commit) return commit(edit);
  const transaction = view.state.update(isolatedViewEditTransaction(edit));
  if (transaction.startState.doc.eq(transaction.newDoc)) return false;
  dispatchViewTransaction(view, transaction);
  return view.state === transaction.state;
}

/** @internal */
export function dismissSuggestion(view: EditorView): boolean {
  const suggestion = view.state.field(suggestionField);
  if (!suggestion || suggestion.items.length === 0) {
    return false;
  }

  const activeIndex = suggestion.activeIndex;
  const nextActiveIndex = activeIndex + 1;
  const hasMore = nextActiveIndex < suggestion.items.length;

  if (hasMore) {
    const nextTargetItem = suggestion.items[nextActiveIndex];
    view.dispatch({
      selection: {
        anchor: nextTargetItem.from,
      },
      effects: [
        setSuggestionEffect.of({
          items: suggestion.items,
          activeIndex: nextActiveIndex,
          labels: suggestion.labels,
          cursorAnchor: suggestion.cursorAnchor,
        }),
      ],
      userEvent: "input.suggestion",
    });
  } else {
    view.dispatch({
      effects: [clearSuggestionEffect.of(undefined)],
      userEvent: "input.suggestion",
    });
  }

  return true;
}

// Consume the shortcut without reporting acceptance. Falling through would
// indent, insert a paragraph or flush a table cell after the read-only refusal.
export function shouldBlockSuggestionKey(view: EditorView): boolean {
  return view.state.readOnly && !!view.state.field(suggestionField, false);
}

export const suggestionKeymap = keymap.of([
  // D-MB：Tab 已收敛到统一 Tab arbiter（tab-arbiter-command.ts，唯一 Prec.highest Tab
  // 绑定）—— 此处不再单独绑 Tab，次序由纯决策函数单一定义（H3 由构造消失）。
  {
    key: "Mod-Enter",
    run: (view) => shouldBlockSuggestionKey(view) || acceptSuggestion(view),
  },
  {
    key: "Escape",
    run: dismissSuggestion,
  },
]);

export const suggestionTheme = EditorView.baseTheme({
  ".cm-md-ai-ghost-text": {
    color: "var(--theme-muted, #8a8a8a)",
    opacity: "0.78",
    pointerEvents: "none",
    userSelect: "none",
    whiteSpace: "pre-wrap",
  },
  ".cm-md-ai-badge": {
    display: "inline-flex",
    alignItems: "center",
    marginLeft: "0.45rem",
    padding: "0.1rem 0.4rem",
    borderRadius: "4px",
    background: "var(--theme-primary-soft, rgba(110, 31, 44, 0.1))",
    color: "var(--theme-primary, #6e1f2c)",
    fontSize: "0.72em",
    fontStyle: "normal",
    fontWeight: "500",
    lineHeight: "1.2",
    verticalAlign: "baseline",
    userSelect: "none",
    border: "1px solid var(--theme-border, transparent)",
  },
  ".cm-md-ai-diff-deleted": {
    textDecoration: "line-through",
    textDecorationColor: "var(--theme-danger-text, #cf222e)",
    backgroundColor: "var(--theme-danger-bg, rgba(207, 34, 46, 0.1))",
    color: "var(--theme-muted, currentColor)",
    opacity: "0.75",
    borderRadius: "2px",
    padding: "0 0.15rem",
  },
  ".cm-md-ai-diff-deleted.cm-md-ai-diff-pending": {
    opacity: "0.45",
    textDecorationStyle: "dashed",
  },
  ".cm-md-ai-diff-added": {
    display: "inline-flex",
    alignItems: "baseline",
    backgroundColor: "rgba(46, 160, 67, 0.15)",
    color: "var(--theme-code-string, #2e7d32)",
    padding: "0 0.25rem",
    borderRadius: "3px",
    fontStyle: "normal",
    marginLeft: "0.2rem",
  },
  ".cm-md-ai-diff-added.cm-md-ai-diff-pending": {
    opacity: "0.55",
    backgroundColor: "rgba(46, 160, 67, 0.08)",
  },
  ".cm-md-ai-viewport-cue": {
    position: "absolute",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "50",
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 14px",
    borderRadius: "20px",
    fontSize: "12px",
    fontWeight: "500",
    color: "var(--theme-title, #1c1c1e)",
    background: "var(--theme-card, rgba(255, 255, 255, 0.92))",
    backdropFilter: "blur(16px)",
    WebkitBackdropFilter: "blur(16px)",
    border: "1px solid var(--theme-border, rgba(0, 0, 0, 0.12))",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.08)",
    cursor: "pointer",
    userSelect: "none",
    transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
  },
  ".cm-md-ai-viewport-cue:hover": {
    background: "var(--theme-card-hover, rgba(255, 255, 255, 0.98))",
    transform: "translateX(-50%) scale(1.02)",
  },
  ".cm-md-ai-viewport-cue-top": { top: "12px" },
  ".cm-md-ai-viewport-cue-bottom": { bottom: "16px" },
  ".cm-md-ai-viewport-cue-btn": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "2px 6px",
    borderRadius: "4px",
    background: "var(--theme-primary-soft, rgba(110, 31, 44, 0.1))",
    color: "var(--theme-primary, #6e1f2c)",
    fontSize: "11px",
    fontWeight: "600",
  },
  ".cm-md-ai-viewport-cue-close": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "16px",
    height: "16px",
    borderRadius: "50%",
    marginLeft: "2px",
    color: "var(--theme-muted, #8a8a8a)",
    cursor: "pointer",
    fontSize: "14px",
    lineHeight: "1",
  },
  ".cm-md-ai-viewport-cue-close:hover": {
    color: "var(--theme-title, #1c1c1e)",
    background: "rgba(0, 0, 0, 0.08)",
  },
});

export const suggestionViewportCuePlugin: ViewPlugin<PluginValue> = ViewPlugin.fromClass(
  class {
    private readonly dom: HTMLElement;
    private readonly textSpan: HTMLElement;
    private readonly tabBadge: HTMLElement;
    private readonly closeBtn: HTMLElement;
    private readonly onScroll: () => void;
    private destroyed = false;

    constructor(private readonly view: EditorView) {
      this.dom = document.createElement("div");
      this.dom.className = "cm-md-ai-viewport-cue";
      this.dom.style.display = "none";

      this.textSpan = document.createElement("span");
      this.tabBadge = Object.assign(document.createElement("span"), {
        className: "cm-md-ai-viewport-cue-btn",
      });
      this.closeBtn = Object.assign(document.createElement("span"), {
        className: "cm-md-ai-viewport-cue-close",
        textContent: "×",
        title: "Esc",
      });
      this.dom.append(this.textSpan, this.tabBadge, this.closeBtn);

      this.dom.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.target === this.closeBtn) {
          dismissSuggestion(this.view);
        } else {
          acceptSuggestion(this.view);
        }
      });

      this.onScroll = () => {
        this.scheduleUpdate();
      };
      this.view.scrollDOM?.addEventListener?.("scroll", this.onScroll, { passive: true });
      this.view.dom?.appendChild?.(this.dom);
      this.scheduleUpdate();
    }

    update(_update: ViewUpdate) {
      this.scheduleUpdate();
    }

    destroy() {
      this.destroyed = true;
      this.view.scrollDOM?.removeEventListener?.("scroll", this.onScroll);
      this.dom.remove();
    }

    private scheduleUpdate() {
      // CodeMirror 更新周期内严禁同步读取布局（coordsAtPos 会抛错），
      // 必须通过 requestMeasure 在 measure 阶段完成视口位置判定与 DOM 样式更新
      if (typeof this.view.requestMeasure === "function") {
        this.view.requestMeasure({
          key: this,
          read: (view) => this.measureStatus(view),
          write: (measure) => this.renderCue(measure),
        });
      } else {
        this.renderCue(this.measureStatus(this.view));
      }
    }

    private measureStatus(view: EditorView) {
      const suggestion = view.state.field(suggestionField);
      if (!suggestion || suggestion.items.length === 0) return null;
      const currentItem = suggestion.items[suggestion.activeIndex];
      if (!currentItem || !isValidSuggestionTarget(currentItem, view.state)) return null;
      const status = getSuggestionViewportStatus(view, currentItem);
      const labels = resolveSuggestionLabels(
        view.state.facet(suggestionLabelsFacet),
        suggestion.labels,
      );
      return {
        status,
        tabKey: labels.tabKey,
        escKey: labels.escKey,
        viewportAbove: labels.viewportAbove,
        viewportBelow: labels.viewportBelow,
        viewportLocate: labels.viewportLocate,
      };
    }

    private renderCue(
      measure: {
        status: SuggestionViewportPosition;
        tabKey: string;
        escKey: string;
        viewportAbove: string;
        viewportBelow: string;
        viewportLocate: string;
      } | null,
    ) {
      if (this.destroyed) return;
      if (!measure || (measure.status !== "above" && measure.status !== "below")) {
        this.dom.style.display = "none";
        return;
      }
      const isAbove = measure.status === "above";
      this.dom.className = `cm-md-ai-viewport-cue cm-md-ai-viewport-cue-${isAbove ? "top" : "bottom"}`;
      this.dom.style.display = "inline-flex";
      this.textSpan.textContent = `${isAbove ? "↑" : "↓"} ${
        isAbove ? measure.viewportAbove : measure.viewportBelow
      }`;
      this.tabBadge.textContent = `${measure.tabKey} ${measure.viewportLocate}`;
      this.closeBtn.title = measure.escKey;
    }
  },
);

/** @internal */
export const suggestionExtension: Extension[] = [
  suggestionLabelsFacet.of(undefined),
  suggestionField,
  suggestionDecorations,
  suggestionViewportCuePlugin,
  Prec.highest(suggestionKeymap),
  suggestionTheme,
];
