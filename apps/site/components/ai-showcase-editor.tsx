"use client";

import React, {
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
import type { Locale } from "../lib/i18n/types";
import { useI18n } from "../lib/i18n/context";

export interface AiShowcaseFlowState {
  readonly stage: AiShowcaseStage | "completed";
  readonly grammarIndex: number;
  readonly grammarTotal: number;
  readonly continuationIndex: number;
  readonly continuationTotal: number;
  readonly isFinished: boolean;
  readonly isDismissed: boolean;
}

export interface AiShowcaseEditorHandle {
  focus: () => void;
  accept: () => void;
  dismiss: () => void;
  retrigger: () => void;
  reset: () => void;
  jumpToStage: (targetStage: AiShowcaseStage) => void;
}

export interface AiShowcaseEditorProps {
  readonly isZh?: boolean;
  readonly locale?: Locale;
  readonly onStateChange?: (state: AiShowcaseFlowState) => void;
}

const EDITOR_STYLES: React.CSSProperties = {
  "--theme-surface": "#ffffff",
  "--theme-bg": "#faf9f6",
  "--theme-text": "#14120f",
  "--theme-title": "#14120f",
  "--theme-muted": "#7a736a",
  "--theme-border": "#e8e4dc",
  "--theme-primary": "#1f6feb",
  "--theme-primary-fill": "#1f6feb",
  "--theme-primary-soft": "rgba(31, 111, 235, 0.08)",
  "--theme-danger-bg": "rgba(207, 34, 46, 0.1)",
  "--theme-danger-text": "#cf222e",
  "--theme-code-string": "#2e7d32",
  "--theme-code": "#2e2a25",
  "--theme-code-bg": "#f5f3ec",
  "--theme-code-border": "#e4e0d7",
  "--theme-font":
    'var(--font-inter), "LXGW WenKai", "LXGW WenKai Screen", "霞鹜文楷", system-ui, sans-serif',
  "--theme-mono-font": '"SF Mono", "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace',
  "--theme-editor-line-height": "1.9",
} as React.CSSProperties;

export const AiShowcaseEditor = forwardRef<AiShowcaseEditorHandle, AiShowcaseEditorProps>(
  function AiShowcaseEditor({ isZh, locale, onStateChange }, ref) {
    const { t } = useI18n();
    const activeLocale: Locale = locale ?? (isZh ? "zh" : "en");
    const flowData = SHOWCASE_AI_FLOW_DATA[activeLocale];

    const suggestionLabels = useMemo(
      () => ({
        accept: t.aiShowcase.acceptButton,
        dismiss: t.aiShowcase.dismissButton,
        viewportAbove: t.aiShowcase.viewportAbove,
        viewportBelow: t.aiShowcase.viewportBelow,
        viewportLocate: t.aiShowcase.viewportLocate,
      }),
      [
        t.aiShowcase.acceptButton,
        t.aiShowcase.dismissButton,
        t.aiShowcase.viewportAbove,
        t.aiShowcase.viewportBelow,
        t.aiShowcase.viewportLocate,
      ],
    );

    // 纯内存文档状态
    const [documentState] = useState<DocumentState>(() =>
      createDocumentState({
        markdown: flowData.initialMarkdown,
        mode: "wysiwyg",
      }),
    );

    const [ports, setPorts] = useState<CodeMirrorEditorPorts | null>(null);
    const portsRef = useRef<CodeMirrorEditorPorts | null>(null);
    portsRef.current = ports;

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
      const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
      onStateChangeRef.current?.({
        stage: stageRef.current,
        grammarIndex: grammarIndexRef.current,
        grammarTotal: activeData.grammarItems.length,
        continuationIndex: continuationIndexRef.current,
        continuationTotal: activeData.continuationSteps.length,
        isFinished: stageRef.current === "completed",
        isDismissed: isDismissedRef.current,
      });
    }, [activeLocale]);

    // 启动 Phase 1 语法与标点审校
    const startPhase1 = useCallback(
      (activePorts: CodeMirrorEditorPorts) => {
        const activeData = SHOWCASE_AI_FLOW_DATA[activeLocale];
        stageRef.current = "grammar";
        grammarIndexRef.current = 0;
        continuationIndexRef.current = 0;
        isDismissedRef.current = false;

        documentState.replaceDocument(
          {
            markdown: activeData.initialMarkdown,
            savedMarkdown: activeData.initialMarkdown,
            filePath: null,
            mode: "wysiwyg",
          },
          { kind: "command", commandId: "ai.showcase.phase1" },
        );

        grammarItemsRef.current = activeData.grammarItems;
        trackerRef.current.replace(activeData.grammarItems, (index) => ({
          stage: "grammar",
          index,
        }));
        activePorts.showSuggestion({
          items: activeData.grammarItems,
          activeIndex: 0,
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

    // 重置并启动完整两阶段连贯流
    const resetFlow = useCallback(() => {
      const activePorts = portsRef.current;
      if (!activePorts) {
        return;
      }
      startPhase1(activePorts);
    }, [startPhase1]);

    // 当 ports 挂载就绪或语言切换时，启动流程；卸载或切换时清理宿主关联。
    useEffect(() => {
      const tracker = trackerRef.current;
      if (!ports) {
        tracker.clear();
        return;
      }
      resetFlow();
      return () => {
        tracker.clear();
      };
    }, [ports, activeLocale, resetFlow]);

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
      if (!activePorts) {
        return;
      }

      if (stageRef.current === "grammar") {
        activePorts.dismissSuggestion();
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
        activePorts.dismissSuggestion();
        trackerRef.current.clear();
        isDismissedRef.current = true;
        emitState();
      }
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
          labels: suggestionLabels,
        });
        isDismissedRef.current = false;
        emitState();
        activePorts.focus();
      } else if (stageRef.current === "continuation") {
        const currentLen = documentState.getSnapshot().markdown.length;
        activePorts.setSelection(currentLen, currentLen);
        if (showContinuationStep(activePorts, continuationIndexRef.current)) {
          isDismissedRef.current = false;
          emitState();
        }
        activePorts.focus();
      }
    }, [documentState, activeLocale, suggestionLabels, emitState, showContinuationStep]);

    // 暴露给父组件的受控操作
    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          portsRef.current?.focus();
        },
        accept: () => {
          portsRef.current?.acceptSuggestion();
        },
        dismiss: () => {
          handleDismiss();
        },
        retrigger: () => {
          handleRetrigger();
        },
        reset: () => {
          resetFlow();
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
      [handleDismiss, handleRetrigger, resetFlow, startPhase1, startPhase2],
    );

    return (
      <EditorUiProvider markdown={flowData.initialMarkdown} showToast={noopToast}>
        <div
          style={EDITOR_STYLES}
          onMouseDown={() => {
            // 点击编辑器工作区时，确保焦点进入 CodeMirror
            portsRef.current?.focus();
          }}
          onKeyDownCapture={(e) => {
            if (e.key === "Escape") {
              // 捕获阶段拦截 Esc：避免 CodeMirror 内部处理后不通知 showcase 状态机
              if (stageRef.current === "grammar") {
                e.preventDefault();
                e.stopPropagation();
                handleDismiss();
              } else if (stageRef.current === "continuation") {
                if (!isDismissedRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  handleDismiss();
                }
              }
            } else if (e.key === "Tab") {
              // 若处于跳过/已忽略状态，轻敲 Tab 重新获取建议，阻止默认缩进行为
              if (isDismissedRef.current) {
                e.preventDefault();
                e.stopPropagation();
                handleRetrigger();
              }
            }
          }}
          className="site-ai-editor-canvas min-h-[140px] sm:min-h-[160px] w-full"
        >
          <AppEditor
            document={documentState}
            theme={{ typography: { fontSize: 17 } }}
            className="site-ai-codemirror text-lg leading-[1.9] sm:text-xl"
            onRendererPortsChange={setPorts}
            suggestionLabels={suggestionLabels}
            onSuggestionAccepted={handleSuggestionAccepted}
          />
        </div>
      </EditorUiProvider>
    );
  },
);
