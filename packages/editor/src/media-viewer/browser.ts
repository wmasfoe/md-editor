/**
 * @file browser.ts
 * @description 媒体查看器的**浏览器适配层**：真实 DOM 构建、样式注入、键盘/指针接线、
 * 手柄登记与销毁。会话逻辑在 `session.ts`（node 可测），本文件只做"把语义端口接到真实 DOM"。
 *
 * 契约见[视口与生命周期 AC16](../../../../docs/agent/specs/mermaid_media_viewer_acceptance.md#视口与生命周期-ac16)。
 * 关键实现约束（每条都对应一次评审结论）：
 * - 浮层挂在 `document.body` ⇒ 样式必须**无祖先前缀**且由模块自持注入（宿主样式表前缀永不命中）；
 * - SVG 内容必须**先经 `rewriteSvgIds` 隔离 id** 再注入（否则浮层 `<style>` 为文档级作用域，
 *   会泄漏回正文 SVG 并丢失字体/填充）；
 * - 手柄按 **host DOM** 键控（模块级 `WeakMap`）：CM6 复用 DOM 时会丢弃旧 widget 实例且**不调用其
 *   `destroy`**，实例字段持手柄必然泄漏；
 * - 键盘监听注册在 `document` 的**捕获相**：Escape 只关浮层（HeadlessUI 的 Escape 门是
 *   `!preventedDefault` 且注册在 window 冒泡相 ⇒ "栈式"机制上不成立）；`Mod+K` 关自身但不消费事件。
 */
import type {
  EditorMessageTranslator,
  MediaViewerContent,
  MediaViewerHandle,
  MediaViewerOpenOptions,
} from "@md-editor/plugin-sdk/syntax";
import { createMediaViewerSession, type MediaViewerKeyEvent } from "./session.ts";
import {
  ensureViewerStyleElement,
  type ViewerStyleElement,
  type ViewerStylePort,
} from "./styles.ts";
import { rewriteSvgIds } from "./svg-id.ts";
import { showViewerModal, tryFocus, viewerOpener } from "./modal.ts";
import { createMediaViewerRegistry } from "./registry.ts";
import type { ViewerTransform } from "./zoom-pan.ts";

// 插件请求只包含 SDK 字段。翻译由宿主端口注入，内置查看器也可直接使用。
interface ViewerOptions extends MediaViewerOpenOptions {
  readonly translate?: EditorMessageTranslator | undefined;
}

/** 模块级 host 键控登记表（唯一所有权来源；生命周期逻辑见 `registry.ts` 的单测）。 */
const registry = createMediaViewerRegistry<MediaViewerHandle>();

/** 测量浮层可视区域（缓存于 `openMediaViewer`，由 ResizeObserver 刷新）。 */
function measureRootSize(root: HTMLElement): { readonly width: number; readonly height: number } {
  const rect = root.getBoundingClientRect();
  return { width: Math.max(rect.width, 1), height: Math.max(rect.height, 1) };
}

/** 模块级实例计数器：为每次注入的 SVG 生成唯一 id 前缀（比 `Math.random()` 可预测、可断言、无碰撞疑虑）。 */
let viewerInstanceCounter = 0;

/** 浮层内“拖拽 vs 单击”阈值（px）：超过即视为拖拽，结束后的 `click` 不得触发“点空白关闭”。 */
const OPEN_VIEWER_DRAG_THRESHOLD_PX = 4;

/** 构造样式注入端口（唯一需要类型断言的地方：`head.append` 接受 `Node`）。 */
function createStylePort(doc: Document): ViewerStylePort {
  return {
    getElementById: (id) => doc.getElementById(id) as ViewerStyleElement | null,
    createStyleElement: () => doc.createElement("style"),
    appendToHead: (node) => {
      doc.head.append(node as unknown as Node);
    },
  };
}

/** 内容节点的"未缩放基准尺寸"：必须与当前 transform 无关，否则缩放/平移会自我叠加。 */
/**
 * 内容节点的“未缩放基准尺寸”：必须与当前 transform 无关，否则缩放/平移会自我叠加。
 *
 * 注：`SVGSVGElement` / `HTMLImageElement` 在 node 环境不存在 ⇒ 必须先做 `typeof` 守卫，
 * 否则（`undefined instanceof` → ReferenceError）适配层根本无法在 node 里实例化。
 */
