/**
 * @fileoverview DOM gesture recognizer for body and trigger-button hold-to-talk.
 *
 * The recognizer never prevents normal short clicks or drags during the 450ms
 * candidate phase. Only once a hold is consumed does it suppress the trailing
 * click and capture pointer events to receive an out-of-window release. All
 * window/document listeners are temporary and removed as soon as the gesture
 * settles, so editing outside an active hold carries no global listeners.
 */
import {
  DICTATION_DOUBLE_PRESS_DISTANCE_PX,
  DICTATION_DOUBLE_PRESS_MS,
  DICTATION_HOLD_MS,
  DICTATION_MOVE_TOLERANCE_PX,
} from "./constants.ts";
import type { DictationHoldSource } from "./editor-adapter.ts";

export interface DictationGestureEnvironment {
  canArm(source: DictationHoldSource, event: Event): boolean;
  onHoldStart(source: DictationHoldSource): boolean;
  onRelease(source: DictationHoldSource): void;
  /** Called for cancellation after a hold was consumed, or for Escape. */
  onCancel(
    source: DictationHoldSource,
    reason: string,
    options: { readonly escape: boolean; readonly hadSession: boolean },
  ): void;
  /** Space tap on the trigger opens the settings popover. */
  onShortPress?(source: "button"): void;
  readonly readDocumentKey: () => string | null;
  readonly readSelectionKey: () => string | null;
  readonly subscribeDocumentChange: (listener: () => void) => () => void;
}

export interface DictationGestureOptions {
  readonly editorRoot: HTMLElement;
  readonly button: HTMLElement;
  readonly environment: DictationGestureEnvironment;
  /** Test override for double-press timing. */
  readonly now?: () => number;
}

const INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "[role='button']",
  "[role='link']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='textbox']:not(.cm-content)",
  "[role='menuitem']",
  "[contenteditable]:not(.cm-content)",
  ".cm-md-link",
  ".cm-md-table-widget",
  ".cm-md-code-toolbar",
  ".cm-md-image-widget",
  ".cm-md-html-block-widget",
  ".cm-md-mdx-widget",
  ".cm-md-frontmatter-header",
  ".cm-md-directive__header-content",
  ".cm-md-directive__footer-placeholder",
  ".cm-md-default-atom",
  ".cm-md-thematic-break-widget",
].join(",");

function isInteractiveTarget(target: EventTarget | null, editorRoot: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (!editorRoot.contains(target)) return true;
  if (!target.closest(".cm-content")) return true;
  return target.closest(INTERACTIVE_SELECTOR) !== null;
}

type GestureStatus = "idle" | "candidate" | "holding";
type GestureOrigin = "pointer" | "key";

function eventModifiers(event: Event): boolean {
  const record = event as {
    readonly metaKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
  };
  return Boolean(record.metaKey || record.ctrlKey || record.altKey || record.shiftKey);
}

export class DictationGesture {
  readonly #editorRoot: HTMLElement;
  readonly #button: HTMLElement;
  readonly #env: DictationGestureEnvironment;
  readonly #now: () => number;
  #status: GestureStatus = "idle";
  #source: DictationHoldSource = "body";
  #origin: GestureOrigin = "pointer";
  #pointerId: number | null = null;
  #startX = 0;
  #startY = 0;
  #holdTimer: ReturnType<typeof setTimeout> | null = null;
  #baselineTimer: ReturnType<typeof setTimeout> | null = null;
  #selectionBaselineReady = false;
  #baselineSelectionKey: string | null = null;
  #baselineDocumentKey: string | null = null;
  #unsubscribeDocument: (() => void) | null = null;
  #temporaryInstalled = false;
  #captureElement: HTMLElement | null = null;
  #suppressButtonClick = false;
  #suppressButtonTimer: ReturnType<typeof setTimeout> | null = null;
  #suppressBodyClick = false;
  #suppressBodyTimer: ReturnType<typeof setTimeout> | null = null;
  #lastBodyPress: { readonly time: number; readonly x: number; readonly y: number } | null = null;
  #destroyed = false;

