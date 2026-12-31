import type { EditorState, Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import {
  syntaxPluginTranslatorFacet,
  type MarkdownRangeRecord,
} from "@md-editor/plugin-sdk/syntax";
import { getLoadedKatex, loadKatex, renderMathHtml } from "./math-loader.ts";
import { MATH_NODES, type MathMetadata } from "./math-types.ts";

function scheduleHeightMeasure(view: EditorView, key: string): void {
  view.requestMeasure({
    read(v) {
      const stateObj = (v as unknown as { viewState?: { mustMeasureContent?: boolean } }).viewState;
      if (stateObj) {
        stateObj.mustMeasureContent = true;
      }
    },
    key,
  });
}

function mountMath(
  dom: HTMLElement,
  view: EditorView,
  expression: string,
  displayMode: boolean,
  measureKey: string,
): void {
  const paint = () => {
    const { html, error } = renderMathHtml(expression, displayMode);
    dom.innerHTML = html;
    dom.classList.toggle("cm-md-math--has-error", Boolean(error));
  };

  if (getLoadedKatex()) {
    paint();
    scheduleHeightMeasure(view, measureKey);
    return;
  }

  // Render readable source on the first paint. All visible formulas share one pending import.
  paint();
  void loadKatex().then(
    () => {
      paint();
      if (view.dom.contains(dom)) scheduleHeightMeasure(view, measureKey);
    },
    () => {
      const message =
        view.state.facet(syntaxPluginTranslatorFacet)?.(
          "editor.math.previewUnavailable",
          "Math preview unavailable",
        ) ?? "Math preview unavailable";
      // The source stays editable. A later mount can make a fresh load attempt.
      dom.textContent = expression;
      dom.classList.add("cm-md-math--has-error");
      dom.title = message;
      const label = dom.getAttribute("aria-label");
      dom.setAttribute("aria-label", `${label}. ${message}`);
      if (view.dom.contains(dom)) scheduleHeightMeasure(view, measureKey);
    },
  );
}

/**
 * 行内数学公式 Widget（Typora 风格原位渲染）。
 */
export class MathInlineWidget extends WidgetType {
  constructor(
    readonly recordId: string,
    readonly expression: string,
    readonly anchorPos: number,
  ) {
    super();
  }

  eq(other: MathInlineWidget): boolean {
    return this.recordId === other.recordId && this.expression === other.expression;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = "cm-md-math-inline";
    span.setAttribute("role", "math");
    span.setAttribute("aria-label", `Math: ${this.expression}`);
    span.setAttribute("data-record-id", this.recordId);

    mountMath(span, view, this.expression, false, `math-inline-${this.recordId}`);

    // 点击原位激活编辑模式：光标移入 $ 标记之后，立即展开源码
    span.addEventListener("mousedown", (e) => {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({
        selection: { anchor: Math.min(this.anchorPos + 1, view.state.doc.length) },
        scrollIntoView: true,
      });
      view.focus();
    });

    return span;
  }

  override destroy(dom: HTMLElement): void {
    if (!dom || typeof dom.querySelector !== "function") {
      return;
    }
    const view =
      EditorView.findFromDOM(dom) ??
      (typeof dom.closest === "function" && dom.closest(".cm-editor")
        ? EditorView.findFromDOM(dom.closest(".cm-editor") as HTMLElement)
        : null);
    if (view) {
      scheduleHeightMeasure(view, `math-inline-destroy-${this.recordId}`);
    }
  }

  override ignoreEvent(_event: Event): boolean {
    return false;
  }
}

/**
 * 块级独立数学公式 Widget。
 */
export class MathBlockWidget extends WidgetType {
  constructor(
    readonly recordId: string,
    readonly expression: string,
    readonly anchorPos: number,
  ) {
    super();
  }

  eq(other: MathBlockWidget): boolean {
    return this.recordId === other.recordId && this.expression === other.expression;
  }

  toDOM(view: EditorView): HTMLElement {
    const div = view.dom.ownerDocument.createElement("div");
    div.className = "cm-md-math-block";
    div.setAttribute("role", "math");
    div.setAttribute("aria-label", `Display Math: ${this.expression}`);
    div.setAttribute("data-record-id", this.recordId);

    mountMath(div, view, this.expression, true, `math-block-${this.recordId}`);

    // 点击进入块级公式编辑态：光标定位在公式正文开头
    div.addEventListener("mousedown", (e) => {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({
        selection: { anchor: Math.min(this.anchorPos, view.state.doc.length) },
        scrollIntoView: true,
      });
      view.focus();
    });

    return div;
  }

  override destroy(dom: HTMLElement): void {
    if (!dom || typeof dom.querySelector !== "function") {
      return;
    }
    const view =
      EditorView.findFromDOM(dom) ??
      (typeof dom.closest === "function" && dom.closest(".cm-editor")
        ? EditorView.findFromDOM(dom.closest(".cm-editor") as HTMLElement)
        : null);
    if (view) {
      scheduleHeightMeasure(view, `math-block-destroy-${this.recordId}`);
    }
  }

  override get estimatedHeight(): number {
    return 48;
  }

  override ignoreEvent(_event: Event): boolean {
    return false;
  }
}

/**
 * 构建 LaTeX 数学公式的 WYSIWYG 布局装饰。
 */
export function buildMathLayoutDecorations(
  record: MarkdownRangeRecord,
  state: EditorState,
  context?: { active: boolean; selected: boolean },
): readonly Range<Decoration>[] {
  const meta = (record.metadata?.math ?? (record as unknown as Record<string, unknown>).math) as
    MathMetadata | undefined;

  if (!meta) {
    return [];
  }

  const active = context?.active ?? false;
  const decorations: Range<Decoration>[] = [];

  if (record.nodeName === MATH_NODES.InlineMath) {
    if (active) {
      // 激活态：展开原始 Markdown 源码供打字修改，对前后 $ 标记施加轻量微光淡化样式
      if (meta.openingMarkerRange) {
        decorations.push(
          Decoration.mark({
            class: "cm-md-marker cm-md-marker--math",
            wysiwygRecordId: record.id,
            wysiwygRole: "math-marker",
          }).range(meta.openingMarkerRange.from, meta.openingMarkerRange.to),
        );
      }
      if (meta.closingMarkerRange) {
        decorations.push(
          Decoration.mark({
            class: "cm-md-marker cm-md-marker--math",
            wysiwygRecordId: record.id,
            wysiwygRole: "math-marker",
          }).range(meta.closingMarkerRange.from, meta.closingMarkerRange.to),
        );
      }
    } else {
      // 非激活态：整体替换为渲染出的 KaTeX 行内排版
      decorations.push(
        Decoration.replace({
          widget: new MathInlineWidget(record.id, meta.expression, record.fullRange.from),
          inclusive: false,
          wysiwygRecordId: record.id,
          wysiwygRole: "math-inline-widget",
        }).range(record.fullRange.from, record.fullRange.to),
      );
    }
  } else if (record.nodeName === MATH_NODES.BlockMath) {
    if (active) {
      // 激活态：原位展开多行源码，高亮 $$ 标记
      if (meta.openingMarkerRange) {
        decorations.push(
          Decoration.mark({
            class: "cm-md-marker cm-md-marker--math-block",
            wysiwygRecordId: record.id,
            wysiwygRole: "math-block-marker",
          }).range(meta.openingMarkerRange.from, meta.openingMarkerRange.to),
        );
      }
      if (meta.closingMarkerRange) {
        decorations.push(
          Decoration.mark({
            class: "cm-md-marker cm-md-marker--math-block",
            wysiwygRecordId: record.id,
            wysiwygRole: "math-block-marker",
          }).range(meta.closingMarkerRange.from, meta.closingMarkerRange.to),
        );
      }
    } else {
      // 非激活态：整块替换为居中排版的独立数学公式
      const clickAnchor = meta.contentRange?.from ?? record.fullRange.from + 2;
      decorations.push(
        Decoration.replace({
          widget: new MathBlockWidget(record.id, meta.expression, clickAnchor),
          inclusive: false,
          block: true,
          wysiwygRecordId: record.id,
          wysiwygRole: "math-block-widget",
        }).range(record.fullRange.from, record.fullRange.to),
      );
    }
  }

  return decorations;
}
