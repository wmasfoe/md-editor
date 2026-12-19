/**
 * @fileoverview Non-blocking bottom preview for dictation, portaled into the
 * editor surface.
 *
 * Visual hierarchy: the recognized text is the protagonist (13.5px, normal
 * body color, at most two trailing lines that auto-follow the newest text);
 * the status line, real level meter and release/Esc hint are secondary. It
 * never takes focus or pushes the document, uses a solid theme surface so the
 * text underneath cannot bleed through, and flips above the caret when the
 * default bottom position would cover the insertion point.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { DictationController, DictationViewState } from "./controller.ts";
import { previewAriaLiveCopy, previewHintCopy, previewStatusCopy } from "./messages.ts";

export interface DictationPreviewProps {
  readonly controller: DictationController;
  readonly overlayRootSelector?: string;
}

/**
 * Keep the last `maxLines` visual lines of a long transcript.
 *
 * Line breaks are respected; overly long single lines are returned whole so the
 * scroll container (not a truncating clamp) shows the newest end of the text.
 */
export function tailPartialLines(text: string, maxLines = 2): string {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n+$/u, "");
  if (normalized.length === 0) return "";
  return normalized.split("\n").slice(-maxLines).join("\n");
}

function Meter({ level }: { readonly level: number }) {
  const factors = [0.58, 0.86, 1, 0.72];
  const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  return (
    <span
      data-testid="dictation-meter"
      aria-hidden="true"
      className="flex h-3 shrink-0 items-center gap-[2px]"
    >
      {factors.map((factor, index) => {
        const scale = Math.max(0.12, Math.min(1, clamped * factor * 1.15));
        return (
          <span
            key={index}
            className="h-3 w-[2px] rounded-full bg-[var(--theme-primary)] transition-transform duration-[80ms] ease-out motion-reduce:transition-none"
            style={{ transform: `scaleY(${scale})` }}
          />
        );
      })}
    </span>
  );
}

type Placement = { readonly mode: "bottom" | "above"; readonly top: number };

