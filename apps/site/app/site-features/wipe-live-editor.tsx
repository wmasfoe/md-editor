"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import { AppEditor, EditorUiProvider } from "@md-editor/app-ui";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { SiteFeaturesUiLocale } from "./copy";
import { getSampleMarkdown, SHOWCASE_SAMPLES, type ShowcaseSample } from "./showcase-samples";
import {
  noopToast,
  openLinkTarget,
  SITE_MDX_REGISTRY,
  SITE_SYNTAX_PLUGINS,
} from "./site-live-editor";
import { findFirstPlainProseOffset } from "./use-auto-wipe";
import { clamp, type LocalScrollMode } from "./use-local-scroll";

export interface WipeLiveEditorProps {
  readonly locale: SiteFeaturesUiLocale;
  readonly samples?: readonly ShowcaseSample[];
  readonly activeSampleId: string;
  readonly mdxMode?: boolean;
  readonly mode: LocalScrollMode;
  readonly animating: boolean;
  readonly animationKey: number;
  readonly isVisible: boolean;
  readonly ariaLabel: string;
  readonly onUserInteract: () => void;
  readonly onEditorsReady?: () => void;
}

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
 * 双真实编辑器 CSS clip-path 零重排纸墨扫幕画布：
 * 底层为源码层（暖墨色阶），顶层为所见即所得层（纯宣纸/炭焙面），
 * 双向同步文档内容与垂直滚动，静止态非激活层设 inert + aria-hidden 保持焦点卫生。
 */
