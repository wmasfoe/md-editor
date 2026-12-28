import { EditorSelection, Transaction, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField } from "../markdown/range-index.ts";
import { editorModeField } from "../mode.ts";
import {
  readEditorMessageTranslator,
  syntaxPluginProjectionInputsChanged,
} from "../plugins/editor-messages.ts";
import { indentMarkdownList } from "../wysiwyg/editing/markdown-commands.ts";
import { forwardIndentIsBlocked } from "../wysiwyg/editing/paragraph-indent.ts";
import { wysiwygProjectionField } from "../wysiwyg/state/projection-field.ts";
import { selectWysiwygAtomEffect } from "../wysiwyg/state/types.ts";
import { suggestionField } from "../wysiwyg/view/suggestion.ts";
import { definitionText, footnoteById, resolveFootnote, selectedFootnote } from "./model.ts";
import { measureFootnoteLayer, measureReturnLayer, placeFootnoteLayer } from "./placement.ts";
import { footnoteTabEscapeFacet } from "./tab-escape.ts";

const referenceSelector =
  '.cm-md-default-atom[data-syntax-kind="footnote"]:not(.cm-md-default-atom--block)';
const pointerExitDelay = 180;
let nextLayerId = 0;

interface ReturnPoint {
  readonly referenceId: string;
  readonly definitionId: string;
  readonly backward: boolean;
}

function composing(view: EditorView): boolean {
  return (
    view.compositionStarted ||
    !!view.state.field(wysiwygProjectionField, false)?.compositionGuardRanges.length
  );
}

class FootnotePreview {
  readonly #lifetime = new AbortController();
  readonly #layer: HTMLDivElement;
  readonly #body: HTMLDivElement;
  readonly #button: HTMLButtonElement;
  readonly #buttonLabel: HTMLSpanElement;
  readonly #keyHint: HTMLElement;
  readonly #status: HTMLDivElement;
  readonly #resize: ResizeObserver | undefined;
  readonly #win: Window;
  readonly #mac: boolean;
  #returnPoint: ReturnPoint | null = null;
  #hovered: string | null = null;
  #dismissed: string | null = null;
  #previewId: string | null = null;
  #anchorId: string | null = null;
  #pressingLayer = false;
  #exitTimer = 0;
  #shortcutHeld = false;
  #announcementFrame = 0;
  #returnSize: ReturnType<typeof measureReturnLayer> | null = null;

