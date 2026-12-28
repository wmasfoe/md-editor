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
const focusModeDuration = 2000;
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

function preventButtonBlur(event: MouseEvent): void {
  // WebKit does not move DOM focus onto a clicked <button>; preventing blur keeps the
  // hovered preview alive until click fires instead of dismissing on focusout.
  event.preventDefault();
}

/** Keep editor-local state in a closure to avoid the production class-field helpers. */
function createFootnotePreview(view: EditorView, modEnter: boolean) {
  const lifetime = new AbortController();
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView ?? window;
  const mac = /Mac|iPhone|iPad|iPod/u.test(win.navigator.platform);
  const layer = doc.createElement("div");
  layer.className = "cm-md-footnote-layer";
  layer.hidden = true;
  const body = doc.createElement("div");
  body.className = "cm-md-footnote-layer__body";
  body.id = `cm-md-footnote-body-${++nextLayerId}`;
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "cm-md-footnote-layer__button";
  const buttonLabel = doc.createElement("span");
  const keyHint = doc.createElement("kbd");
  keyHint.setAttribute("aria-hidden", "true");
  button.append(buttonLabel, keyHint);
  layer.append(body, button);
  const status = doc.createElement("div");
  status.className = "cm-md-footnote-status";
  status.setAttribute("role", "status");
  view.dom.append(layer, status);

  let returnPoint: ReturnPoint | null = null;
  let hovered: string | null = null;
  let dismissed: string | null = null;
  let previewId: string | null = null;
  let anchorId: string | null = null;
  let pressingLayer = false;
  let exitTimer = 0;
  let shortcutHeld = false;
  let focusModeTimer = 0;
  let announcementFrame = 0;
  let returnSize: ReturnType<typeof measureReturnLayer> | null = null;

  const options = { signal: lifetime.signal };
  const capture = { ...options, capture: true };
  view.dom.addEventListener("pointerover", pointerOver, options);
  view.dom.addEventListener("pointerout", pointerOut, options);
  view.dom.addEventListener("pointerdown", pointerDown, capture);
  view.dom.addEventListener("keydown", keyDown, capture);
  view.dom.addEventListener("focusin", focusChanged, options);
  view.dom.addEventListener("focusout", focusChanged, options);
  view.dom.addEventListener("compositionstart", startComposition, options);
  button.addEventListener("mousedown", preventButtonBlur, options);
  button.addEventListener("click", activate, options);
  win.addEventListener("pointerdown", dismissOutsideEditor, capture);
  win.addEventListener("pointerup", releaseLayerPress, options);
  win.addEventListener("pointercancel", releaseLayerPress, options);
  win.addEventListener("keyup", releaseShortcut, capture);
  win.addEventListener("blur", releaseShortcut, options);
  win.addEventListener("scroll", measure, { ...capture, passive: true });
  // Native scroll events stay within their own shadow tree.
  let root = view.dom.getRootNode();
  while (root.nodeType === 11 && "host" in root) {
    root.addEventListener("scroll", measure, { ...capture, passive: true });
    root = (root as ShadowRoot).host.getRootNode();
  }
  view.scrollDOM.addEventListener("scroll", measure, { ...options, passive: true });
  win.addEventListener("resize", measure, options);
  doc.fonts?.addEventListener("loadingdone", invalidateReturnSize, options);
  doc.fonts?.addEventListener("loadingerror", invalidateReturnSize, options);
  const resize =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => {
          // A theme can switch to an already loaded UI font without a FontFaceSet event.
          if (entries.some(({ target }) => target !== view.scrollDOM)) invalidateReturnSize();
          else measure();
        });
  resize?.observe(view.scrollDOM);
  resize?.observe(buttonLabel);
  resize?.observe(keyHint);

  function update(change: ViewUpdate): void {
    const modeChanged =
      change.startState.field(editorModeField) !== change.state.field(editorModeField);
    const selectionChanged = !change.startState.selection.eq(change.state.selection);
    const suggestion = change.state.field(suggestionField, false);
    if (selectionChanged || suggestion) endFocusMode();
    if (change.docChanged || modeChanged) {
      const wasReturning = returnPoint !== null;
      returnPoint = null;
      hovered = null;
      dismissed = selectedFootnote(change.state)?.id ?? null;
      hide();
      if (wasReturning && change.docChanged && !modeChanged) announceStale();
      return;
    }
    if (selectionChanged) {
      dismissed = null;
      if (returnPoint && !atReturnPoint()) returnPoint = null;
    } else if (change.transactions.some((tr) => tr.isUserEvent("select.pointer"))) {
      dismissed = null;
    }
    const indexChanged =
      change.startState.field(markdownRangeIndexField) !==
      change.state.field(markdownRangeIndexField);
    if (indexChanged && returnPoint && !validReturnPoint()) {
      returnPoint = null;
      announceStale();
    }
    if (
      selectionChanged ||
      indexChanged ||
      change.focusChanged ||
      change.transactions.some((tr) => tr.isUserEvent("select.pointer")) ||
      change.startState.field(suggestionField, false) !== suggestion ||
      change.transactions.some(syntaxPluginProjectionInputsChanged)
    )
      sync();
    if (change.geometryChanged) invalidateReturnSize();
    else if (change.viewportChanged) measure();
  }

  function destroy(): void {
    lifetime.abort();
    win.cancelAnimationFrame(announcementFrame);
    resize?.disconnect();
    cancelExit();
    endFocusMode();
    layer.remove();
    status.remove();
  }

  function text(key: string, fallback: string): string {
    return (
      readEditorMessageTranslator(view.state)?.(`editor.footnote.${key}`, fallback) ?? fallback
    );
  }

  function inWysiwyg(): boolean {
    return view.state.field(editorModeField) === "wysiwyg" && !view.dom.closest("[inert]");
  }

  function inEditorFocus(): boolean {
    const active = view.root.activeElement;
    return (
      !!active &&
      (active === view.contentDOM ||
        layer.contains(active) ||
        (view.contentDOM.contains(active) && !!active.closest(referenceSelector)))
    );
  }

  function refElement(target: EventTarget | null): HTMLElement | null {
    const element = (target as Element | null)?.closest?.<HTMLElement>(referenceSelector);
    return element && view.contentDOM.contains(element) ? element : null;
  }

  function inLayer(target: EventTarget | null): boolean {
    return !!target && (target as Node).nodeType > 0 && layer.contains(target as Node);
  }

  function pointerOver(event: PointerEvent): void {
    if (event.pointerType === "touch" || event.buttons || !inWysiwyg() || composing(view)) return;
    if (inLayer(event.target)) {
      cancelExit();
      return;
    }
    const ref = refElement(event.target);
    if (!ref || ref === refElement(event.relatedTarget)) return;
    const id = ref.dataset.recordId;
    if (!id || !footnoteById(view.state, id)) return;
    cancelExit();
    hovered = id;
    if (dismissed === id) dismissed = null;
    if (view.root.activeElement !== button) sync();
  }

  function pointerOut(event: PointerEvent): void {
    if (!hovered) return;
    const ref = refElement(event.target);
    if (ref?.dataset.recordId !== hovered && !inLayer(event.target)) return;
    if (
      (ref && ref === refElement(event.relatedTarget)) ||
      inLayer(event.relatedTarget) ||
      refElement(event.relatedTarget)?.dataset.recordId === hovered
    )
      return;
    cancelExit();
    // Keep the layer across the pointer's trip between the reference and the popup.
    exitTimer = win.setTimeout(() => {
      hovered = null;
      if (view.root.activeElement !== button) sync();
    }, pointerExitDelay);
  }

  function cancelExit(): void {
    win.clearTimeout(exitTimer);
    exitTimer = 0;
  }

  function pointerDown(event: PointerEvent): void {
    endFocusMode();
    if (inLayer(event.target)) {
      pressingLayer = true;
      return;
    }
    if (refElement(event.target)) return;
    dismissPreview();
  }

  function dismissOutsideEditor(event: PointerEvent): void {
    const editorRoot = view.dom.getRootNode();
    const boundary = editorRoot.nodeType === 11 ? (editorRoot as ShadowRoot).host : view.dom;
    if (event.composedPath().includes(boundary)) return;
    endFocusMode();
    dismissPreview();
  }

  function releaseLayerPress(event: PointerEvent): void {
    if (!pressingLayer) return;
    const inside =
      event.type === "pointerup" &&
      (event.composedPath().includes(layer) ||
        inLayer(view.root.elementFromPoint?.(event.clientX, event.clientY) ?? null));
    queueMicrotask(() => {
      if (lifetime.signal.aborted || !pressingLayer) return;
      pressingLayer = false;
      if (inside) {
        // Let the ordinary pointer-exit timer own the card while its selected text can be copied.
        cancelExit();
        hovered = previewId;
      } else {
        hovered = null;
        sync();
      }
    });
  }

  function focusChanged(event: FocusEvent): void {
    // Native Tab can run a microtask after focusout and before the button receives focus.
    // Keep the layer available during that transition. Its focusin will synchronize it.
    if (event.type === "focusout" && event.relatedTarget === button) return;
    if (event.type === "focusin" && event.target === button) {
      // The temporary traversal has done its job. Normal editing Tab resumes on return.
      endFocusMode();
    } else if (event.type === "focusout" && event.target === view.contentDOM) {
      endFocusMode();
    }
    // focusout fires before the next element receives focus, including a button in this layer.
    queueMicrotask(() => {
      if (lifetime.signal.aborted) return;
      if (!inEditorFocus()) {
        releaseShortcut();
        if (!pressingLayer && event.target !== button) hovered = null;
      }
      sync();
    });
  }

  function startComposition(): void {
    endFocusMode();
    dismissPreview();
  }

  function keyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing(view))
      return;
    if (event.key !== "Escape" && event.key !== "Tab") endFocusMode();
    const layerTarget = event.target === button;
    const contentTarget = event.target === view.contentDOM;
    if (event.key === "Escape") {
      // Table cells, inputs and the suggestion keymap keep their own Escape handling.
      if (!layerTarget && (!contentTarget || view.state.field(suggestionField, false))) return;
      if (
        contentTarget &&
        !focusModeTimer &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        canUseFocusMode()
      ) {
        // Keep the exact selection while using CodeMirror's normal Escape → Tab traversal.
        view.setTabFocusMode(focusModeDuration);
        focusModeTimer = win.setTimeout(endFocusMode, focusModeDuration);
      } else if (!(dismissPreview() || ((layerTarget || focusModeTimer) && dismissReturn())))
        return;
      event.preventDefault();
      event.stopPropagation();
    } else if (layerTarget && event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      view.focus();
    } else if (
      (contentTarget || layerTarget) &&
      event.key === "Enter" &&
      !event.altKey &&
      !event.shiftKey &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      runShortcut(event.repeat, layerTarget)
    ) {
      event.preventDefault();
      event.stopPropagation();
    } else if (layerTarget && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      // An unavailable modified shortcut must not become native plain-Enter activation.
      event.preventDefault();
    }
  }

  function releaseShortcut(): void {
    shortcutHeld = false;
  }

  function shortcutAvailable(): boolean {
    return modEnter && inWysiwyg() && !composing(view) && !view.state.field(suggestionField, false);
  }

  function runShortcut(repeat: boolean, layerTarget: boolean): boolean {
    if (!shortcutAvailable()) {
      shortcutHeld = false;
      return false;
    }
    const returning = atReturnPoint() && (!layerTarget || previewId === null);
    const id = layerTarget ? previewId : selectedFootnote(view.state)?.id;
    if (repeat) return shortcutHeld && (returning || !!id);
    shortcutHeld = false;
    if (returning) {
      shortcutHeld = true;
      returnToReference();
      return true;
    }
    if (!id) return false;
    shortcutHeld = true;
    jump(id);
    return true;
  }

  function atReturnPoint(): boolean {
    return (
      !!returnPoint &&
      selectedFootnote(view.state, "FootnoteDefinition")?.id === returnPoint.definitionId
    );
  }

  function validReturnPoint(): MarkdownRangeRecord | null {
    const point = returnPoint;
    if (!point || !atReturnPoint()) return null;
    const state = view.state;
    const reference = footnoteById(state, point.referenceId);
    if (!reference) return null;
    const resolved = resolveFootnote(state, reference);
    return resolved.status === "ready" && resolved.definition.id === point.definitionId
      ? reference
      : null;
  }

  function announceStatus(message: string): void {
    // Give the accessibility tree a chance to observe the cleared live region before replaying it.
    win.cancelAnimationFrame(announcementFrame);
    status.textContent = "";
    announcementFrame = win.requestAnimationFrame(() => {
      if (!lifetime.signal.aborted) status.textContent = message;
    });
  }

  function announceStale(): void {
    announceStatus(text("stale", "The footnote changed. Select its reference again."));
  }

  function activate(): void {
    if (!inWysiwyg() || composing(view)) return;
    if (previewId) jump(previewId);
    else if (returnPoint) returnToReference();
  }

  function jump(referenceId: string): void {
    const state = view.state;
    const reference = footnoteById(state, referenceId);
    if (!reference) {
      dismissPreview();
      announceStale();
      return;
    }
    const resolved = resolveFootnote(state, reference);
    if (resolved.status !== "ready") {
      // A failed shortcut still owns this exact footnote selection, so it cannot insert a paragraph.
      dismissed = null;
      sync();
      announceStatus(resolutionMessage(resolved.status));
      return;
    }
    const selection = state.selection.main;
    returnPoint = {
      referenceId,
      definitionId: resolved.definition.id,
      backward: selectedFootnote(state)?.id === referenceId && selection.head < selection.anchor,
    };
    hovered = null;
    previewId = null;
    goTo(resolved.definition, false);
  }

  function returnToReference(): void {
    const reference = validReturnPoint();
    const backward = returnPoint?.backward ?? false;
    returnPoint = null;
    hovered = null;
    if (!reference) {
      hide();
      announceStale();
      return;
    }
    goTo(reference, backward);
  }

  function goTo(record: MarkdownRangeRecord, backward: boolean): void {
    const { from, to } = record.fullRange;
    const selection = backward ? EditorSelection.range(to, from) : EditorSelection.range(from, to);
    view.dispatch({
      selection: EditorSelection.create([selection]),
      effects: [
        selectWysiwygAtomEffect.of({ recordId: record.id, extend: false }),
        EditorView.scrollIntoView(selection, { y: "center" }),
      ],
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    });
    view.focus();
  }

  function resolutionMessage(resolution: "missing" | "conflict"): string {
    return resolution === "missing"
      ? text("missing", "Footnote definition not found.")
      : text("conflict", "More than one definition matches this footnote.");
  }

  function dismissPreview(): boolean {
    if (!previewId) return false;
    dismissed = previewId;
    hovered = null;
    hide();
    if (atReturnPoint()) sync();
    return true;
  }

  function dismissReturn(): boolean {
    if (!returnPoint) return false;
    returnPoint = null;
    hide();
    return true;
  }

  function hide(): void {
    const heldFocus = inLayer(view.root.activeElement);
    cancelExit();
    endFocusMode();
    pressingLayer = false;
    previewId = null;
    anchorId = null;
    layer.hidden = true;
    button.tabIndex = -1;
    button.removeAttribute("aria-keyshortcuts");
    body.textContent = "";
    if (heldFocus) {
      // A view update cannot call focus until CodeMirror has finished painting its selection.
      queueMicrotask(() => {
        const active = view.root.activeElement;
        if (
          !lifetime.signal.aborted &&
          (!active || active === view.dom.ownerDocument.body || inLayer(active))
        )
          view.focus();
      });
    }
  }

  function endFocusMode(): void {
    if (!focusModeTimer) return;
    win.clearTimeout(focusModeTimer);
    focusModeTimer = 0;
    view.setTabFocusMode(false);
  }

  function tabAvailable(): boolean {
    const { state } = view;
    if (composing(view) || state.field(suggestionField, false)) return false;
    return (
      state.readOnly ||
      (forwardIndentIsBlocked(state) && !indentMarkdownList({ state, dispatch: () => {} }))
    );
  }

  function offersEscapeTab(returning: boolean): boolean {
    return (returning || !modEnter) && !view.state.field(suggestionField, false);
  }

  function canUseFocusMode(): boolean {
    const returning = previewId === null;
    return (
      !layer.hidden &&
      !button.hidden &&
      layer.style.visibility === "visible" &&
      offersEscapeTab(returning) &&
      (returning ? !!validReturnPoint() : selectedFootnote(view.state)?.id === previewId) &&
      !tabAvailable()
    );
  }

  function focusAction(): boolean {
    // The existing Tab arbiter has already refused every structural action and text edit.
    const selected = selectedFootnote(view.state)?.id;
    if (
      !inWysiwyg() ||
      composing(view) ||
      !(previewId === null ? atReturnPoint() : selected === previewId) ||
      !tabAvailable() ||
      layer.hidden ||
      layer.style.visibility !== "visible" ||
      button.hidden ||
      button.tabIndex < 0
    )
      return false;
    // With EditorView.editable=false (e.g. host edit locks), CodeMirror's DOMObserver still reads
    // stale DOM selection inside contentDOM during blur; clear only the DOM mirror, preserving state.selection.
    if (!view.state.facet(EditorView.editable)) {
      const selection = (view.root as Document).getSelection?.() ?? win.getSelection();
      if (selection?.rangeCount && view.contentDOM.contains(selection.anchorNode))
        selection.removeAllRanges();
    }
    button.focus({ preventScroll: true });
    return view.root.activeElement === button;
  }

  function sync(): void {
    if (!inWysiwyg() || composing(view)) {
      hide();
      return;
    }
    const { state } = view;
    const selected = selectedFootnote(state);
    const focused = view.root.activeElement === button;
    const holdingPreview = pressingLayer && previewId !== null;
    const hover = hovered && hovered !== dismissed ? footnoteById(state, hovered) : null;
    if (
      returnPoint &&
      !holdingPreview &&
      atReturnPoint() &&
      (!hover || (previewId === null && focused))
    ) {
      render(returnPoint.definitionId, null, true, true, focused);
      return;
    }
    const focusId = inEditorFocus()
      ? (refElement(view.root.activeElement)?.dataset.recordId ?? selected?.id)
      : null;
    // The layer shares a button and selectable body among all notes. Keep the anchor while its
    // button has focus or a pointer is selecting its body, even if the editor itself loses focus.
    const reference =
      focused || holdingPreview
        ? previewId && footnoteById(state, previewId)
        : (hover ?? (focusId && focusId !== dismissed ? footnoteById(state, focusId) : null));
    if (!reference) {
      hide();
      return;
    }
    const resolved = resolveFootnote(state, reference);
    const ready = resolved.status === "ready";
    if (focused && !ready) {
      hide();
      announceStale();
      return;
    }
    const message =
      resolved.status === "ready"
        ? definitionText(state, resolved.definition) || text("empty", "This footnote is empty.")
        : resolutionMessage(resolved.status);
    const selectedHere = selected?.id === reference.id;
    if (selectedHere && !ready && reference.id !== previewId) {
      announceStatus(message);
    }
    render(reference.id, message, ready, selectedHere, focused);
  }

  function render(
    id: string,
    message: string | null,
    available: boolean,
    selected: boolean,
    focused: boolean,
  ): void {
    const returning = message === null;
    const opening = layer.hidden || anchorId !== id || (previewId === null) !== returning;
    if (opening) endFocusMode();
    anchorId = id;
    previewId = returning ? null : id;
    layer.classList.toggle("cm-md-footnote-layer--hover", !returning && !selected && !focused);
    layer.classList.toggle("cm-md-footnote-layer--return", returning);
    layer.setAttribute("role", returning ? "group" : "dialog");
    layer.setAttribute(
      "aria-label",
      returning ? text("navigation", "Footnote navigation") : text("preview", "Footnote preview"),
    );
    body.hidden = returning;
    if (body.textContent !== (message ?? "")) body.textContent = message ?? "";
    if (returning) layer.removeAttribute("aria-describedby");
    else layer.setAttribute("aria-describedby", body.id);
    button.hidden = !available;
    if (returning) button.removeAttribute("aria-describedby");
    else button.setAttribute("aria-describedby", body.id);
    const tab = available && selected && tabAvailable();
    const escapeTab = available && selected && !tab && offersEscapeTab(returning);
    button.tabIndex = tab || escapeTab ? 0 : -1;
    const label = returning ? text("back", "Back to reference") : text("jump", "Go to definition");
    const modHint = available && (selected || focused) && shortcutAvailable();
    const hints = [];
    if (tab) hints.push("Tab");
    if (escapeTab) hints.push("Esc → Tab");
    if (modHint) hints.push(mac ? "⌘ Enter" : "Ctrl+Enter");
    const hint = hints.join(" · ");
    if (opening || buttonLabel.textContent !== label || keyHint.textContent !== hint) {
      returnSize = null;
      buttonLabel.textContent = label;
      keyHint.textContent = hint;
    }
    keyHint.hidden = !hints.length;
    if (modHint) button.setAttribute("aria-keyshortcuts", mac ? "Meta+Enter" : "Control+Enter");
    else button.removeAttribute("aria-keyshortcuts");
    if (opening) layer.style.visibility = "hidden";
    layer.hidden = false;
    measure();
  }

  function invalidateReturnSize(): void {
    returnSize = null;
    measure();
  }

  function measure(): void {
    if (layer.hidden) return;
    view.requestMeasure({
      key: measure,
      read: () => {
        const id = anchorId;
        if (!id || !inWysiwyg()) return null;
        // The internal ID contains only the kind, source offsets and fingerprint.
        const anchor = view.contentDOM.querySelector<HTMLElement>(`[data-record-id="${id}"]`);
        return anchor && measureFootnoteLayer(view, anchor, previewId === null, returnSize);
      },
      write: (placement) => {
        if (layer.hidden) return;
        if (placement) {
          if ("availableWidth" in placement) {
            returnSize = measureReturnLayer(layer, placement.availableWidth);
            measure();
          } else placeFootnoteLayer(layer, placement);
        } else if (previewId) dismissPreview();
        else {
          if (inLayer(view.root.activeElement)) view.focus();
          layer.style.visibility = "hidden";
        }
      },
    });
  }

  return { update, destroy, focusAction };
}

export function footnotePreviewExtension(modEnter: boolean): Extension {
  const plugin = ViewPlugin.define((view) => createFootnotePreview(view, modEnter));
  return [plugin, footnoteTabEscapeFacet.of((view) => view.plugin(plugin)?.focusAction() ?? false)];
}