  constructor(options: DictationGestureOptions) {
    this.#editorRoot = options.editorRoot;
    this.#button = options.button;
    this.#env = options.environment;
    this.#now = options.now ?? (() => Date.now());
    this.#editorRoot.addEventListener("pointerdown", this.#onEditorPointerDown);
    this.#editorRoot.addEventListener("click", this.#onEditorClickCapture, true);
    this.#button.addEventListener("pointerdown", this.#onButtonPointerDown);
    this.#button.addEventListener("keydown", this.#onButtonKeyDown);
    this.#button.addEventListener("keyup", this.#onButtonKeyUp);
    this.#button.addEventListener("click", this.#onButtonClickCapture, true);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#abortGesture(false);
    this.#clearClickSuppression("body");
    this.#clearClickSuppression("button");
    this.#editorRoot.removeEventListener("pointerdown", this.#onEditorPointerDown);
    this.#editorRoot.removeEventListener("click", this.#onEditorClickCapture, true);
    this.#button.removeEventListener("pointerdown", this.#onButtonPointerDown);
    this.#button.removeEventListener("keydown", this.#onButtonKeyDown);
    this.#button.removeEventListener("keyup", this.#onButtonKeyUp);
    this.#button.removeEventListener("click", this.#onButtonClickCapture, true);
  }

