import type { EditorState, Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  type MarkdownRangeRecord,
  type MediaViewerHandle,
  type SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";
import { renderMermaidSvg } from "./mermaid-loader.ts";
import { mermaidGraphicalEditor } from "./mermaid-graphical-editor.ts";
import type { MermaidMetadata } from "./mermaid-types.ts";

/** 指针位移阈值（px）：超过即视为拖拽，不打开查看器（避免“想拖选区却弹浮层”）。 */
const OPEN_DRAG_THRESHOLD_PX = 4;

/**
 * 手势判定（纯函数，便于单测边界）：原地单击才展开查看；拖拽不展开。
 * 抽成导出函数是因为 AC2 要求覆盖 `0 / 阈值−1 / 阈值 / 阈值+1` 四个边界。
 */
export function shouldOpenViewerFromClick(detail: number, dragDistance: number): boolean {
  return detail === 1 && dragDistance <= OPEN_DRAG_THRESHOLD_PX;
}

/**
 * 渲染完成后的 SVG 字符串，按 **DOM** 键控。
 *
 * 为什么不放实例字段：CM6 在 `WidgetType.compare()` 为真时走 DOM 复用分支并**丢弃旧实例**
 * （旧实例的 `destroy` 不会被调用），实例字段的状态会随之丢失；DOM 键控与仓库既有惯例一致
 * （`widgetDomState` / `cleanupByDom` 同类）。
 *
 * 为什么存字符串：点击「放大查看」时需**同步**取用已渲染结果交给浮层。若浮层自己再渲染一次，
 * 缓存键（`theme:code`）会 miss（浮层维度不同）⇒ 打开瞬间空白；克隆同一份字符串则零延迟、
 * 零二次渲染，且 id 隔离交给浮层侧统一处理。
 */
const renderedSvgByDom = new WeakMap<HTMLElement, string>();

interface MermaidDomRenderState {
  generation: number;
  readonly dispose: () => void;
  readonly render: (isDark: boolean) => void;
  readonly refresh: () => void;
}

interface MermaidViewerOwner {
  handle: MediaViewerHandle | undefined;
  closed: boolean;
}

interface MermaidThemeObserverState {
  readonly observer: MutationObserver;
  readonly widgets: Set<HTMLElement>;
  isDark: boolean;
  language: string;
}

const renderStateByWrapper = new WeakMap<HTMLElement, MermaidDomRenderState>();
const themeObserverByDocument = new WeakMap<Document, MermaidThemeObserverState>();

function documentIsDark(doc: Document): boolean {
  const root = doc.documentElement;
  return (
    root.classList.contains("dark") ||
    root.dataset.theme === "dark" ||
    root.dataset.themeScheme === "dark"
  );
}

function observeDocumentTheme(doc: Document, wrapper: HTMLElement): void {
  let observerState = themeObserverByDocument.get(doc);
  if (!observerState) {
    const MutationObserverConstructor = doc.defaultView?.MutationObserver;
    if (!MutationObserverConstructor) return;
    const state: MermaidThemeObserverState = {
      observer: new MutationObserverConstructor(() => {
        const isDark = documentIsDark(doc);
        const language = doc.documentElement.lang;
        const themeChanged = isDark !== state.isDark;
        const languageChanged = language !== state.language;
        state.isDark = isDark;
        state.language = language;
        for (const widget of state.widgets) {
          const widgetState = renderStateByWrapper.get(widget);
          if (themeChanged) widgetState?.render(isDark);
          if (languageChanged) widgetState?.refresh();
        }
      }),
      widgets: new Set(),
      isDark: documentIsDark(doc),
      language: doc.documentElement.lang,
    };
    observerState = state;
    themeObserverByDocument.set(doc, state);
    state.observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-theme-scheme", "lang"],
    });
  }
  observerState.widgets.add(wrapper);
}

function stopObservingDocumentTheme(doc: Document, wrapper: HTMLElement): void {
  const state = themeObserverByDocument.get(doc);
  if (!state) return;
  state.widgets.delete(wrapper);
  if (state.widgets.size === 0) {
    state.observer.disconnect();
    themeObserverByDocument.delete(doc);
  }
}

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

