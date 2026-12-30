"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import type { AiShowcaseEditorHandle, AiShowcaseFlowState } from "./ai-showcase-editor";
import type { SiteFeaturesCopy } from "./copy";
import { NearViewport } from "./near-viewport";

const AiShowcaseEditor = dynamic(
  () => import("./ai-showcase-editor").then((m) => m.AiShowcaseEditor),
  { ssr: false },
);

export function AiFeatureDemo({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const section = copy.sections.ai;
  const showcase = section.showcase;
  const editorRef = useRef<AiShowcaseEditorHandle>(null);
  const [state, setState] = useState<AiShowcaseFlowState>({
    stage: "grammar",
    isDismissed: false,
  });

  const status =
    state.stage === "completed"
      ? showcase.statusCompleted
      : state.isDismissed
        ? showcase.statusDismissed
        : state.stage === "grammar"
          ? showcase.statusGrammarReady
          : showcase.statusContinuationReady;

  return (
    <div className="sf-ai-card" role="region" aria-label={section.ariaLabel} data-draw-scene="ai">
      <div className="sf-ai-card__bar">
        <div className="sf-ai-card__stages">
          <button
            type="button"
            className="sf-btn sf-btn--quiet"
            aria-pressed={state.stage === "grammar"}
            onClick={() => editorRef.current?.jumpToStage("grammar")}
          >
            {showcase.stageGrammar}
          </button>
          <button
            type="button"
            className="sf-btn sf-btn--quiet"
            aria-pressed={state.stage !== "grammar"}
            onClick={() => editorRef.current?.jumpToStage("continuation")}
          >
            {showcase.stageContinuation}
          </button>
        </div>
        {/* 只标记静态状态文字，不触碰编辑器 ghost 文本与真实操作按钮。 */}
        <span className="sf-ai-card__status-label" role="status" data-draw="reveal">
          {status}
        </span>
      </div>

      <div className="sf-ai-card__editor">
        {/* The toolbar and actions wrap in the same shell before and after the editor mounts. */}
        <NearViewport className="sf-ai-editor-slot">
          <AiShowcaseEditor ref={editorRef} locale={copy.locale} onStateChange={setState} />
        </NearViewport>
      </div>

      <div className="sf-ai-card__actions">
        {state.stage === "completed" ? (
          <button
            type="button"
            className="sf-btn sf-btn--quiet"
            onClick={() => editorRef.current?.jumpToStage("grammar")}
          >
            {showcase.resetButton}
          </button>
        ) : state.isDismissed ? (
          <>
            <button
              type="button"
              className="sf-btn sf-btn--accent"
              onClick={() => editorRef.current?.retrigger()}
            >
              {showcase.retriggerButton}
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--quiet"
              onClick={() => editorRef.current?.jumpToStage("grammar")}
            >
              {showcase.resetButton}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="sf-btn sf-btn--accent"
              onClick={() => editorRef.current?.accept()}
            >
              {showcase.acceptButton}
              <kbd className="sf-keycap" data-draw="reveal">
                Tab
              </kbd>
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--quiet"
              onClick={() => editorRef.current?.dismiss()}
            >
              {showcase.dismissButton}
              <kbd className="sf-keycap" data-draw="reveal">
                Esc
              </kbd>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