function measureIntrinsicSize(node: Element): { readonly width: number; readonly height: number } {
  if (typeof SVGSVGElement !== "undefined" && node instanceof SVGSVGElement) {
    const viewBox = node.viewBox?.baseVal;
    if (viewBox && viewBox.width > 0 && viewBox.height > 0) {
      return { width: viewBox.width, height: viewBox.height };
    }
  }
  if (
    typeof HTMLImageElement !== "undefined" &&
    node instanceof HTMLImageElement &&
    node.naturalWidth > 0 &&
    node.naturalHeight > 0
  ) {
    return { width: node.naturalWidth, height: node.naturalHeight };
  }
  const rect = node.getBoundingClientRect();
  return { width: Math.max(rect.width, 1), height: Math.max(rect.height, 1) };
}

/**
 * 把 SVG 的**布局盒**归一化到 `viewBox` 尺寸。
 *
 * 为什么必须做：mermaid 输出的根节点通常是 `width="100%"` + 内联 `style="max-width: <n>px"`，
 * 其布局盒宽度受**舞台**（`max-width: 92vw`）与内联 max-width 共同约束，与 `viewBox` 并不相等；
 * 而缩放平移数学的基准是“内容盒左上角位于视口 (x, y) 且尺寸为该盒尺寸”。盒与 viewBox 不一致时，
 * `fit:"width"` 只是数值上算对、视觉上并不铺开（曾实测只到视口宽度的 19.7%）。
 * 归一化后：盒 = viewBox，缩放语义精确；位置的“原点对齐”由 CSS 的
 * `.cm-md-media-viewer--zoom-pan .cm-md-media-viewer__media { position:absolute; top:0; left:0 }` 保证。
 */
function normalizeSvgLayoutBox(svg: Element): void {
  const viewBox =
    typeof SVGSVGElement !== "undefined" && svg instanceof SVGSVGElement
      ? svg.viewBox?.baseVal
      : undefined;
  if (!viewBox || viewBox.width <= 0 || viewBox.height <= 0) {
    return;
  }
  svg.setAttribute("width", String(viewBox.width));
  svg.setAttribute("height", String(viewBox.height));
  const styled = svg as Element & { style?: CSSStyleDeclaration };
  if (styled.style) {
    styled.style.maxWidth = "none";
    styled.style.maxHeight = "none";
  }
}

interface OverlayParts {
  readonly root: HTMLDialogElement;
  readonly stage: HTMLDivElement;
  readonly media: Element;
}

function buildOverlay(
  doc: Document,
  content: MediaViewerContent,
  zoomPanEnabled: boolean,
  onEditRequest: (() => void) | undefined,
  translate: EditorMessageTranslator | undefined,
): OverlayParts {
  const text = (key: string, fallback: string): string =>
    translate?.(`editor.mediaViewer.${key}`, fallback) ?? fallback;
  const root = doc.createElement("dialog");
  root.className = "cm-md-media-viewer";
  if (zoomPanEnabled) {
    root.classList.add("cm-md-media-viewer--zoom-pan");
  }
  // 保留现有宿主用来识别查看器的语义属性。
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", content.kind === "svg" ? content.label : content.alt);
  root.tabIndex = -1;

  const stage = doc.createElement("div");
  stage.className = "cm-md-media-viewer__stage";
  root.append(stage);

  let media: Element;
  if (content.kind === "svg") {
    // id 隔离在注入前完成：前缀唯一化 + 全部引用改写（含无空格根选择器与内联 style 值）
    const isolated = rewriteSvgIds(content.svg, `mv-${++viewerInstanceCounter}-`);
    stage.innerHTML = isolated.svg;
    media = stage.querySelector("svg") ?? stage;
    media.classList.add("cm-md-media-viewer__media", "cm-md-media-viewer__media--svg");
    normalizeSvgLayoutBox(media);
  } else {
    const image = doc.createElement("img");
    image.className = "cm-md-media-viewer__media cm-md-media-viewer__media--image";
    image.src = content.src;
    image.alt = content.alt;
    image.draggable = false;
    stage.append(image);
    media = image;
  }

  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "cm-md-media-viewer__close";
  const closeLabel = text("close", "Close");
  closeButton.setAttribute("aria-label", closeLabel);
  closeButton.title = closeLabel;
  // 注：浮层是**宿主级 UI**（挂在 `document.body`、不在 `.cm-content` 内），
  // 因此**不适用**“文档内控件必须 tabIndex=-1”的约定——恰恰相反：
  // 一个声称 `aria-modal` 的对话框里必须有可 Tab 达的控件，否则键盘用户无法抵达关闭/编辑入口。
  closeButton.textContent = "✕";
  root.append(closeButton);

  if (onEditRequest) {
    const editButton = doc.createElement("button");
    editButton.type = "button";
    editButton.className = "cm-md-media-viewer__edit";
    const editLabel = text("editSource", "Edit source");
    editButton.setAttribute("aria-label", editLabel);
    editButton.title = editLabel;
    // 同上：宿主级模态内的控件必须可键盘达
    editButton.textContent = editLabel;
    root.append(editButton);
  }

  doc.body.append(root);
  return { root, stage, media };
}