/**
 * Mermaid 块级图表渲染 Widget（Typora 式所见即所得原位切换）。
 *
 * v7 交互契约（鼠标/键盘有意分离，详见 docs/agent/architecture/markdown_syntax_plugin_architecture.md §6.3）：
 * - **单击块体 = 只读查看**：打开共享媒体查看器（适应宽度 + 滚轮缩放 + 拖拽平移 + 双击复位），
 *   不修改选区、不展开源码；判定在 `click` 阶段（`detail === 1` + 位移阈值 + 目标非工具栏按钮）；
 * - **双入口**：块内工具栏「查看」「编辑」；源码可在源码模式中修改；
 * - **键盘仍按 Typora 习惯**：光标/方向键进入块（含块边界）即原位暴露源码（由渲染核心的激活判定
 *   对空选区做闭区间包含实现，本文件不再自己 dispatch 选区）；
 * - **加载/失败态**：SVG 未就绪时「放大查看」禁用。失败卡片在宿主提供源码操作时允许点击进入编辑。
 */
export class MermaidBlockWidget extends WidgetType {
  constructor(
    readonly recordId: string,
    readonly code: string,
    readonly anchorPos: number,
  ) {
    super();
  }

  // A new projection may change labels or capabilities without changing the source.
  // Reuse the SVG and button DOM, but refresh their presentation from the current view.
  override updateDOM(dom: HTMLElement, _view: EditorView, previous: this): boolean {
    if (this.recordId !== previous.recordId || this.code !== previous.code) return false;
    const current = renderStateByWrapper.get(dom);
    if (!current) return false;
    current.refresh();
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    // 宿主端口：由渲染器经 facet 注入（见 @md-editor/plugin-sdk/syntax 的 SyntaxPluginHostPorts）。
    // 插件不 import 任何宿主实现；宿主未提供时优雅降级（不显示「放大」入口）。
    const readHostPorts = (): SyntaxPluginHostPorts => view.state.facet(syntaxPluginHostPortsFacet);
    const readTranslator = () => {
      const ports = readHostPorts();
      return (
        view.state.facet(syntaxPluginTranslatorFacet) ?? ports.translateEditorMessage?.bind(ports)
      );
    };
    const text = (key: string, fallback: string): string =>
      readTranslator()?.(`editor.mermaid.${key}`, fallback) ?? fallback;
    // 外层包装承载悬浮工具栏：滚动层有 overflow-x:auto，绝对定位的工具栏若放在层内会被裁剪
    const wrapper = doc.createElement("div");
    wrapper.className = "cm-md-mermaid-block";
    wrapper.setAttribute("data-record-id", this.recordId);

    const container = doc.createElement("div");
    container.className = "cm-md-mermaid-container";
    container.setAttribute("role", "graphics-document");
    container.setAttribute("data-record-id", this.recordId);

    const toolbar = doc.createElement("div");
    toolbar.className = "cm-md-mermaid-toolbar";

    const viewerButton = doc.createElement("button");
    viewerButton.type = "button";
    viewerButton.className = "cm-md-mermaid-toolbar__viewer";
    // 文档内可聚焦控件一律 tabIndex=-1（结构护栏 focusable-controls-convention 会逐文件校验字面量）
    viewerButton.tabIndex = -1;
    viewerButton.disabled = true;

    const graphicalEditButton = doc.createElement("button");
    graphicalEditButton.type = "button";
    graphicalEditButton.className = "cm-md-mermaid-toolbar__graphical-edit";
    // The configurable editor shortcut acts on the selection, not this record-specific button.
    graphicalEditButton.tabIndex = -1;
    graphicalEditButton.disabled = true;

    const sourceEditButton = doc.createElement("button");
    sourceEditButton.type = "button";
    sourceEditButton.className = "cm-md-mermaid-toolbar__source-edit";
    sourceEditButton.tabIndex = -1;

    toolbar.append(viewerButton, graphicalEditButton, sourceEditButton);
    wrapper.append(container, toolbar);

    const isDark = documentIsDark(doc);

    // 渲染加载中骨架屏占位
    container.innerHTML =
      '<div class="cm-md-mermaid-loading"><div class="cm-md-mermaid-loading__spinner"></div><span></span></div>';
    const canOpenGraphical = (ports: SyntaxPluginHostPorts): boolean =>
      !view.state.readOnly &&
      Boolean(ports.openGraphicalCodeBlockEditor) &&
      (ports.canOpenGraphicalCodeBlockEditor?.(view.state, this.recordId) ?? true);
    let inspecting = false;
    let graphicalSupported: boolean | undefined;
    let inspectionReason: (() => string) | undefined;
    let renderErrorMessage: (() => string) | undefined;
    let disposed = false;
    // This closure belongs to the DOM, so reprojecting the widget keeps its viewer owner.
    let activeViewer: MermaidViewerOwner | undefined;
    let openingViewer = false;

    const forgetViewer = (owner: MermaidViewerOwner): MediaViewerHandle | undefined => {
      const handle = owner.handle;
      owner.handle = undefined;
      owner.closed = true;
      if (activeViewer === owner) activeViewer = undefined;
      return handle;
    };

    const refresh = (): void => {
      const ports = readHostPorts();
      const canRevealSource = !view.state.readOnly && Boolean(ports.revealCodeBlockSource);
      const canEditFence = canOpenGraphical(ports);
      const unsupported = graphicalSupported === false;
      const focused = doc.activeElement;

      viewerButton.hidden = !ports.openMediaViewer;
      viewerButton.disabled = viewerButton.hidden || !renderedSvgByDom.get(container)?.trim();
      graphicalEditButton.hidden = !canEditFence || (unsupported && canRevealSource);
      graphicalEditButton.disabled = !canEditFence || graphicalSupported !== true;
      sourceEditButton.hidden = !canRevealSource || (canEditFence && !unsupported);
      sourceEditButton.disabled = sourceEditButton.hidden;

      container.setAttribute("aria-label", text("diagramLabel", "Mermaid 图表"));
      viewerButton.setAttribute("aria-label", text("viewAria", "放大查看图表"));
      viewerButton.title = viewerButton.textContent = text("view", "查看");
      graphicalEditButton.setAttribute("aria-label", text("editAria", "图形编辑图表"));
      graphicalEditButton.title = graphicalEditButton.textContent = text("edit", "编辑");
      sourceEditButton.textContent = text("editSource", "编辑源码");
      sourceEditButton.title = canEditFence ? (inspectionReason?.() ?? "") : "";
      const loading = container.querySelector(".cm-md-mermaid-loading span");
      if (loading) loading.textContent = text("loading", "正在渲染图表...");
      const errorTitle = container.querySelector(".cm-md-mermaid-error__title");
      if (errorTitle) errorTitle.textContent = text("parseError", "Mermaid 图表解析错误");
      const errorMessage = container.querySelector(".cm-md-mermaid-error__message");
      if (errorMessage) errorMessage.textContent = renderErrorMessage?.() ?? "";
      const errorHint = container.querySelector(".cm-md-mermaid-error__hint");
      if (errorHint) {
        errorHint.textContent = canRevealSource
          ? text("editErrorSource", "点击卡片进入源码编辑")
          : "";
      }

      if (
        [viewerButton, graphicalEditButton, sourceEditButton].some(
          (button) => button === focused && (button.hidden || button.disabled),
        )
      ) {
        // Restore editor focus after CodeMirror completes the DOM update, without stealing focus.
        queueMicrotask(() => {
          if (!disposed && (doc.activeElement === focused || doc.activeElement === doc.body))
            view.focus();
        });
      }

      if (canEditFence && !inspecting) {
        inspecting = true;
        // Inspection is source-specific. Store its message lookup so later locales need no reparse.
        void mermaidGraphicalEditor
          .inspect(this.code, (key, fallback) => {
            inspectionReason = () => readTranslator()?.(key, fallback) ?? fallback;
            return fallback;
          })
          .then((result) => {
            if (disposed) return;
            graphicalSupported = result.supported;
            refresh();
          })
          .catch((error: unknown) => {
            if (disposed) return;
            graphicalSupported = false;
            inspectionReason = () =>
              error instanceof Error ? error.message : text("unsupported", "此图表不支持图形编辑");
            refresh();
          });
      }
    };

    const renderError = (message: () => string): void => {
      renderErrorMessage = message;
      container.innerHTML = "";
      container.classList.add("cm-md-mermaid--has-error");
      renderedSvgByDom.delete(container);

      const errorCard = doc.createElement("div");
      errorCard.className = "cm-md-mermaid-error";

      const title = doc.createElement("div");
      title.className = "cm-md-mermaid-error__title";

      const msg = doc.createElement("pre");
      msg.className = "cm-md-mermaid-error__message";

      const hint = doc.createElement("div");
      hint.className = "cm-md-mermaid-error__hint";

      errorCard.append(title, msg, hint);
      container.append(errorCard);
      refresh();
    };

    // Each theme render gets a generation token so an older queued light render
    // cannot overwrite the latest dark SVG (or vice versa).
    const renderState: MermaidDomRenderState = {
      generation: 0,
      refresh,
      dispose: () => {
        disposed = true;
        if (activeViewer) forgetViewer(activeViewer)?.close({ restoreFocus: false });
      },
      render: (nextIsDark) => {
        const generation = ++renderState.generation;
        void renderMermaidSvg(this.code, nextIsDark)
          .then(({ svg, error }) => {
            if (generation !== renderState.generation) return;
            if (error) {
              renderError(() => error);
            } else {
              renderErrorMessage = undefined;
              container.innerHTML = "";
              container.classList.remove("cm-md-mermaid--has-error");
              container.innerHTML = svg;
              renderedSvgByDom.set(container, svg);
              refresh();
            }
            scheduleHeightMeasure(view, `mermaid-${this.recordId}`);
          })
          .catch((err: unknown) => {
            if (generation !== renderState.generation) return;
            const errorMsg = err instanceof Error ? err.message : String(err);
            renderError(() => `${text("loadFailed", "模块加载失败")} ${errorMsg}`);
            scheduleHeightMeasure(view, `mermaid-${this.recordId}`);
          });
      },
    };
    renderStateByWrapper.set(wrapper, renderState);
    observeDocumentTheme(doc, wrapper);
    refresh();
    renderState.render(isDark);

    // 点击语义：只读查看（不改选区、不进入源码态）
    let pointerDownAt: { readonly x: number; readonly y: number } | null = null;
    let dragDistance = 0;

    container.addEventListener("mousedown", (event) => {
      // 阻止默认选区/焦点副作用；**不再** dispatch 选区（这是“单击即掉进源码”的原主因）
      event.preventDefault();
      event.stopPropagation();
    });

    container.addEventListener("pointerdown", (event) => {
      pointerDownAt = { x: event.clientX, y: event.clientY };
      dragDistance = 0;
    });

    container.addEventListener("pointermove", (event) => {
      if (!pointerDownAt) {
        return;
      }
      dragDistance = Math.max(
        dragDistance,
        Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y),
      );
    });