  #onEditorPointerDown = (event: PointerEvent): void => {
    if (this.#destroyed || event.defaultPrevented) return;
    if (this.#status !== "idle") return;
    if (event.button !== 0 || eventModifiers(event)) return;
    if (event.pointerType === "touch") return;
    const target = event.target;
    if (isInteractiveTarget(target, this.#editorRoot)) return;

    // Detect double-click independently of `detail` (WebKit may report 0).
    const time = this.#now();
    const last = this.#lastBodyPress;
    this.#lastBodyPress = { time, x: event.clientX, y: event.clientY };
    if (
      event.detail >= 2 ||
      (last &&
        time - last.time <= DICTATION_DOUBLE_PRESS_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) <=
          DICTATION_DOUBLE_PRESS_DISTANCE_PX)
    ) {
      return;
    }
    if (!this.#env.canArm("body", event)) return;
    this.#beginCandidate("body", "pointer", event.pointerId, event.clientX, event.clientY, true);
  };

  #onButtonPointerDown = (event: PointerEvent): void => {
    if (this.#destroyed || event.defaultPrevented) return;
    if (this.#status !== "idle") return;
    if (event.button !== 0 || eventModifiers(event)) return;
    if (event.pointerType === "touch") return;
    if (!this.#env.canArm("button", event)) return;
    this.#beginCandidate("button", "pointer", event.pointerId, event.clientX, event.clientY, true);
  };

  #onButtonKeyDown = (event: KeyboardEvent): void => {
    if (this.#destroyed) return;
    if (event.code !== "Space" && event.key !== " ") return;
    const composing = event.isComposing || event.keyCode === 229;
    if (composing) return;
    if (eventModifiers(event)) return;
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (this.#status !== "idle") return;
    // Prevent native button activation/scroll; we implement short/long Space explicitly.
    event.preventDefault();
    const armable = this.#env.canArm("button", event);
    this.#beginCandidate("button", "key", null, 0, 0, armable);
  };

  #onButtonKeyUp = (event: KeyboardEvent): void => {
    if (this.#destroyed) return;
    if (event.code !== "Space" && event.key !== " ") return;
    if (this.#status === "idle") return;
    if (this.#origin !== "key" || this.#source !== "button") return;
    event.preventDefault();
    if (this.#status === "holding") {
      this.#finishHolding("released");
    } else {
      const line = this.#env;
      this.#cleanupGesture();
      this.#status = "idle";
      line.onShortPress?.("button");
    }
  };

  #onButtonClickCapture = (event: MouseEvent): void => {
    if (!this.#suppressButtonClick) return;
    this.#clearClickSuppression("button");
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  #onEditorClickCapture = (event: MouseEvent): void => {
    if (!this.#suppressBodyClick) return;
    this.#clearClickSuppression("body");
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  #beginCandidate(
    source: DictationHoldSource,
    origin: GestureOrigin,
    pointerId: number | null,
    clientX: number,
    clientY: number,
    armHoldTimer: boolean,
  ): void {
    this.#cleanupGesture();
    this.#status = "candidate";
    this.#source = source;
    this.#origin = origin;
    this.#pointerId = pointerId;
    this.#startX = clientX;
    this.#startY = clientY;
    this.#baselineDocumentKey = this.#env.readDocumentKey();
    this.#baselineSelectionKey = null;
    this.#selectionBaselineReady = false;
    this.#installTemporaryListeners();
    // Let the normal click settle its caret first, then watch for later changes.
    this.#baselineTimer = setTimeout(() => {
      this.#baselineTimer = null;
      if (this.#destroyed || this.#status === "idle") return;
      if (this.#status === "candidate") {
        this.#baselineSelectionKey = this.#env.readSelectionKey();
        this.#selectionBaselineReady = true;
      }
    }, 0);
    if (armHoldTimer) {
      this.#holdTimer = setTimeout(() => {
        this.#holdTimer = null;
        this.#reachHoldThreshold();
      }, DICTATION_HOLD_MS);
    }
  }

  #reachHoldThreshold(): void {
    if (this.#destroyed || this.#status !== "candidate") return;
    const consumed = this.#env.onHoldStart(this.#source);
    if (!consumed) {
      this.#cleanupGesture();
      this.#status = "idle";
      return;
    }
    this.#status = "holding";
    this.#baselineDocumentKey = this.#env.readDocumentKey();
    // Capture just happened synchronously; adopt the captured selection as baseline.
    this.#baselineSelectionKey = this.#env.readSelectionKey();
    this.#selectionBaselineReady = true;
    // Drop the settle timer; no need to update baseline again.
    if (this.#baselineTimer !== null) {
      clearTimeout(this.#baselineTimer);
      this.#baselineTimer = null;
    }
    if (this.#origin === "pointer" && this.#pointerId !== null) {
      const element = this.#source === "body" ? this.#editorRoot : this.#button;
      try {
        element.setPointerCapture?.(this.#pointerId);
        this.#captureElement = element;
      } catch {
        this.#captureElement = null;
      }
    }
  }

  #finishHolding(reason: "released"): void {
    if (this.#destroyed || this.#status !== "holding") return;
    const source = this.#source;
    if (this.#origin === "pointer") this.#armClickSuppression(source);
    this.#env.onRelease(source);
    this.#cleanupGesture();
    this.#status = "idle";
    void reason;
  }

  #cancelGesture(reason: string, escape: boolean): void {
    if (this.#destroyed || this.#status === "idle") return;
    const source = this.#source;
    const wasHolding = this.#status === "holding";
    if (wasHolding && this.#origin === "pointer") {
      this.#armClickSuppression(source);
    }
    this.#cleanupGesture();
    this.#status = "idle";
    if (wasHolding || escape) {
      this.#env.onCancel(source, reason, { escape, hadSession: wasHolding });
    }
  }

  #abortGesture(suppressClick: boolean): void {
    if (this.#status === "idle") return;
    const source = this.#source;
    if (suppressClick && this.#status === "holding") {
      if (source === "body") this.#armClickSuppression("body");
      else this.#armClickSuppression("button");
    }
    this.#cleanupGesture();
    this.#status = "idle";
  }

  #cleanupGesture(): void {
    if (this.#holdTimer !== null) {
      clearTimeout(this.#holdTimer);
      this.#holdTimer = null;
    }
    if (this.#baselineTimer !== null) {
      clearTimeout(this.#baselineTimer);
      this.#baselineTimer = null;
    }
    this.#removeTemporaryListeners();
    this.#unsubscribeDocument?.();
    this.#unsubscribeDocument = null;
    if (this.#captureElement && this.#pointerId !== null) {
      const element = this.#captureElement;
      const pointerId = this.#pointerId;
      this.#captureElement = null;
      try {
        if (!element.hasPointerCapture || element.hasPointerCapture(pointerId)) {
          element.releasePointerCapture?.(pointerId);
        }
      } catch {
        // Pointer may already be gone; cleanup is complete either way.
      }
    }
    this.#pointerId = null;
    this.#selectionBaselineReady = false;
    this.#baselineSelectionKey = null;
    this.#baselineDocumentKey = null;
  }

  #installTemporaryListeners(): void {
    if (this.#temporaryInstalled) return;
    this.#temporaryInstalled = true;
    window.addEventListener("pointermove", this.#onPointerMove, true);
    window.addEventListener("pointerup", this.#onPointerUp, true);
    window.addEventListener("pointercancel", this.#onPointerCancel, true);
    window.addEventListener("pointerdown", this.#onSecondPointerDown, true);
    window.addEventListener("lostpointercapture", this.#onLostCapture, true);
    window.addEventListener("wheel", this.#onWheel, { capture: true, passive: true });
    window.addEventListener("scroll", this.#onScroll, true);
    window.addEventListener("dragstart", this.#onDragStart, true);
    window.addEventListener("webkitmouseforcedown", this.#onForceDown, true);
    window.addEventListener("contextmenu", this.#onContextMenu, true);
    window.addEventListener("dblclick", this.#onDblClick, true);
    window.addEventListener("keydown", this.#onTemporaryKeyDown, true);
    window.addEventListener("blur", this.#onWindowBlur, false);
    window.addEventListener("pagehide", this.#onWindowBlur, false);
    window.addEventListener("compositionstart", this.#onCompositionStart, true);
    document.addEventListener("visibilitychange", this.#onVisibilityChange, true);
    document.addEventListener("focusin", this.#onFocusIn, true);
    document.addEventListener("selectionchange", this.#onSelectionChange, true);
    this.#unsubscribeDocument = this.#env.subscribeDocumentChange(() => {
      this.#onDocumentChange();
    });
  }

  #removeTemporaryListeners(): void {
    if (!this.#temporaryInstalled) return;
    this.#temporaryInstalled = false;
    window.removeEventListener("pointermove", this.#onPointerMove, true);
    window.removeEventListener("pointerup", this.#onPointerUp, true);
    window.removeEventListener("pointercancel", this.#onPointerCancel, true);
    window.removeEventListener("pointerdown", this.#onSecondPointerDown, true);
    window.removeEventListener("lostpointercapture", this.#onLostCapture, true);
    window.removeEventListener("wheel", this.#onWheel, { capture: true } as EventListenerOptions);
    window.removeEventListener("scroll", this.#onScroll, true);
    window.removeEventListener("dragstart", this.#onDragStart, true);
    window.removeEventListener("webkitmouseforcedown", this.#onForceDown, true);
    window.removeEventListener("contextmenu", this.#onContextMenu, true);
    window.removeEventListener("dblclick", this.#onDblClick, true);
    window.removeEventListener("keydown", this.#onTemporaryKeyDown, true);
    window.removeEventListener("blur", this.#onWindowBlur, false);
    window.removeEventListener("pagehide", this.#onWindowBlur, false);
    window.removeEventListener("compositionstart", this.#onCompositionStart, true);
    document.removeEventListener("visibilitychange", this.#onVisibilityChange, true);
    document.removeEventListener("focusin", this.#onFocusIn, true);
    document.removeEventListener("selectionchange", this.#onSelectionChange, true);
  }

  #armClickSuppression(source: DictationHoldSource): void {
    if (source === "body") {
      this.#suppressBodyClick = true;
      if (this.#suppressBodyTimer !== null) clearTimeout(this.#suppressBodyTimer);
      this.#suppressBodyTimer = setTimeout(() => {
        this.#suppressBodyTimer = null;
        this.#suppressBodyClick = false;
      }, 800);
    } else {
      this.#suppressButtonClick = true;
      if (this.#suppressButtonTimer !== null) clearTimeout(this.#suppressButtonTimer);
      this.#suppressButtonTimer = setTimeout(() => {
        this.#suppressButtonTimer = null;
        this.#suppressButtonClick = false;
      }, 800);
    }
  }

  #clearClickSuppression(source: DictationHoldSource): void {
    if (source === "body") {
      this.#suppressBodyClick = false;
      if (this.#suppressBodyTimer !== null) {
        clearTimeout(this.#suppressBodyTimer);
        this.#suppressBodyTimer = null;
      }
    } else {
      this.#suppressButtonClick = false;
      if (this.#suppressButtonTimer !== null) {
        clearTimeout(this.#suppressButtonTimer);
        this.#suppressButtonTimer = null;
      }
    }
  }

  #onPointerMove = (event: PointerEvent): void => {
    if (this.#status === "idle") return;
    if (this.#origin !== "pointer") return;
    if (
      this.#pointerId !== null &&
      event.pointerId !== undefined &&
      event.pointerId !== this.#pointerId
    ) {
      return;
    }
    const distance = Math.hypot(event.clientX - this.#startX, event.clientY - this.#startY);
    if (distance > DICTATION_MOVE_TOLERANCE_PX) {
      this.#cancelGesture("move", false);
    }
  };

  #onPointerUp = (event: PointerEvent): void => {
    if (this.#status === "idle" || this.#origin !== "pointer") return;
    if (
      this.#pointerId !== null &&
      event.pointerId !== undefined &&
      event.pointerId !== this.#pointerId
    ) {
      return;
    }
    if (this.#status === "holding") {
      this.#finishHolding("released");
    } else {
      // Short press: leave normal click/drag behavior untouched.
      this.#cleanupGesture();
      this.#status = "idle";
    }
  };

  #onPointerCancel = (): void => {
    this.#cancelGesture("pointercancel", false);
  };

  #onSecondPointerDown = (event: PointerEvent): void => {
    if (this.#status === "idle") return;
    if (this.#origin === "pointer" && event.pointerId === this.#pointerId) return;
    this.#cancelGesture("second-pointer", false);
  };

  #onLostCapture = (): void => {
    if (this.#status === "idle") return;
    this.#cancelGesture("lost-capture", false);
  };

  #onWheel = (): void => {
    this.#cancelGesture("wheel", false);
  };

  #onScroll = (event: Event): void => {
    if (this.#status === "idle") return;
    const target = event.target;
    if (
      target === document ||
      target === document.documentElement ||
      (target instanceof Node && this.#editorRoot.contains(target))
    ) {
      this.#cancelGesture("scroll", false);
    }
  };

  #onDragStart = (): void => {
    this.#cancelGesture("drag", false);
  };

  #onForceDown = (): void => {
    // `webkitmouseforcedown` indicates a real force click / system lookup.
    // `webkitmouseforcewillbegin` fires on ordinary presses and is deliberately ignored.
    this.#cancelGesture("force-click", false);
  };

  #onContextMenu = (): void => {
    this.#cancelGesture("contextmenu", false);
  };

  #onDblClick = (): void => {
    this.#cancelGesture("dblclick", false);
  };

  #onTemporaryKeyDown = (event: KeyboardEvent): void => {
    if (this.#status === "idle") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.#cancelGesture("escape", true);
      return;
    }
    if (
      this.#origin === "key" &&
      this.#source === "button" &&
      (event.code === "Space" || event.key === " ")
    ) {
      // Repeats from the same held Space must not cancel the hold.
      event.preventDefault();
      return;
    }
    this.#cancelGesture("key", false);
  };

  #onWindowBlur = (event?: Event): void => {
    // Non-capturing listener on window: an element losing focus never reaches
    // here as a Window target, so a Window target means the whole window lost
    // focus (WebKit focuses the button without blurring the window).
    const target = event?.target ?? null;
    if (target !== null && typeof Element !== "undefined" && target instanceof Element) return;
    this.#cancelGesture("blur", false);
  };

  #onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden" || document.hidden) {
      this.#cancelGesture("hidden", false);
    }
  };

  #onFocusIn = (event: FocusEvent): void => {
    if (this.#status === "idle") return;
    const target = event.target;
    if (this.#source === "body") {
      if (!(target instanceof Node) || !this.#editorRoot.contains(target)) {
        this.#cancelGesture("focus", false);
      }
      return;
    }
    // A button hold may keep focus on the trigger (Chromium) or leave it unchanged
    // (WebKit); any focusin that lands elsewhere means the hold lost focus.
    if (target instanceof Node && !this.#button.contains(target)) {
      this.#cancelGesture("focus", false);
    }
  };

  #onCompositionStart = (): void => {
    this.#cancelGesture("composition", false);
  };

  #onSelectionChange = (): void => {
    if (this.#status === "idle") return;
    if (!this.#selectionBaselineReady) return;
    const key = this.#env.readSelectionKey();
    if (key !== this.#baselineSelectionKey) {
      this.#cancelGesture("selection", false);
    }
  };

  #onDocumentChange = (): void => {
    if (this.#status === "idle") return;
    const key = this.#env.readDocumentKey();
    if (key !== this.#baselineDocumentKey) {
      this.#cancelGesture("document", false);
    }
  };
}