export function WipeLiveEditor({
  locale,
  samples = SHOWCASE_SAMPLES,
  activeSampleId,
  mdxMode = false,
  mode,
  animating,
  animationKey,
  isVisible,
  ariaLabel,
  onUserInteract,
  onEditorsReady,
}: WipeLiveEditorProps) {
  const initialSample = samples.find((item) => item.id === activeSampleId) ?? samples[0];
  const initialMarkdown = initialSample ? getSampleMarkdown(initialSample, locale) : "";
  const activeIdRef = useRef(initialSample?.id);
  const draftsRef = useRef(new Map<string, string>());
  const syncingRef = useRef(false);

  const [wysiwygDocument] = useState(() =>
    createDocumentState({ markdown: initialMarkdown, mode: "wysiwyg" }),
  );
  const [sourceDocument] = useState(() =>
    createDocumentState({ markdown: initialMarkdown, mode: "source" }),
  );

  const previewLayerRef = useRef<HTMLDivElement>(null);
  const sourceLayerRef = useRef<HTMLDivElement>(null);
  const previewPortsRef = useRef<CodeMirrorEditorPorts | null>(null);
  const previewUserTouchedRef = useRef(false);
  const parkedSampleRef = useRef<string | null>(null);

  const [mountedRevision, setMountedRevision] = useState(0);
  const readyCountRef = useRef({ preview: false, source: false, notified: false });

  const notifyReadyIfBothMounted = useCallback(() => {
    const state = readyCountRef.current;
    if (!state.notified && state.preview && state.source) {
      state.notified = true;
      onEditorsReady?.();
    }
  }, [onEditorsReady]);

  const handlePreviewPortsReady = useCallback(
    (ports: CodeMirrorEditorPorts | null) => {
      previewPortsRef.current = ports;
      if (ports) {
        readyCountRef.current.preview = true;
        setMountedRevision((rev) => rev + 1);
        notifyReadyIfBothMounted();
      }
    },
    [notifyReadyIfBothMounted],
  );

  const handleSourcePortsReady = useCallback(
    (ports: CodeMirrorEditorPorts | null) => {
      if (ports) {
        readyCountRef.current.source = true;
        setMountedRevision((rev) => rev + 1);
        notifyReadyIfBothMounted();
      }
    },
    [notifyReadyIfBothMounted],
  );

  // 将所见即所得层的默认选区移离首行标题（落在正文段落起点），避免未编辑时露出 `#` 语法符；
  // 仅在编辑窗位于视口内且用户尚未点击排版正文时执行，杜绝懒挂载触发页面跳滚。
  const parkPreviewCaretOnProse = useCallback(
    (sampleId: string | undefined, force = false) => {
      const ports = previewPortsRef.current;
      const previewEl = previewLayerRef.current;
      if (!ports || !previewEl || !sampleId) return;
      if (!force && (previewUserTouchedRef.current || parkedSampleRef.current === sampleId)) return;
      if (previewEl.contains(document.activeElement)) return;
      const rect = previewEl.getBoundingClientRect();
      if (rect.top < -40 || rect.top > window.innerHeight - 120) return;

      const offset = findFirstPlainProseOffset(wysiwygDocument.getSnapshot().markdown);
      parkedSampleRef.current = sampleId;
      ports.setSelection(offset, offset);
    },
    [wysiwygDocument],
  );

  useEffect(() => {
    if (!isVisible && mode !== "preview") return;
    parkPreviewCaretOnProse(activeIdRef.current);
  }, [isVisible, mode, mountedRevision, parkPreviewCaretOnProse]);

  // 切换示例文稿：保存当前草稿并同步更新双份 DocumentState。
  useEffect(() => {
    const nextSample = samples.find((item) => item.id === activeSampleId);
    if (!nextSample || nextSample.id === activeIdRef.current) return;

    const currentMarkdown = wysiwygDocument.getSnapshot().markdown;
    if (activeIdRef.current) draftsRef.current.set(activeIdRef.current, currentMarkdown);
    const original = getSampleMarkdown(nextSample, locale);
    const markdown = draftsRef.current.get(nextSample.id) ?? original;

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

    activeIdRef.current = nextSample.id;
    previewUserTouchedRef.current = false;
    parkedSampleRef.current = null;
    parkPreviewCaretOnProse(nextSample.id, true);
  }, [activeSampleId, locale, parkPreviewCaretOnProse, samples, sourceDocument, wysiwygDocument]);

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
        parkedSampleRef.current = null;
        parkPreviewCaretOnProse(activeIdRef.current);
      }, delay),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [mdxMode, mountedRevision, parkPreviewCaretOnProse, wysiwygDocument]);

  // 2. 双向垂直滚动同步：领导者锁防止回环抖动，且编辑器内滚立即打断自动扫幕。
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
      onUserInteract();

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
  }, [mountedRevision, onUserInteract]);

  // 3. 静止态非激活层设置 inert + aria-hidden，保持焦点卫生与读屏语义。
  useEffect(() => {
    const preview = previewLayerRef.current;
    const source = sourceLayerRef.current;
    const hidePreview = mode === "source";
    const hideSource = mode === "preview";

    if (preview) {
      preview.inert = hidePreview;
      if (hidePreview) preview.setAttribute("aria-hidden", "true");
      else preview.removeAttribute("aria-hidden");
    }
    if (source) {
      source.inert = hideSource;
      if (hideSource) source.setAttribute("aria-hidden", "true");
      else source.removeAttribute("aria-hidden");
    }
  }, [mode]);

  const markPreviewTouched = useCallback(() => {
    previewUserTouchedRef.current = true;
    onUserInteract();
  }, [onUserInteract]);

  const language = locale === "zh" ? "zh-CN" : "en";

  return (
    <div className="sf-wipe sf-editor-theme">
      {/* 底层：完整源码面（暖墨色阶） */}
      <div
        ref={sourceLayerRef}
        className="sf-wipe__layer sf-wipe__layer--source"
        data-wipe-layer="source"
        onPointerDown={onUserInteract}
        onFocusCapture={onUserInteract}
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
            onRendererPortsChange={handleSourcePortsReady}
            openLinkTarget={openLinkTarget}
          />
        </EditorUiProvider>
      </div>

      {/* 顶层：完整所见即所得面（通过 clip-path 从左向右扫入、反向扫出） */}
      <div
        ref={previewLayerRef}
        className="sf-wipe__layer sf-wipe__layer--preview"
        data-wipe-layer="preview"
        onPointerDown={markPreviewTouched}
        onFocusCapture={markPreviewTouched}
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
            onRendererPortsChange={handlePreviewPortsReady}
            openLinkTarget={openLinkTarget}
          />
        </EditorUiProvider>
      </div>

      {/* 扫动前沿纸边：仅在扫幕进行期间挂载，到达终态即刻卸载。 */}
      {animating ? (
        <div
          key={animationKey}
          className={
            mode === "preview"
              ? "sf-wipe__edge sf-wipe__edge--ltr"
              : "sf-wipe__edge sf-wipe__edge--rtl"
          }
          aria-hidden="true"
        >
          <span className="sf-wipe__edge-trail" />
          <span className="sf-wipe__edge-line" />
        </div>
      ) : null}
    </div>
  );
}