    /**
     * 打开共享查看器（单击块体与工具栏按钮两处共用）。
     * 未渲染出 SVG（加载中 / 空围栏 / 渲染失败）时为 no-op。
     */
    const openViewer = (): void => {
      const svg = renderedSvgByDom.get(container);
      const ports = readHostPorts();
      if (disposed || openingViewer || !svg?.trim() || !ports.openMediaViewer) {
        return;
      }

      const previous = activeViewer;
      const previousHandle = previous?.handle;
      let owner: MermaidViewerOwner = { handle: undefined, closed: false };
      let opened: MediaViewerHandle;
      openingViewer = true;
      try {
        opened = ports.openMediaViewer({
          document: doc,
          host: wrapper,
          content: { kind: "svg", svg, label: text("diagramLabel", "Mermaid 图表") },
          // Fit the whole diagram so tall flowcharts and wide sequences stay in view.
          fit: "contain",
          zoomPan: {},
          takeFocus: true,
          restoreFocus: () => {
            if (owner.closed) return;
            const restoreFocus = activeViewer === owner && !disposed && !openingViewer;
            forgetViewer(owner);
            if (restoreFocus) view.focus();
          },
        });
      } finally {
        openingViewer = false;
      }

      if (previous && opened === previousHandle) {
        // A host may notify through either open call when it reuses a live handle.
        const closedDuringOpen = owner.closed || previous.closed;
        owner = previous;
        if (closedDuringOpen) {
          forgetViewer(owner);
          if (!disposed) view.focus();
        }
        return;
      }
      if (!owner.closed) owner.handle = opened;
      if (disposed) {
        // A host can synchronously unmount the widget while opening its viewer.
        forgetViewer(owner)?.close({ restoreFocus: false });
        return;
      }
      activeViewer = owner.closed ? undefined : owner;
      // Let the opener transfer focus within the modal stack before retiring the old handle.
      if (previous) forgetViewer(previous)?.close({ restoreFocus: false });
    };

