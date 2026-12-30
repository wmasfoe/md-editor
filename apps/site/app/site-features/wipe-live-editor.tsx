"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import { AppEditor, EditorUiProvider } from "@md-editor/app-ui";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { getSiteFeaturesCopy, type SiteFeaturesUiLocale } from "./copy";
import {
  getSampleFilename,
  getSampleMarkdown,
  getSampleTitle,
  SHOWCASE_SAMPLES,
  type ShowcaseSample,
} from "./showcase-samples";
import {
  noopToast,
  openLinkTarget,
  ShowcaseIcon,
  SITE_MDX_REGISTRY,
  SITE_SYNTAX_PLUGINS,
} from "./site-live-editor";
import { clamp } from "./use-local-scroll";
import { resolveWipeState, type WipeController } from "./use-wipe-scroll";
import "./wipe-live-editor.css";

export interface WipeLiveEditorProps {
  readonly locale: SiteFeaturesUiLocale;
  readonly samples?: readonly ShowcaseSample[];
  readonly mdxMode?: boolean;
  readonly layout: "workspace" | "document";
  readonly ariaLabel: string;
  readonly handleAriaLabel: string;
  readonly controller: WipeController;
}

const KEY_STEP = 5;
const KEY_SHIFT_STEP = 15;
const SCROLL_SYNC_RELEASE_MS = 80;

function syncDocumentContent(from: DocumentState, to: DocumentState) {
  const markdown = from.getSnapshot().markdown;
  if (markdown === to.getSnapshot().markdown) return;
  to.replaceDocument(
    {
      markdown,
      savedMarkdown: markdown,
      filePath: null,
      mode: to.getSnapshot().mode,
      replaceIntent: "same",
    },
    { kind: "command", commandId: "wipe.sync" },
  );
}

/**
 * 双真实编辑器 CSS clip-path 零重排幕布：
 * 底层为所见即所得（左），顶层为源码（右，通过 --sf-wipe-x 裁切），
 * 双向同步文档内容与垂直滚动，并支持指针拖拽与键盘微调分割线。
 */