export function DictationPreview({
  controller,
  overlayRootSelector = "[data-dictation-overlay-root]",
}: DictationPreviewProps) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const [host, setHost] = useState<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<Placement>({ mode: "bottom", top: 0 });
  const previousVisualRef = useRef<{
    readonly phase: DictationViewState["phase"];
    readonly errorCode: DictationViewState["errorCode"];
    readonly hasSpeech: boolean;
  }>({ phase: "idle", errorCode: null, hasSpeech: false });
  const hadSpeechRef = useRef(false);

  const visible = state.phase !== "idle";
  const hasSpeechNow = state.partial.trim().length > 0 || state.level >= 0.08;
  const hasSpeech = state.phase === "listening" && (hadSpeechRef.current || hasSpeechNow);
  const visualPhase = state.phase === "success" ? previousVisualRef.current.phase : state.phase;
  const visualErrorCode =
    state.phase === "success" ? previousVisualRef.current.errorCode : state.errorCode;
  const visualHasSpeech =
    state.phase === "success" ? previousVisualRef.current.hasSpeech : hasSpeech;

  // Refs that carry transient visual memory are updated after render only.
  useEffect(() => {
    if (state.phase === "listening") {
      if (hasSpeechNow) hadSpeechRef.current = true;
    } else if (state.phase === "idle" || state.phase === "preparing") {
      hadSpeechRef.current = false;
    }
    if (state.phase !== "success" && state.phase !== "idle") {
      previousVisualRef.current = {
        phase: state.phase,
        errorCode: state.errorCode,
        hasSpeech,
      };
    }
  }, [state.phase, state.partial, state.level, state.errorCode, hasSpeechNow, hasSpeech]);

  useEffect(() => {
    if (!visible) {
      setHost(null);
      return;
    }
    const find = () => document.querySelector<HTMLElement>(overlayRootSelector);
    const found = find();
    if (found) {
      setHost(found);
      return;
    }
    let frame = 0;
    const retry = () => {
      const next = find();
      if (next) setHost(next);
      else frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [overlayRootSelector, visible]);

  const partialTail = visible ? tailPartialLines(state.partial, 2) : "";
  const showText = partialTail.length > 0 && state.phase !== "success";
  const statusText = visible
    ? previewStatusCopy(visualPhase, visualErrorCode, visualHasSpeech)
    : "";
  const hintText = visible ? previewHintCopy(visualPhase) : null;
  const liveText = previewAriaLiveCopy(state.phase, state.errorCode, hasSpeech);
  const showMeter = visualPhase === "listening" && state.phase === "listening";

  // Follow the newest text: keep the two-line window scrolled to the bottom.
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [partialTail, showText]);

  useLayoutEffect(() => {
    if (!visible || !host || !barRef.current) return;
    const hostRect = host.getBoundingClientRect();
    const barRect = barRef.current.getBoundingClientRect();
    if (barRect.height <= 0 || hostRect.height <= 0) return;
    const caret = state.caretRect;
    const height = barRect.height;
    const defaultTop = hostRect.bottom - 20 - height;
    let collides = false;
    if (caret) {
      const horizontal = caret.right + 8 >= barRect.left && caret.left - 8 <= barRect.right;
      const vertical = caret.bottom + 8 > defaultTop && caret.top - 8 < hostRect.bottom - 20;
      collides = horizontal && vertical;
    }
    if (collides && caret) {
      const aboveTop = Math.max(12, caret.top - hostRect.top - 10 - height);
      setPlacement((previous) =>
        previous.mode === "above" && previous.top === aboveTop
          ? previous
          : { mode: "above", top: aboveTop },
      );
    } else {
      setPlacement((previous) =>
        previous.mode === "bottom" && previous.top === 0 ? previous : { mode: "bottom", top: 0 },
      );
    }
  }, [visible, host, state.caretRect, state.phase, partialTail, statusText, visualPhase, showText]);

  const barStyle =
    placement.mode === "above"
      ? { left: "50%", top: `${placement.top}px`, bottom: "auto" }
      : { left: "50%", bottom: "20px" };

  const preview =
    visible && host
      ? createPortal(
          <div
            ref={barRef}
            data-testid="dictation-preview"
            data-phase={state.phase}
            data-placement={placement.mode}
            aria-hidden="true"
            // 听写浮条压在正文之上：用主题不透明底面（而非半透明磨砂）避免旧正文透字，
            // 并用一圈发丝边在炭焙（深色）下与 #191715 正文区分；阴影与圆角沿用主题令牌。
            className={`ink-pop-in pointer-events-none absolute z-20 max-w-full -translate-x-1/2 rounded-xl border-0 bg-[var(--theme-bg-muted)] px-3 py-2 text-[var(--theme-text)] shadow-[var(--theme-glass-shadow),0_0_0_0.5px_var(--theme-hairline)] transition-[opacity,transform] duration-120 ease-out motion-reduce:transition-none ${
              state.phase === "success" ? "scale-[0.98] opacity-0" : "scale-100 opacity-100"
            }`}
            style={{ ...barStyle, width: "min(520px, calc(100% - 32px))" }}
          >
            {showText ? (
              <div
                ref={textRef}
                data-testid="dictation-partial"
                className="max-h-[2.9em] overflow-hidden whitespace-pre-wrap break-words text-[13.5px] leading-[1.45] text-[var(--theme-text)] [overflow-wrap:anywhere]"
              >
                {partialTail}
              </div>
            ) : null}
            <div className={`flex min-w-0 items-center gap-2 ${showText ? "mt-1.5" : ""}`}>
              {showMeter ? <Meter level={state.level} /> : null}
              <span className="min-w-0 flex-1 truncate text-[12px] font-normal leading-4 text-[var(--theme-muted)]">
                {statusText}
              </span>
              {hintText ? (
                <span className="shrink-0 whitespace-nowrap text-[11.5px] font-normal leading-4 text-[var(--theme-muted)]">
                  {hintText}
                </span>
              ) : null}
            </div>
          </div>,
          host,
        )
      : null;

  return (
    <>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="dictation-live"
        className="sr-only"
      >
        {liveText}
      </span>
      {preview}
    </>
  );
}