    container.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!shouldOpenViewerFromClick(event.detail, dragDistance)) {
        return;
      }
      const svg = renderedSvgByDom.get(container);
      if (!svg) {
        // 仅**渲染失败**才是“无意可看 ⇒ 单击进入编辑”的有意例外；
        // 加载中（骨架屏）必须不产生任何副作用——否则在 mermaid 动态 import 窗口里
        // 单击会把用户推进源码态，正是本特性要消除的“点击即掉进源码”。
        if (!view.state.readOnly && container.classList.contains("cm-md-mermaid--has-error")) {
          revealSource();
        }
        return;
      }
      openViewer();
    });

    viewerButton.addEventListener("mousedown", (event) => event.stopPropagation());
    viewerButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openViewer();
    });

    graphicalEditButton.addEventListener("mousedown", (event) => event.stopPropagation());
    graphicalEditButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const ports = readHostPorts();
      if (disposed || graphicalEditButton.disabled || !canOpenGraphical(ports)) return;
      ports.openGraphicalCodeBlockEditor?.({
        providerId: mermaidGraphicalEditor.id,
        target: { kind: "record", recordId: this.recordId },
      });
    });
    const revealSource = () => {
      if (!disposed && !view.state.readOnly) {
        readHostPorts().revealCodeBlockSource?.({ recordId: this.recordId });
      }
    };
    sourceEditButton.addEventListener("mousedown", (event) => event.stopPropagation());
    sourceEditButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!sourceEditButton.disabled) revealSource();
    });

    return wrapper;
  }

  override destroy(dom: HTMLElement): void {
    if (!dom || typeof dom.querySelector !== "function") {
      return;
    }
    stopObservingDocumentTheme(dom.ownerDocument, dom);
    const renderState = renderStateByWrapper.get(dom);
    renderStateByWrapper.delete(dom);
    if (renderState) {
      renderState.generation++;
      renderState.dispose();
    }
    const view =
      EditorView.findFromDOM(dom) ??
      (typeof dom.closest === "function" && dom.closest(".cm-editor")
        ? EditorView.findFromDOM(dom.closest(".cm-editor") as HTMLElement)
        : null);
    if (view) {
      scheduleHeightMeasure(view, `mermaid-destroy-${this.recordId}`);
    }
  }

  override get estimatedHeight(): number {
    return 180;
  }

  /** 块体内部事件不交给 CM6（否则点击会按坐标把光标放到块边界 → 触发激活态）。 */
  override ignoreEvent(_event: Event): boolean {
    return true;
  }
}