  constructor(
    readonly view: EditorView,
    readonly modEnter: boolean,
  ) {
    const doc = view.dom.ownerDocument;
    this.#win = doc.defaultView ?? window;
    this.#mac = /Mac|iPhone|iPad|iPod/u.test(this.#win.navigator.platform);
    this.#layer = doc.createElement("div");
    this.#layer.className = "cm-md-footnote-layer";
    this.#layer.hidden = true;
    this.#body = doc.createElement("div");
    this.#body.className = "cm-md-footnote-layer__body";
    this.#body.id = `cm-md-footnote-body-${++nextLayerId}`;
    this.#button = doc.createElement("button");
    this.#button.type = "button";
    this.#button.className = "cm-md-footnote-layer__button";
    this.#buttonLabel = doc.createElement("span");
    this.#keyHint = doc.createElement("kbd");
    this.#keyHint.setAttribute("aria-hidden", "true");
    this.#button.append(this.#buttonLabel, this.#keyHint);
    this.#layer.append(this.#body, this.#button);
    this.#status = doc.createElement("div");
    this.#status.className = "cm-md-footnote-status";
    this.#status.setAttribute("role", "status");
    view.dom.append(this.#layer, this.#status);

    const options = { signal: this.#lifetime.signal };
    const capture = { ...options, capture: true };
    view.dom.addEventListener("pointerover", this.#pointerOver, options);
    view.dom.addEventListener("pointerout", this.#pointerOut, options);
    view.dom.addEventListener("pointerdown", this.#pointerDown, capture);
    view.dom.addEventListener("keydown", this.#keyDown, capture);
    view.dom.addEventListener("focusin", this.#focusChanged, options);
    view.dom.addEventListener("focusout", this.#focusChanged, options);
    view.dom.addEventListener("compositionstart", this.#startComposition, options);
    this.#button.addEventListener("mousedown", this.#preventButtonBlur, options);
    this.#button.addEventListener("click", this.#activate, options);
    this.#win.addEventListener("pointerup", this.#releaseLayerPress, options);
    this.#win.addEventListener("pointercancel", this.#releaseLayerPress, options);
    this.#win.addEventListener("keyup", this.#releaseShortcut, capture);
    this.#win.addEventListener("blur", this.#releaseShortcut, options);
    this.#win.addEventListener("scroll", this.measure, { ...capture, passive: true });
    view.scrollDOM.addEventListener("scroll", this.measure, { ...options, passive: true });
    this.#win.addEventListener("resize", this.measure, options);
    if (typeof ResizeObserver !== "undefined") {
      this.#resize = new ResizeObserver(this.measure);
      this.#resize.observe(view.scrollDOM);
    }
  }

  update(update: ViewUpdate): void {
    const modeChanged =
      update.startState.field(editorModeField) !== update.state.field(editorModeField);
    const selectionChanged = !update.startState.selection.eq(update.state.selection);
    if (update.docChanged || modeChanged) {
      const wasReturning = this.#returnPoint !== null;
      this.#returnPoint = null;
      this.#hovered = null;
      this.#dismissed = selectedFootnote(update.state)?.id ?? null;
      this.#hide();
      if (wasReturning && update.docChanged && !modeChanged) this.#announceStale();
      return;
    }
    if (selectionChanged) {
      this.#dismissed = null;
      if (this.#returnPoint && !this.#atReturnPoint()) this.#returnPoint = null;
    } else if (update.transactions.some((tr) => tr.isUserEvent("select.pointer"))) {
      this.#dismissed = null;
    }
    const indexChanged =
      update.startState.field(markdownRangeIndexField) !==
      update.state.field(markdownRangeIndexField);
    if (indexChanged && this.#returnPoint && !this.#validReturnPoint()) {
      this.#returnPoint = null;
      this.#announceStale();
    }
    if (
      selectionChanged ||
      indexChanged ||
      update.focusChanged ||
      update.transactions.some((tr) => tr.isUserEvent("select.pointer")) ||
      update.startState.field(suggestionField, false) !==
        update.state.field(suggestionField, false) ||
      update.transactions.some(syntaxPluginProjectionInputsChanged)
    )
      this.#sync();
    if (update.geometryChanged || update.viewportChanged) this.measure();
  }

  destroy(): void {
    this.#lifetime.abort();
    this.#win.cancelAnimationFrame(this.#announcementFrame);
    this.#resize?.disconnect();
    this.#cancelExit();
    this.#layer.remove();
    this.#status.remove();
  }

  #text(key: string, fallback: string): string {
    return (
      readEditorMessageTranslator(this.view.state)?.(`editor.footnote.${key}`, fallback) ?? fallback
    );
  }

  #inWysiwyg(): boolean {
    return (
      this.view.state.field(editorModeField) === "wysiwyg" && !this.view.dom.closest("[inert]")
    );
  }

  #inEditorFocus(): boolean {
    const active = this.view.root.activeElement;
    return (
      !!active &&
      (active === this.view.contentDOM ||
        this.#layer.contains(active) ||
        (this.view.contentDOM.contains(active) && !!active.closest(referenceSelector)))
    );
  }

  #refElement(target: EventTarget | null): HTMLElement | null {
    const element = (target as Element | null)?.closest?.<HTMLElement>(referenceSelector);
    return element && this.view.contentDOM.contains(element) ? element : null;
  }

  #inLayer(target: EventTarget | null): boolean {
    return !!target && (target as Node).nodeType > 0 && this.#layer.contains(target as Node);
  }

  #pointerOver = (event: PointerEvent): void => {
    if (
      event.pointerType === "touch" ||
      event.buttons ||
      !this.#inWysiwyg() ||
      composing(this.view)
    )
      return;
    if (this.#inLayer(event.target)) {
      this.#cancelExit();
      return;
    }
    const ref = this.#refElement(event.target);
    if (!ref || ref === this.#refElement(event.relatedTarget)) return;
    const id = ref.dataset.recordId;
    if (!id || !footnoteById(this.view.state, id)) return;
    this.#cancelExit();
    this.#hovered = id;
    if (this.#dismissed === id) this.#dismissed = null;
    this.#sync();
  };

  #pointerOut = (event: PointerEvent): void => {
    if (!this.#hovered) return;
    const ref = this.#refElement(event.target);
    if (ref?.dataset.recordId !== this.#hovered && !this.#inLayer(event.target)) return;
    if (
      (ref && ref === this.#refElement(event.relatedTarget)) ||
      this.#inLayer(event.relatedTarget) ||
      this.#refElement(event.relatedTarget)?.dataset.recordId === this.#hovered
    )
      return;
    this.#cancelExit();
    // Keep the layer across the pointer's trip between the reference and the popup.
    this.#exitTimer = this.#win.setTimeout(() => {
      this.#hovered = null;
      this.#sync();
    }, pointerExitDelay);
  };

  #cancelExit(): void {
    this.#win.clearTimeout(this.#exitTimer);
    this.#exitTimer = 0;
  }

  #pointerDown = (event: PointerEvent): void => {
    if (this.#inLayer(event.target)) {
      this.#pressingLayer = true;
      return;
    }
    if (this.#refElement(event.target)) return;
    this.#dismissPreview();
  };

  #preventButtonBlur = (event: MouseEvent): void => {
    // WebKit does not move DOM focus onto a clicked <button>; preventing blur keeps the
    // hovered preview alive until click fires instead of dismissing on focusout.
    event.preventDefault();
  };

  #releaseLayerPress = (): void => {
    if (!this.#pressingLayer) return;
    queueMicrotask(() => {
      this.#pressingLayer = false;
    });
  };

  #focusChanged = (): void => {
    // focusout fires before the next element receives focus, including a button in this layer.
    queueMicrotask(() => {
      if (this.#lifetime.signal.aborted) return;
      if (!this.#inEditorFocus()) {
        this.#releaseShortcut();
        if (!this.#pressingLayer) this.#hovered = null;
      }
      this.#sync();
    });
  };

  #startComposition = (): void => {
    this.#dismissPreview();
  };

  #keyDown = (event: KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      composing(this.view)
    )
      return;
    const inLayer = this.#inLayer(event.target);
    if (event.key === "Escape" && (this.#dismissPreview() || (inLayer && this.#dismissReturn()))) {
      event.preventDefault();
      event.stopPropagation();
    } else if (inLayer && event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      this.view.focus();
    } else if (
      this.modEnter &&
      (event.target === this.view.contentDOM || inLayer) &&
      event.key === "Enter" &&
      !event.altKey &&
      !event.shiftKey &&
      (this.#mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      this.#inWysiwyg() &&
      this.#runShortcut(event.repeat)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  #releaseShortcut = (): void => {
    this.#shortcutHeld = false;
  };

  #runShortcut(repeat: boolean): boolean {
    if (this.view.state.field(suggestionField, false)) {
      this.#shortcutHeld = false;
      return false;
    }
    if (repeat) {
      return this.#shortcutHeld && (this.#atReturnPoint() || !!selectedFootnote(this.view.state));
    }
    this.#shortcutHeld = false;
    if (this.#atReturnPoint()) {
      this.#shortcutHeld = true;
      this.#returnToReference();
      return true;
    }
    const reference = selectedFootnote(this.view.state);
    if (!reference) return false;
    this.#shortcutHeld = true;
    this.#jump(reference.id);
    return true;
  }

  #atReturnPoint(): boolean {
    return (
      !!this.#returnPoint &&
      selectedFootnote(this.view.state, "FootnoteDefinition")?.id === this.#returnPoint.definitionId
    );
  }

  #validReturnPoint(): MarkdownRangeRecord | null {
    const point = this.#returnPoint;
    if (!point || !this.#atReturnPoint()) return null;
    const state = this.view.state;
    const reference = footnoteById(state, point.referenceId);
    if (!reference) return null;
    const resolved = resolveFootnote(state, reference);
    return resolved.status === "ready" && resolved.definition.id === point.definitionId
      ? reference
      : null;
  }

  #announceStatus(message: string): void {
    // Give the accessibility tree a chance to observe the cleared live region before replaying it.
    this.#win.cancelAnimationFrame(this.#announcementFrame);
    this.#status.textContent = "";
    this.#announcementFrame = this.#win.requestAnimationFrame(() => {
      if (!this.#lifetime.signal.aborted) this.#status.textContent = message;
    });
  }

  #announceStale(): void {
    this.#announceStatus(this.#text("stale", "The footnote changed. Select its reference again."));
  }