export function WipeLiveEditor({
  locale,
  samples = SHOWCASE_SAMPLES,
  mdxMode = false,
  layout,
  ariaLabel,
  handleAriaLabel,
  controller,
}: WipeLiveEditorProps) {
  const copy = getSiteFeaturesCopy(locale).liveEditor;
  const [activeId, setActiveId] = useState(samples[0]?.id);
  const activeSample = samples.find((item) => item.id === activeId);
  const initialMarkdown = activeSample ? getSampleMarkdown(activeSample, locale) : "";
  const draftsRef = useRef(new Map<string, string>());
  const syncingRef = useRef(false);

  const [wysiwygDocument] = useState(() =>
    createDocumentState({ markdown: initialMarkdown, mode: "wysiwyg" }),
  );
  const [sourceDocument] = useState(() =>
    createDocumentState({ markdown: initialMarkdown, mode: "source" }),
  );

  const wipeBoxRef = useRef<HTMLDivElement>(null);
  const previewLayerRef = useRef<HTMLDivElement>(null);
  const sourceLayerRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);

  const draggingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragRafRef = useRef(0);
  const pendingDragXRef = useRef(0);

  const [mountedRevision, setMountedRevision] = useState(0);
  const handlePortsReady = useCallback((ports: CodeMirrorEditorPorts | null) => {
    if (ports) setMountedRevision((rev) => rev + 1);
  }, []);

  // 1. 双向内容同步：仅响应用户编辑发出的 content 事务，避免同步回环。
  useEffect(() => {
    const pairs: readonly [DocumentState, DocumentState][] = [
      [wysiwygDocument, sourceDocument],
      [sourceDocument, wysiwygDocument],
    ];
    const unsubscribers = pairs.map(([from, to]) =>
      from.subscribeTransitions((event) => {
        if (syncingRef.current) return;
        if (event.transition.kind !== "content") return;
        syncingRef.current = true;
        try {
          syncDocumentContent(from, to);
        } finally {
          syncingRef.current = false;
        }
      }),
    );
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [sourceDocument, wysiwygDocument]);

  // 1b. 生产包多编辑器同帧冷启动时，Turbopack 内联 optional-modules 回调可能只刷新
  // 最后挂载的视图。若 MDX 预览层尚未完成组件投影，等待解析器就绪后原地刷新一次。
  useEffect(() => {
    if (!mdxMode || mountedRevision === 0) return;
    if (previewLayerRef.current?.querySelector(".cm-md-mdx-widget--callout")) return;

    const timers = [120, 320, 750].map((delay) =>
      window.setTimeout(() => {
        const preview = previewLayerRef.current;
        if (!preview || preview.querySelector(".cm-md-mdx-widget--callout")) return;
        if (preview.contains(document.activeElement)) return;
        const markdown = wysiwygDocument.getSnapshot().markdown;
        syncingRef.current = true;
        try {
          wysiwygDocument.replaceDocument(
            {
              markdown,
              savedMarkdown: markdown,
              filePath: null,
              mode: "wysiwyg",
              replaceIntent: "same",
            },
            { kind: "command", commandId: "wipe.mdx-refresh" },
          );
        } finally {
          syncingRef.current = false;
        }
      }, delay),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [mdxMode, mountedRevision, wysiwygDocument]);

  // 2. 双向垂直滚动同步：领导者锁防止回环抖动，且编辑器内滚触发手动接管。
  useEffect(() => {
    const previewScroller = previewLayerRef.current?.querySelector<HTMLElement>(".cm-scroller");
    const sourceScroller = sourceLayerRef.current?.querySelector<HTMLElement>(".cm-scroller");
    if (!previewScroller || !sourceScroller) return;

    let leader: HTMLElement | null = null;
    let releaseTimer = 0;

    const scheduleRelease = () => {
      if (releaseTimer) window.clearTimeout(releaseTimer);
      releaseTimer = window.setTimeout(() => {
        leader = null;
        releaseTimer = 0;
      }, SCROLL_SYNC_RELEASE_MS);
    };

    const syncScroll = (from: HTMLElement, to: HTMLElement) => {
      if (syncingRef.current) return;
      if (leader && leader !== from) return;
      leader = from;
      scheduleRelease();
      controller.takeOver();

      const maxTarget = Math.max(0, to.scrollHeight - to.clientHeight);
      const nextTop = clamp(from.scrollTop, 0, maxTarget);
      if (Math.abs(to.scrollTop - nextTop) > 0.5) {
        to.scrollTop = nextTop;
      }
    };

    const onPreviewScroll = () => syncScroll(previewScroller, sourceScroller);
    const onSourceScroll = () => syncScroll(sourceScroller, previewScroller);

    previewScroller.addEventListener("scroll", onPreviewScroll, { passive: true });
    sourceScroller.addEventListener("scroll", onSourceScroll, { passive: true });

    return () => {
      previewScroller.removeEventListener("scroll", onPreviewScroll);
      sourceScroller.removeEventListener("scroll", onSourceScroll);
      if (releaseTimer) window.clearTimeout(releaseTimer);
    };
  }, [controller, mountedRevision]);

  // 3. 同步无障碍状态与终态焦点卫生（不触发 React 重渲染）。
  const syncLayerA11y = useCallback((split: number) => {
    const clamped = clamp(split, 0, 100);
    const state = resolveWipeState(clamped);
    const rounded = Math.round(clamped);
    const preview = previewLayerRef.current;
    const source = sourceLayerRef.current;
    const handle = handleRef.current;

    if (preview) {
      const hidden = state === "source";
      preview.inert = hidden;
      if (hidden) preview.setAttribute("aria-hidden", "true");
      else preview.removeAttribute("aria-hidden");
    }
    if (source) {
      const hidden = state === "preview";
      source.inert = hidden;
      if (hidden) source.setAttribute("aria-hidden", "true");
      else source.removeAttribute("aria-hidden");
    }
    if (handle) {
      handle.setAttribute("aria-valuenow", String(rounded));
      handle.tabIndex = state === "split" ? 0 : -1;
    }
  }, []);

  useEffect(() => {
    syncLayerA11y(controller.getSplit());
    return controller.subscribe((split) => syncLayerA11y(split));
  }, [controller, syncLayerA11y]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      if (dragRafRef.current) window.cancelAnimationFrame(dragRafRef.current);
    };
  }, []);

  // 4. 分割把手指针拖拽（Pointer Capture + window 监听 + rAF 合并，保证 WebKit/触控可靠）。
  const commitDragAtClientX = useCallback(
    (clientX: number) => {
      const box = wipeBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
      controller.setManualSplit(next);
    },
    [controller],
  );

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      dragCleanupRef.current?.();

      const target = event.currentTarget;
      const pointerId = event.pointerId;
      draggingRef.current = true;
      if (dividerRef.current) dividerRef.current.dataset.dragging = "true";
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // 部分合成指针环境不支持 capture，依靠下方 window 级监听兜底。
      }
      commitDragAtClientX(event.clientX);

      const onMove = (moveEvent: globalThis.PointerEvent) => {
        if (!draggingRef.current || moveEvent.pointerId !== pointerId) return;
        pendingDragXRef.current = moveEvent.clientX;
        if (!dragRafRef.current) {
          dragRafRef.current = window.requestAnimationFrame(() => {
            dragRafRef.current = 0;
            if (draggingRef.current) commitDragAtClientX(pendingDragXRef.current);
          });
        }
      };

      const stopDrag = (endEvent?: globalThis.PointerEvent) => {
        if (endEvent && endEvent.pointerId !== pointerId) return;
        if (endEvent && endEvent.type === "pointerup" && draggingRef.current) {
          // 若松手快于下一帧 rAF，补齐最终落点避免丢弃末尾位移。
          commitDragAtClientX(endEvent.clientX);
        }
        draggingRef.current = false;
        if (dragRafRef.current) {
          window.cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = 0;
        }
        if (dividerRef.current) delete dividerRef.current.dataset.dragging;
        if (target.hasPointerCapture?.(pointerId)) {
          try {
            target.releasePointerCapture(pointerId);
          } catch {
            // ignore
          }
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stopDrag);
        window.removeEventListener("pointercancel", stopDrag);
        dragCleanupRef.current = null;
      };

      dragCleanupRef.current = () => stopDrag();
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", stopDrag, { passive: true });
      window.addEventListener("pointercancel", stopDrag, { passive: true });
    },
    [commitDragAtClientX],
  );

  // 5. 分割把手键盘操作（±5%、Shift ±15%、Home 0%、End 100%）。
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const current = controller.getSplit();
      const step = event.shiftKey ? KEY_SHIFT_STEP : KEY_STEP;
      let next: number | null = null;

      if (event.key === "ArrowLeft") next = clamp(current - step, 0, 100);
      else if (event.key === "ArrowRight") next = clamp(current + step, 0, 100);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = 100;

      if (next === null) return;
      event.preventDefault();
      controller.setManualSplit(next);

      // 若键盘直达终态导致把手淡出不可聚焦，将焦点温和移交至顶栏当前模式按钮。
      if (resolveWipeState(next) !== "split") {
        const demo = wipeBoxRef.current?.closest(".sf-editor-demo");
        const activeRadio = demo?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
        activeRadio?.focus({ preventScroll: true });
      }
    },
    [controller],
  );

  function selectSample(sample: ShowcaseSample) {
    if (activeId === sample.id) return;
    const currentMarkdown = wysiwygDocument.getSnapshot().markdown;
    if (activeId) draftsRef.current.set(activeId, currentMarkdown);
    const original = getSampleMarkdown(sample, locale);
    const markdown = draftsRef.current.get(sample.id) ?? original;

    syncingRef.current = true;
    try {
      wysiwygDocument.replaceDocument(
        {
          markdown,
          savedMarkdown: original,
          filePath: null,
          mode: "wysiwyg",
          replaceIntent: "different",
        },
        { kind: "command", commandId: "sample.switch" },
      );
      sourceDocument.replaceDocument(
        {
          markdown,
          savedMarkdown: original,
          filePath: null,
          mode: "source",
          replaceIntent: "different",
        },
        { kind: "command", commandId: "sample.switch" },
      );
    } finally {
      syncingRef.current = false;
    }
    setActiveId(sample.id);
  }

  function sampleButtons(mobile: boolean) {
    return samples.map((sample) => {
      const active = sample.id === activeId;
      return (
        <button
          key={sample.id}
          type="button"
          onClick={() => selectSample(sample)}
          className={mobile ? "sf-live-editor__mobile-tab" : "sf-live-editor__sample"}
          data-active={active || undefined}
          aria-current={active || undefined}
        >
          <ShowcaseIcon iconKey={sample.iconKey} className="sf-live-editor__sample-icon" />
          <span>{mobile ? getSampleTitle(sample, locale) : getSampleFilename(sample, locale)}</span>
        </button>
      );
    });
  }

  const language = locale === "zh" ? "zh-CN" : "en";
  const initialSplitRounded = Math.round(clamp(controller.getSplit(), 0, 100));
  const initialTabIndex = resolveWipeState(controller.getSplit()) === "split" ? 0 : -1;

  const wipeCanvas = (
    <div
      ref={wipeBoxRef}
      className={layout === "document" ? "sf-wipe sf-wipe--document" : "sf-wipe sf-wipe--workspace"}
    >
      <div
        ref={previewLayerRef}
        className="sf-wipe__layer sf-wipe__layer--preview"
        data-wipe-layer="preview"
      >
        <EditorUiProvider markdown={initialMarkdown} showToast={noopToast}>
          <AppEditor
            document={wysiwygDocument}
            plugins={SITE_SYNTAX_PLUGINS}
            theme={{ typography: { fontSize: 15 } }}
            codeBlockLineNumbers
            showInlineStyleMarkers={false}
            mdxMode={mdxMode}
            mdxComponents={mdxMode ? SITE_MDX_REGISTRY : undefined}
            className="site-live-editor-cm"
            ariaLabel={ariaLabel}
            language={language}
            onRendererPortsChange={handlePortsReady}
            openLinkTarget={openLinkTarget}
          />
        </EditorUiProvider>
      </div>

      <div
        ref={sourceLayerRef}
        className="sf-wipe__layer sf-wipe__layer--source"
        data-wipe-layer="source"
      >
        <EditorUiProvider markdown={initialMarkdown} showToast={noopToast}>
          <AppEditor
            document={sourceDocument}
            plugins={SITE_SYNTAX_PLUGINS}
            theme={{ typography: { fontSize: 15 } }}
            codeBlockLineNumbers
            showInlineStyleMarkers={false}
            mdxMode={mdxMode}
            mdxComponents={mdxMode ? SITE_MDX_REGISTRY : undefined}
            className="site-live-editor-cm"
            ariaLabel={ariaLabel}
            language={language}
            onRendererPortsChange={handlePortsReady}
            openLinkTarget={openLinkTarget}
          />
        </EditorUiProvider>
      </div>

      <div ref={dividerRef} className="sf-wipe__divider">
        <div
          ref={handleRef}
          className="sf-wipe__handle"
          role="separator"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={initialSplitRounded}
          aria-label={handleAriaLabel}
          tabIndex={initialTabIndex}
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
        >
          <span className="sf-wipe__line" aria-hidden="true" />
          <span className="sf-wipe__pill" aria-hidden="true">
            <span className="sf-wipe__grip" />
            <span className="sf-wipe__grip" />
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="sf-live-editor sf-editor-theme">
      {layout === "document" ? (
        <div className="sf-live-editor__document">
          <div className="sf-live-editor__doc-body sf-live-editor__doc-body--wipe">
            {wipeCanvas}
          </div>
        </div>
      ) : (
        <div className="sf-live-editor__workspace">
          <aside className="sf-live-editor__sidebar">
            <p className="sf-live-editor__sidebar-head">{copy.samplesTitle}</p>
            <nav className="sf-live-editor__samples" aria-label={copy.samplesTitle}>
              {sampleButtons(false)}
            </nav>
          </aside>
          <div className="sf-live-editor__main">
            <nav className="sf-live-editor__mobile-tabs" aria-label={copy.samplesTitle}>
              {sampleButtons(true)}
            </nav>
            <div className="sf-live-editor__canvas sf-live-editor__canvas--wipe">{wipeCanvas}</div>
          </div>
        </div>
      )}
    </div>
  );
}
