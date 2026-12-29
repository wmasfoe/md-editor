"use client";

import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { SiteFeaturesCopy } from "./copy";
import {
  acceptAiSuggestion,
  createAiDemoState,
  dismissAiSuggestion,
  requestAiSuggestion,
  resetAiDemo,
  setAiMode,
  updateAiText,
  type AiDemoState,
  type AiRunMode,
  type AiSuggestionKind,
} from "./logic";
import { SegmentedControl } from "./segmented-control";

export interface AiDemoProps {
  readonly copy: SiteFeaturesCopy;
}

const RUN_MODES: readonly AiRunMode[] = ["local", "cloud"];

/** 鼠标点击工具按钮不抢走正文焦点；键盘用户仍能正常 Tab 到按钮并回车触发。 */
function keepEditorFocus(event: MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
}

export function AiDemo({ copy }: AiDemoProps) {
  const section = copy.sections.ai;
  const [state, setState] = useState<AiDemoState>(() => createAiDemoState(copy));

  const request = (kind: AiSuggestionKind) => {
    setState((previous) => requestAiSuggestion(previous, kind, copy));
  };

  const accept = () => {
    setState((previous) => acceptAiSuggestion(previous));
  };

  const dismiss = () => {
    setState((previous) => dismissAiSuggestion(previous));
  };

  const reset = () => {
    setState(resetAiDemo(copy));
  };

  const changeMode = (mode: AiRunMode) => {
    setState((previous) => setAiMode(previous, mode));
  };

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || !state.suggestion) {
      return;
    }

    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      accept();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
    }
  };

  const suggestion = state.suggestion;
  const suggestionText = suggestion
    ? suggestion.kind === "polish"
      ? suggestion.nextText
      : suggestion.addition
    : "";

  return (
    <div className="sf-ai" role="region" aria-label={section.ariaLabel}>
      <div className="sf-ai__panel" data-ai-mode={state.mode}>
        <div className="sf-demo__bar">
          <div className="sf-demo__file">
            <span className="sf-demo__dot" aria-hidden="true" />
            <span>{section.editorLabel}</span>
          </div>
          <div className="sf-ai__actions">
            <button
              type="button"
              className="sf-btn"
              onMouseDown={keepEditorFocus}
              onClick={() => request("polish")}
            >
              {section.polishButton}
            </button>
            <button
              type="button"
              className="sf-btn"
              onMouseDown={keepEditorFocus}
              onClick={() => request("continue")}
            >
              {section.continueButton}
            </button>
          </div>
        </div>

        <div className="sf-ai__editor">
          <textarea
            className="sf-ai__textarea"
            aria-label={section.editorAria}
            value={state.text}
            rows={4}
            spellCheck={false}
            onChange={(event) => setState((previous) => updateAiText(previous, event.target.value))}
            onKeyDown={handleEditorKeyDown}
          />

          {suggestion ? (
            <div className="sf-ai__suggestion" role="status" aria-live="polite">
              <div className="sf-ai__suggestion-head">
                <span className="sf-ai__suggestion-label">
                  {section.suggestionLabels[suggestion.kind]}
                </span>
                <span className="sf-ai__keyhints">
                  <span>
                    <kbd className="sf-keycap">{section.acceptKey}</kbd>
                    {section.acceptHint}
                  </span>
                  <span>
                    <kbd className="sf-keycap">{section.dismissKey}</kbd>
                    {section.dismissHint}
                  </span>
                </span>
              </div>
              <p className="sf-ai__suggestion-text">{suggestionText}</p>
              <div className="sf-ai__suggestion-actions">
                <button
                  type="button"
                  className="sf-btn sf-btn--quiet"
                  onMouseDown={keepEditorFocus}
                  onClick={dismiss}
                >
                  {section.dismissButton}
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn--accent"
                  onMouseDown={keepEditorFocus}
                  onClick={accept}
                >
                  {section.acceptButton}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <p className="sf-ai__status" role="status" aria-live="polite">
          {section.status[state.status]}
        </p>
      </div>

      <aside className="sf-ai__side">
        <p className="sf-ai__side-label">{section.modesLabel}</p>
        <SegmentedControl
          ariaLabel={section.modesAria}
          value={state.mode}
          onChange={changeMode}
          keepFocusOnMouseDown
          options={RUN_MODES.map((mode) => ({
            value: mode,
            label: section.modes[mode].label,
          }))}
        />
        <ul className="sf-ai__mode-list">
          {RUN_MODES.map((mode) => {
            const info = section.modes[mode];
            const active = state.mode === mode;
            return (
              <li
                key={mode}
                className="sf-ai__mode"
                data-active={active ? "true" : undefined}
                data-mode={mode}
              >
                <span className="sf-ai__mode-dot" aria-hidden="true" />
                <div className="sf-ai__mode-copy">
                  <p className="sf-ai__mode-name">
                    {info.label} · {info.tag}
                  </p>
                  <p className="sf-ai__mode-description">{info.description}</p>
                </div>
              </li>
            );
          })}
        </ul>

        <button
          type="button"
          className="sf-btn sf-btn--quiet sf-ai__reset"
          onMouseDown={keepEditorFocus}
          onClick={reset}
        >
          {section.resetButton}
        </button>
        <p className="sf-ai__focus-note">{section.focusNote}</p>
      </aside>
    </div>
  );
}