interface KeyboardBinding {
  dispose(): void;
}

function cycleFocus(root: HTMLDialogElement, backwards: boolean): void {
  const doc = root.ownerDocument;
  // macOS WebKit may skip buttons during native Tab navigation. Keep both
  // actions and any focusable SVG content in the same bounded traversal.
  const controls = [
    ...root.querySelectorAll<HTMLElement | SVGElement>("button:enabled, a[href], [tabindex]"),
  ];
  let index = controls.findIndex((node) => node === doc.activeElement);
  if (index < 0 && backwards) index = 0;
  const step = backwards ? -1 : 1;
  for (let remaining = controls.length; remaining > 0; remaining--) {
    index = (index + step + controls.length) % controls.length;
    const node = controls[index];
    if (node.tabIndex < 0 || node.matches(":disabled") || node.closest("[hidden], [inert]")) {
      continue;
    }
    if (tryFocus(doc, node)) return;
  }
  root.focus({ preventScroll: true });
}

function bindDocumentKeyDown(
  doc: Document,
  modal: ReturnType<typeof showViewerModal>,
  root: HTMLDialogElement,
  listener: (event: MediaViewerKeyEvent) => unknown,
): KeyboardBinding {
  const native = (event: KeyboardEvent): void => {
    const tab = event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (!modal.owns(event, tab || event.key === "Escape")) return;
    if (event.key === "Escape") event.stopImmediatePropagation();
    if (tab) {
      event.preventDefault();
      cycleFocus(root, event.shiftKey);
      return;
    }
    listener({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      preventDefault: () => event.preventDefault(),
    });
  };
  // 捕获相：先于 HeadlessUI 的 window 冒泡相门（其判据是 !event.defaultPrevented）
  doc.addEventListener("keydown", native, true);
  return {
    dispose: () => doc.removeEventListener("keydown", native, true),
  };
}

/**
 * 打开查看器：重复 open 先关旧句柄（防幽灵浮层），并把新句柄登记到 host 名下。
 * @internal
 */