/**
 * 构建 Mermaid 图表的 WYSIWYG 布局装饰。
 */
export function buildMermaidLayoutDecorations(
  record: MarkdownRangeRecord,
  _state: EditorState,
  context?: { active: boolean; selected: boolean },
): readonly Range<Decoration>[] {
  const meta = (record.metadata?.mermaid ??
    (record as unknown as Record<string, unknown>).mermaid) as MermaidMetadata | undefined;

  if (!meta) {
    return [];
  }

  const active = context?.active ?? false;
  const decorations: Range<Decoration>[] = [];

  if (active) {
    // 激活态：原位展开原始多行 Markdown 源码供直接输入编辑
    if (meta.openingMarkerRange) {
      decorations.push(
        Decoration.mark({
          class: "cm-md-marker cm-md-marker--mermaid",
          wysiwygRecordId: record.id,
          wysiwygRole: "mermaid-marker",
        }).range(meta.openingMarkerRange.from, meta.openingMarkerRange.to),
      );
    }
    if (meta.closingMarkerRange) {
      decorations.push(
        Decoration.mark({
          class: "cm-md-marker cm-md-marker--mermaid",
          wysiwygRecordId: record.id,
          wysiwygRole: "mermaid-marker",
        }).range(meta.closingMarkerRange.from, meta.closingMarkerRange.to),
      );
    }
  } else {
    // 非激活态：整块替换为渲染出的 Mermaid SVG 矢量图表
    decorations.push(
      Decoration.replace({
        widget: new MermaidBlockWidget(record.id, meta.code, record.fullRange.from),
        // The host renderer normalizes full-block replacement boundaries.
        block: true,
        wysiwygRecordId: record.id,
        wysiwygRole: "mermaid-block-widget",
      }).range(record.fullRange.from, record.fullRange.to),
    );
  }

  return decorations;
}