  #activate = (): void => {
    if (!this.#inWysiwyg() || composing(this.view)) return;
    if (this.#previewId) this.#jump(this.#previewId);
    else if (this.#returnPoint) this.#returnToReference();
  };

  #jump(referenceId: string): void {
    const state = this.view.state;
    const reference = footnoteById(state, referenceId);
    if (!reference) {
      this.#dismissPreview();
      this.#announceStale();
      return;
    }
    const resolved = resolveFootnote(state, reference);
    if (resolved.status !== "ready") {
      // A failed shortcut still owns this exact footnote selection, so it cannot insert a paragraph.
      this.#dismissed = null;
      this.#sync();
      this.#announceStatus(this.#resolutionMessage(resolved.status));
      return;
    }
    const selection = state.selection.main;
    this.#returnPoint = {
      referenceId,
      definitionId: resolved.definition.id,
      backward: selectedFootnote(state)?.id === referenceId && selection.head < selection.anchor,
    };
    this.#hovered = null;
    this.#previewId = null;
    this.#goTo(resolved.definition, false);
  }

  #returnToReference(): void {
    const reference = this.#validReturnPoint();
    const backward = this.#returnPoint?.backward ?? false;
    this.#returnPoint = null;
    this.#hovered = null;
    if (!reference) {
      this.#hide();
      this.#announceStale();
      return;
    }
    this.#goTo(reference, backward);
  }

  #goTo(record: MarkdownRangeRecord, backward: boolean): void {
    const { from, to } = record.fullRange;
    const selection = backward ? EditorSelection.range(to, from) : EditorSelection.range(from, to);
    this.view.dispatch({
      selection: EditorSelection.create([selection]),
      effects: [
        selectWysiwygAtomEffect.of({ recordId: record.id, extend: false }),
        EditorView.scrollIntoView(selection, { y: "center" }),
      ],
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    });
    this.view.focus();
  }

  #resolutionMessage(status: "missing" | "conflict"): string {
    return status === "missing"
      ? this.#text("missing", "Footnote definition not found.")
      : this.#text("conflict", "More than one definition matches this footnote.");
  }

  #dismissPreview(): boolean {
    if (!this.#previewId) return false;
    this.#dismissed = this.#previewId;
    this.#hovered = null;
    this.#hide();
    if (this.#atReturnPoint()) this.#sync();
    return true;
  }

  #dismissReturn(): boolean {
    if (!this.#returnPoint) return false;
    this.#returnPoint = null;
    this.#hide();
    return true;
  }

  #hide(): void {
    const heldFocus = this.#inLayer(this.view.root.activeElement);
    this.#cancelExit();
    this.#previewId = null;
    this.#anchorId = null;
    this.#layer.hidden = true;
    this.#body.textContent = "";
    if (heldFocus) {
      // A view update cannot call focus until CodeMirror has finished painting its selection.
      queueMicrotask(() => {
        const active = this.view.root.activeElement;
        if (
          !this.#lifetime.signal.aborted &&
          (!active || active === this.view.dom.ownerDocument.body || this.#inLayer(active))
        )
          this.view.focus();
      });
    }
  }

  #tabAvailable(): boolean {
    const { state } = this.view;
    if (composing(this.view) || state.field(suggestionField, false)) return false;
    return (
      state.readOnly ||
      (forwardIndentIsBlocked(state) && !indentMarkdownList({ state, dispatch: () => {} }))
    );
  }

  focusAction(): boolean {
    // The existing Tab arbiter has already refused every structural action and text edit.
    const selected = selectedFootnote(this.view.state)?.id;
    if (
      !this.#inWysiwyg() ||
      composing(this.view) ||
      !(this.#atReturnPoint() || (selected && selected === this.#previewId)) ||
      this.#layer.hidden ||
      this.#layer.style.visibility !== "visible" ||
      this.#button.hidden ||
      this.#button.tabIndex < 0
    )
      return false;
    // With EditorView.editable=false (e.g. host edit locks), CodeMirror's DOMObserver still reads
    // stale DOM selection inside contentDOM during blur; clear only the DOM mirror, preserving state.selection.
    if (!this.view.state.facet(EditorView.editable)) {
      const selection = (this.view.root as Document).getSelection?.() ?? this.#win.getSelection();
      if (selection?.rangeCount && this.view.contentDOM.contains(selection.anchorNode))
        selection.removeAllRanges();
    }
    this.#button.focus({ preventScroll: true });
    return this.view.root.activeElement === this.#button;
  }

  #sync(): void {
    if (!this.#inWysiwyg() || composing(this.view)) {
      this.#hide();
      return;
    }
    const { state } = this.view;
    const selected = selectedFootnote(state);
    const hover =
      this.#hovered && this.#hovered !== this.#dismissed
        ? footnoteById(state, this.#hovered)
        : null;
    if (
      this.#returnPoint &&
      this.#atReturnPoint() &&
      (!hover || (this.#previewId === null && this.view.root.activeElement === this.#button))
    ) {
      this.#render(this.#returnPoint.definitionId, null, true, this.#tabAvailable(), true);
      return;
    }
    const focusId = this.#inEditorFocus()
      ? (this.#refElement(this.view.root.activeElement)?.dataset.recordId ?? selected?.id)
      : null;
    const reference =
      hover ?? (focusId && focusId !== this.#dismissed ? footnoteById(state, focusId) : null);
    if (!reference) {
      this.#hide();
      return;
    }
    const resolved = resolveFootnote(state, reference);
    const ready = resolved.status === "ready";
    const message =
      resolved.status === "ready"
        ? definitionText(state, resolved.definition) ||
          this.#text("empty", "This footnote is empty.")
        : this.#resolutionMessage(resolved.status);
    const selectedHere = selected?.id === reference.id;
    if (selectedHere && !ready && reference.id !== this.#previewId) {
      this.#announceStatus(message);
    }
    this.#render(
      reference.id,
      message,
      ready,
      selectedHere && ready && this.#tabAvailable(),
      selectedHere,
    );
  }

  #render(
    id: string,
    message: string | null,
    available: boolean,
    tab: boolean,
    shortcut: boolean,
  ): void {
    const returning = message === null;
    const opening =
      this.#layer.hidden || this.#anchorId !== id || (this.#previewId === null) !== returning;
    this.#anchorId = id;
    this.#previewId = returning ? null : id;
    this.#layer.classList.toggle("cm-md-footnote-layer--hover", !returning && !shortcut);
    this.#layer.classList.toggle("cm-md-footnote-layer--return", returning);
    this.#layer.setAttribute("role", returning ? "group" : "dialog");
    this.#layer.setAttribute(
      "aria-label",
      returning
        ? this.#text("navigation", "Footnote navigation")
        : this.#text("preview", "Footnote preview"),
    );
    this.#body.hidden = returning;
    if (this.#body.textContent !== (message ?? "")) this.#body.textContent = message ?? "";
    if (returning) this.#layer.removeAttribute("aria-describedby");
    else this.#layer.setAttribute("aria-describedby", this.#body.id);
    this.#button.hidden = !available;
    if (returning) this.#button.removeAttribute("aria-describedby");
    else this.#button.setAttribute("aria-describedby", this.#body.id);
    this.#button.tabIndex = tab ? 0 : -1;
    const label = returning
      ? this.#text("back", "Back to reference")
      : this.#text("jump", "Go to definition");
    const modHint = this.modEnter && shortcut;
    const hints = [];
    if (tab) hints.push("Tab");
    if (modHint) hints.push(this.#mac ? "⌘ Enter" : "Ctrl+Enter");
    const hint = hints.join(" · ");
    if (opening || this.#buttonLabel.textContent !== label || this.#keyHint.textContent !== hint) {
      this.#returnSize = null;
      this.#buttonLabel.textContent = label;
      this.#keyHint.textContent = hint;
    }
    this.#keyHint.hidden = !hints.length;
    if (modHint)
      this.#button.setAttribute("aria-keyshortcuts", this.#mac ? "Meta+Enter" : "Control+Enter");
    else this.#button.removeAttribute("aria-keyshortcuts");
    if (opening) this.#layer.style.visibility = "hidden";
    this.#layer.hidden = false;
    this.measure();
  }

  measure = (): void => {
    if (this.#layer.hidden) return;
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        const anchorId = this.#anchorId;
        if (!anchorId || !this.#inWysiwyg()) return null;
        // The internal ID contains only the kind, source offsets and fingerprint.
        const anchor = view.contentDOM.querySelector<HTMLElement>(`[data-record-id="${anchorId}"]`);
        return (
          anchor && measureFootnoteLayer(view, anchor, this.#previewId === null, this.#returnSize)
        );
      },
      write: (placement) => {
        if (this.#layer.hidden) return;
        if (placement) {
          if ("availableWidth" in placement) {
            this.#returnSize = measureReturnLayer(this.#layer, placement.availableWidth);
            this.measure();
          } else placeFootnoteLayer(this.#layer, placement);
        } else if (this.#previewId) this.#dismissPreview();
        else {
          if (this.#inLayer(this.view.root.activeElement)) this.view.focus();
          this.#layer.style.visibility = "hidden";
        }
      },
    });
  };
}

export function footnotePreviewExtension(modEnter: boolean): Extension {
  const plugin = ViewPlugin.define((view) => new FootnotePreview(view, modEnter));
  return [plugin, footnoteTabEscapeFacet.of((view) => view.plugin(plugin)?.focusAction() ?? false)];
}