export function openMediaViewer(options: ViewerOptions): MediaViewerHandle {
  const { document: doc, host } = options;
  const returnTo = viewerOpener(doc, host);
  // 重复 open 守卫：先关旧句柄（含其浮层 DOM 与 document 级监听），再构建新浮层
  registry.closeFor(host, { restoreFocus: false });
  ensureViewerStyleElement(createStylePort(doc));

  const { root, stage, media } = buildOverlay(
    doc,
    options.content,
    options.zoomPan !== false,
    options.onRequestEdit,
    options.translate,
  );
  // showModal 前原生 dialog 不参与布局，缩放基准必须在打开后测量。
  const modal = showViewerModal(doc, { dialog: root, host, returnTo }, options.backgroundRoot);
  const contentSize = measureIntrinsicSize(media);
  const closeButton = root.querySelector<HTMLButtonElement>(".cm-md-media-viewer__close");
  const editButton = root.querySelector<HTMLButtonElement>(".cm-md-media-viewer__edit");

  let disposeObserver: (() => void) | null = null;
  let detached = false;
  // 声明必须在会话构造**之前**：键盘端口的 `add` 在构造期同步调用（否则命中 TDZ）
  let keyboard: KeyboardBinding | null = null;
  // 视口尺寸缓存：避免滚动/拖拽时逐帧 `getBoundingClientRect`（由 ResizeObserver 回调刷新）
  let viewportSize = measureRootSize(root);
  const styledMedia = media as Element & { style: CSSStyleDeclaration };

  const session = createMediaViewerSession(
    {
      setTransform: (transform: ViewerTransform) => {
        // 只写 transform 属性（不拼接 style 字符串，避免多次调用后无界增长）
        styledMedia.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`;
      },
      setDragging: (dragging: boolean) => {
        root.classList.toggle("cm-md-media-viewer--dragging", dragging);
      },
      measureViewport: () => viewportSize,
      measureContent: () => contentSize,
      focus: () => root.focus(),
      destroy: () => {
        if (detached) {
          return;
        }
        detached = true;
        disposeObserver?.();
        disposeObserver = null;
        keyboard?.dispose();
        keyboard = null;
        modal.remove();
      },
    },
    {
      add: (listener) => {
        keyboard = bindDocumentKeyDown(doc, modal, root, listener);
      },
      remove: () => {
        keyboard?.dispose();
        keyboard = null;
      },
    },
    {
      fit: options.fit,
      zoomPan: options.zoomPan,
      takeFocus: options.takeFocus,
      onRequestEdit: options.onRequestEdit,
      restoreFocus: () => modal.restoreFocus(options.restoreFocus),
      onClose: () => {
        registry.forget(host);
      },
    },
  );

  // 拖拽状态：用于区分“拖拽平移”与“点空白关闭”。
  // 不加这一层的话：mousedown 落在图形、mouseup 落在 stage 的手势会产出一个 target 为 stage 的 click，
  // 于是“拖拽结束”被误当成“点空白”，直接把浮层关掉（评审 r5 D2）。
  let pointerDownAt: { readonly x: number; readonly y: number } | null = null;
  let pointerMoved = 0;

  // Native dismiss requests (e.g. platform Back) share the same teardown.
  root.addEventListener("cancel", (event) => {
    event.preventDefault();
    session.handle.close();
  });
  root.addEventListener("close", () => session.handle.close());
  closeButton?.addEventListener("click", () => session.handle.close({ restoreFocus: true }));
  editButton?.addEventListener("click", () => session.requestEdit());
  root.addEventListener("click", (event) => {
    // 背景区（root 本身，或缩放平移模式下与 root 重合的 stage）点击关闭。
    // 注意：`--zoom-pan` 下 stage 为 inset:0 会覆盖整屏，若只判 root 则“点空白关闭”会失效。
    // 且**拖拽后的那个 click 不算**（否则平移结束就会误关浮层）。
    if (pointerMoved > OPEN_VIEWER_DRAG_THRESHOLD_PX) {
      return;
    }
    if (event.target === root || event.target === stage) {
      session.handle.close({ restoreFocus: true });
    }
  });
  root.addEventListener("wheel", (event) => {
    session.handleWheel({
      deltaY: event.deltaY,
      clientX: event.clientX,
      clientY: event.clientY,
      preventDefault: () => event.preventDefault(),
    });
  });
  root.addEventListener("pointerdown", (event) => {
    pointerDownAt = { x: event.clientX, y: event.clientY };
    pointerMoved = 0;
    // 注：**不**用 `setPointerCapture`——实测它会改变后续指针事件路由，
    // 使浮层内按钮的 `click` 与 `dblclick` 不再落到目标元素上（AC4/AC6 回归）。
    // 拖拽越界的情形由 `pointercancel` + 指针碰撞（pointerup 在 root 上）兼容。
    session.handlePointerDown({ clientX: event.clientX, clientY: event.clientY });
  });
  root.addEventListener("pointermove", (event) => {
    if (pointerDownAt) {
      pointerMoved = Math.max(
        pointerMoved,
        Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y),
      );
    }
    session.handlePointerMove({ clientX: event.clientX, clientY: event.clientY });
  });
  root.addEventListener("pointerup", () => {
    pointerDownAt = null;
    session.handlePointerUp();
  });
  root.addEventListener("pointercancel", () => {
    pointerDownAt = null;
    session.handlePointerUp();
  });
  root.addEventListener("dblclick", () => session.handleDoubleClick());
  // 舞台空白区域拖拽时不要选中文本
  stage.addEventListener("dragstart", (event) => event.preventDefault());

  const observe =
    typeof ResizeObserver === "undefined"
      ? null
      : (target: Element, onResize: () => void) => {
          const observer = new ResizeObserver(() => onResize());
          observer.observe(target);
          return () => observer.disconnect();
        };
  if (observe) {
    disposeObserver = observe(root, () => {
      viewportSize = measureRootSize(root);
      session.handleResize();
    });
  }

  const publicHandle: MediaViewerHandle = {
    close: (closeOptions) => session.handle.close(closeOptions),
  };
  registry.set(host, publicHandle);
  return publicHandle;
}

/**
 * 关闭 registry 中属于该 host 的浮层；未登记时为幂等 no-op。
 * @internal
 */
export function closeMediaViewerFor(host: HTMLElement): void {
  registry.closeFor(host, { restoreFocus: false });
}
