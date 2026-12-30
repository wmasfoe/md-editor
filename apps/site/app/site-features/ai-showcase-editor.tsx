"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import { AppEditor, EditorUiProvider } from "@md-editor/app-ui";
import { type CodeMirrorEditorPorts, type SuggestionAcceptedEvent } from "@md-editor/editor";
import {
  SHOWCASE_AI_FLOW_DATA,
  remapGrammarItemsAfterEdit,
  resolveGrammarDismissal,
  type AiGrammarItem,
  type AiShowcaseStage,
} from "./showcase-ai-samples";
import { ShowcaseSuggestionTracker, activeSuggestionItemIds } from "./showcase-suggestion-tracker";
import { getSiteFeaturesCopy, type SiteFeaturesUiLocale } from "./copy";

export interface AiShowcaseFlowState {
  readonly stage: AiShowcaseStage | "completed";
  readonly isDismissed: boolean;
}

export interface AiShowcaseEditorHandle {
  accept: () => void;
  dismiss: () => void;
  retrigger: () => void;
  jumpToStage: (targetStage: AiShowcaseStage) => void;
}

export interface AiShowcaseEditorProps {
  readonly locale?: SiteFeaturesUiLocale;
  readonly onStateChange?: (state: AiShowcaseFlowState) => void;
}

function isShowcasePrimary(section: HTMLElement, card: HTMLElement): boolean {
  const viewportTop = document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 0;
  const viewportBottom = window.innerHeight;
  const center = (viewportTop + viewportBottom) / 2;
  const sectionRect = section.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const visible = Math.min(cardRect.bottom, viewportBottom) - Math.max(cardRect.top, viewportTop);
  return (
    sectionRect.top <= center &&
    sectionRect.bottom > center &&
    visible >= Math.min(cardRect.height, viewportBottom - viewportTop) / 2
  );
}

export const AiShowcaseEditor = forwardRef<AiShowcaseEditorHandle, AiShowcaseEditorProps>(
  function AiShowcaseEditor({ locale = "zh", onStateChange }, ref) {
    const activeLocale: SiteFeaturesUiLocale = locale;
    const copy = getSiteFeaturesCopy(activeLocale).sections.ai.showcase;
    const flowData = SHOWCASE_AI_FLOW_DATA[activeLocale];

    const suggestionLabels = useMemo(
      () => ({
        accept: copy.acceptBadge,
        dismiss: copy.dismissBadge,
        viewportAbove: copy.viewportAbove,
        viewportBelow: copy.viewportBelow,
        viewportLocate: copy.viewportLocate,
      }),
      [
        copy.acceptBadge,
        copy.dismissBadge,
        copy.viewportAbove,
        copy.viewportBelow,
        copy.viewportLocate,
      ],
    );

    // 纯内存文档状态
    const [documentState] = useState<DocumentState>(() =>
      createDocumentState({
        markdown: flowData.initialMarkdown,
        mode: "wysiwyg",
      }),
    );

    const editorRef = useRef<HTMLDivElement>(null);
    const portsRef = useRef<CodeMirrorEditorPorts | null>(null);
    const setPorts = useCallback((ports: CodeMirrorEditorPorts | null) => {
      portsRef.current = ports;
    }, []);
    const startedRef = useRef(false);

    // 两阶段流转内部状态
    const stageRef = useRef<AiShowcaseStage | "completed">("grammar");
    const grammarIndexRef = useRef(0);
    const continuationIndexRef = useRef(0);
    const isDismissedRef = useRef(false);
    const trackerRef = useRef(new ShowcaseSuggestionTracker());
    // 已采纳的建议会改变文档长度；宿主持有的候选坐标必须同步平移，
    // 否则 Esc 后 Tab 重新召回时会用旧坐标写入，产生 "thoughtss" 这类错位。
    const grammarItemsRef = useRef<readonly AiGrammarItem[]>([]);

    const onStateChangeRef = useRef(onStateChange);
    onStateChangeRef.current = onStateChange;

    const noopToast = useCallback(() => {}, []);

    const emitState = useCallback(() => {
      onStateChangeRef.current?.({
        stage: stageRef.current,
        isDismissed: isDismissedRef.current,
      });
    }, []);

    // 启动 Phase 1 语法与标点审校
    const startPhase1 = useCallback(
      (activePorts: CodeMirrorEditorPorts, reset = true) => {
        startedRef.current = true;
        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        stageRef.current = "grammar";
        grammarIndexRef.current = 0;
        continuationIndexRef.current = 0;
        isDismissedRef.current = false;

        if (reset) {
          documentState.replaceDocument(
            {
              markdown: activeData.initialMarkdown,
              savedMarkdown: activeData.initialMarkdown,
              filePath: null,
              mode: "wysiwyg",
            },
            { kind: "command", commandId: "ai.showcase.phase1" },
          );
        }

        grammarItemsRef.current = activeData.grammarItems;
        trackerRef.current.replace(activeData.grammarItems, (index) => ({
          stage: "grammar",
          index,
        }));
        activePorts.showSuggestion({
          items: activeData.grammarItems,
          activeIndex: 0,
          cursorAnchor: activePorts.getSelectionSnapshot().head,
          labels: suggestionLabels,
        });

        emitState();
      },
      [documentState, activeLocale, suggestionLabels, emitState],
    );

    // 展示指定续写步骤，并把该 id 与当前阶段的关联交给宿主跟踪器。
    const showContinuationStep = useCallback(
      (activePorts: CodeMirrorEditorPorts, stepIndex: number) => {
        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        const step = activeData.continuationSteps[stepIndex];
        if (!step) return false;
        const currentLen = documentState.getSnapshot().markdown.length;
        const item = {
          id: `continuation-${step.stepIndex}`,
          from: currentLen,
          to: currentLen,
          text: step.text,
        };
        trackerRef.current.replace([item], () => ({
          stage: "continuation",
          index: stepIndex,
        }));
        activePorts.showSuggestion({
          items: [item],
          activeIndex: 0,
        });
        return true;
      },
      [documentState, activeLocale],
    );

    // 启动 Phase 2 行内灵犀续写（无缝接在当前文档末尾，或以纯续写起手文稿启动）
    const startPhase2 = useCallback(
      (activePorts: CodeMirrorEditorPorts, standalone = false) => {
        startedRef.current = true;
        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        stageRef.current = "continuation";
        continuationIndexRef.current = 0;
        isDismissedRef.current = false;

        if (standalone) {
          grammarIndexRef.current = activeData.grammarItems.length;
          documentState.replaceDocument(
            {
              markdown: activeData.continuationOnlyMarkdown,
              savedMarkdown: activeData.continuationOnlyMarkdown,
              filePath: null,
              mode: "wysiwyg",
            },
            { kind: "command", commandId: "ai.showcase.phase2.standalone" },
          );
        }

        const currentLen = documentState.getSnapshot().markdown.length;
        // 将光标对齐至文末，确保光标与幽灵文本紧密贴合
        activePorts.setSelection(currentLen, currentLen);

        showContinuationStep(activePorts, 0);
        emitState();
      },
      [documentState, activeLocale, emitState, showContinuationStep],
    );

    // Showing a suggestion focuses the editor. Start only after an explicit interaction.
    const startIfNeeded = useCallback(() => {
      if (portsRef.current && !startedRef.current) startPhase1(portsRef.current, false);
    }, [startPhase1]);

    // 只有实际采纳了已登记的 AI 建议才会推进流程；手动输入或其他文档变化不推进。
    const handleSuggestionAccepted = useCallback(
      (event: SuggestionAcceptedEvent) => {
        const activePorts = portsRef.current;
        if (!activePorts) return;
        const tracker = trackerRef.current;
        const origin = tracker.take(event.id);
        const current = activePorts.getSuggestion();
        const activeItems = current ? current.items.slice(current.activeIndex ?? 0) : [];
        tracker.retain(activeSuggestionItemIds(activeItems));
        if (!origin) return;

        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        if (origin.stage === "grammar") {
          grammarItemsRef.current = remapGrammarItemsAfterEdit(grammarItemsRef.current, event);
          const nextGrammarIndex = Math.max(grammarIndexRef.current, origin.index + 1);
          grammarIndexRef.current = nextGrammarIndex;
          if (nextGrammarIndex >= activeData.grammarItems.length) {
            startPhase2(activePorts, false);
          } else {
            emitState();
          }
          return;
        }

        const nextStepIndex = origin.index + 1;
        continuationIndexRef.current = nextStepIndex;
        if (nextStepIndex < activeData.continuationSteps.length) {
          showContinuationStep(activePorts, nextStepIndex);
          emitState();
        } else {
          stageRef.current = "completed";
          emitState();
        }
      },
      [activeLocale, emitState, showContinuationStep, startPhase2],
    );

    // 处理驳回建议逻辑
    const handleDismiss = useCallback(() => {
      const activePorts = portsRef.current;
      if (!activePorts?.dismissSuggestion()) return false;

      if (stageRef.current === "grammar") {
        const current = activePorts.getSuggestion();
        const activeItems = current ? current.items.slice(current.activeIndex ?? 0) : [];
        // Rejection never advances the acceptance tracker; it only drops stale ids.
        trackerRef.current.retain(activeSuggestionItemIds(activeItems));
        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        const dismissal = resolveGrammarDismissal(current, activeData.grammarItems.length);
        grammarIndexRef.current = dismissal.grammarIndex;
        if (dismissal.enterContinuation) {
          // Exhausted grammar queue: keep the original showcase handoff into phase 2.
          startPhase2(activePorts, false);
        } else {
          emitState();
        }
      } else if (stageRef.current === "continuation") {
        trackerRef.current.clear();
        isDismissedRef.current = true;
        emitState();
      }
      return true;
    }, [activeLocale, emitState, startPhase2]);

    // 处理重新获取建议逻辑
    const handleRetrigger = useCallback(() => {
      const activePorts = portsRef.current;
      if (!activePorts) {
        return;
      }

      const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];

      if (stageRef.current === "grammar") {
        const grammarItems =
          grammarItemsRef.current.length > 0 ? grammarItemsRef.current : activeData.grammarItems;
        trackerRef.current.replace(grammarItems, (index) => ({
          stage: "grammar",
          index,
        }));
        activePorts.showSuggestion({
          items: grammarItems,
          activeIndex: grammarIndexRef.current,
          cursorAnchor: activePorts.getSelectionSnapshot().head,
          labels: suggestionLabels,
        });
        isDismissedRef.current = false;
        emitState();
      } else if (stageRef.current === "continuation") {
        const currentLen = documentState.getSnapshot().markdown.length;
        activePorts.setSelection(currentLen, currentLen);
        if (showContinuationStep(activePorts, continuationIndexRef.current)) {
          isDismissedRef.current = false;
          emitState();
        }
      }
    }, [documentState, activeLocale, suggestionLabels, emitState, showContinuationStep]);

    useEffect(() => {
      const editor = editorRef.current;
      const card = editor?.closest<HTMLElement>(".sf-ai-card");
      const section = card?.closest("section");
      if (!editor || !card || !section) return;

      const handleShortcut = (event: KeyboardEvent) => {
        const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
        if (
          event.defaultPrevented ||
          (key !== "Tab" && key !== "Escape") ||
          altKey ||
          ctrlKey ||
          metaKey ||
          (shiftKey && key !== "Tab")
        ) {
          return;
        }

        const focused = document.activeElement;
        const editorFocused = !!focused?.matches(".cm-content") && editor.contains(focused);
        const pageFocused = focused === document.body || focused === document.documentElement;
        const ports = portsRef.current;
        if ((!editorFocused && !pageFocused) || !ports) return;
        if (event.isComposing || event.keyCode === 229 || ports.isComposing()) return;

        if (!shiftKey && isShowcasePrimary(section, card)) {
          // The renderer focuses on showSuggestion. Start only after an explicit shortcut
          // or editor interaction, and send each key to exactly one suggestion command.
          startIfNeeded();
          const handled = key === "Tab" ? ports.acceptSuggestion() : handleDismiss();
          if (handled) event.preventDefault();
        }

        // Allow native focus navigation when there is no suggestion action, including
        // Shift+Tab. The normal editor Tab binding can indent even with an empty queue.
        if (event.defaultPrevented || (editorFocused && (key === "Tab" || ports.getSuggestion()))) {
          event.stopPropagation();
        }
      };

      document.addEventListener("keydown", handleShortcut, true);
      return () => document.removeEventListener("keydown", handleShortcut, true);
    }, [handleDismiss, startIfNeeded]);

    // 暴露给父组件的受控操作
    useImperativeHandle(
      ref,
      () => ({
        accept: () => {
          startIfNeeded();
          if (!portsRef.current?.acceptSuggestion()) handleRetrigger();
        },
        dismiss: () => {
          startIfNeeded();
          handleDismiss();
        },
        retrigger: () => {
          handleRetrigger();
        },
        jumpToStage: (targetStage: AiShowcaseStage) => {
          const activePorts = portsRef.current;
          if (!activePorts) {
            return;
          }
          if (targetStage === "grammar") {
            startPhase1(activePorts);
          } else {
            startPhase2(activePorts, true);
          }
        },
      }),
      [handleDismiss, handleRetrigger, startIfNeeded, startPhase1, startPhase2],
    );

    return (
      <EditorUiProvider markdown={flowData.initialMarkdown} showToast={noopToast}>
        <div
          ref={editorRef}
          className="sf-ai-editor sf-editor-theme"
          role="group"
          aria-label={copy.editorAria}
          data-draw="frame"
          onFocus={(event) => {
            const editor = event.currentTarget;
            // A pointer focus precedes CodeMirror's selection update for the same click.
            // Wait for it to settle so the first suggestion anchors to the user's caret.
            requestAnimationFrame(() => {
              if (
                document.activeElement?.matches(".cm-content") &&
                editor.contains(document.activeElement) &&
                !portsRef.current?.isComposing()
              ) {
                startIfNeeded();
              }
            });
          }}
        >
          <AppEditor
            document={documentState}
            theme={{ typography: { fontSize: 17 } }}
            className="site-ai-codemirror"
            ariaLabel={copy.editorAria}
            language={locale === "zh" ? "zh-CN" : "en"}
            onRendererPortsChange={setPorts}
            suggestionLabels={suggestionLabels}
            onSuggestionAccepted={handleSuggestionAccepted}
          />
        </div>
      </EditorUiProvider>
    );
  },
);
