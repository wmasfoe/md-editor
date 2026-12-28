/**
 * @fileoverview Editor boundary for dictation.
 *
 * The controller only knows about capturing a source range and committing
 * formatted text. All document/version/selection checks stay here and delegate
 * the actual write to the editor's isolated selection-replacement port.
 */
import type { DocumentSnapshot, EditorMode } from "@md-editor/core";
import type { DictationFormatContext, SelectionClientRect } from "./types.ts";
import { classifyDictationContext, readDictationSurroundingText } from "./markdown-context.ts";

export type DictationHoldSource = "body" | "button";

export interface DictationSelectionSnapshot {
  readonly clientId: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly head: number;
  readonly anchor: number;
  readonly editAccessToken?: string | undefined;
}

export interface DictationSelectionReplacementResult {
  readonly status: "applied" | "stale" | "composing" | "destroyed" | "rejected" | "noop";
}

/** Minimal editor surface required by the adapter; real CodeMirror ports satisfy it. */
export interface DictationEditorPorts {
  readonly isComposing: () => boolean;
  readonly getSelectionSnapshot: () => DictationSelectionSnapshot;
  readonly getSelectionRangeCount?: () => number;
  readonly getSelectionClientRect?: () => SelectionClientRect | null;
  readonly applySelectionReplacement: (request: {
    readonly clientId: string;
    readonly documentGeneration: number;
    readonly contentRevision: number;
    readonly from: number;
    readonly to: number;
    readonly originalText: string;
    readonly replacement: string;
    readonly highlightInserted?: boolean;
    readonly editAccessToken?: string | undefined;
  }) => DictationSelectionReplacementResult;
  readonly focus: () => void;
}

export interface DictationEditorTarget {
  /** Identity of the editor instance that captured the range. */
  readonly token: object;
  readonly editSignal?: AbortSignal | undefined;
  readonly editAccessToken?: string | undefined;
  readonly clientId: string;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly markdown: string;
  readonly mode: EditorMode;
  readonly filePath: string | null;
  readonly from: number;
  readonly to: number;
  readonly originalText: string;
  readonly head: number;
  readonly anchor: number;
  readonly before: string;
  readonly after: string;
  readonly caretRect: SelectionClientRect | null;
}

export type DictationCaptureFailure =
  "blocked" | "unavailable" | "composing" | "multi-cursor" | "selection" | "focus" | "mismatch";

export type DictationCaptureResult =
  | { readonly ok: true; readonly target: DictationEditorTarget }
  | { readonly ok: false; readonly reason: DictationCaptureFailure };

export type DictationCommitResult =
  | { readonly status: "applied" | "noop" }
  | { readonly status: "stale" | "composing" | "noEditor" | "failed" };

export interface DictationEditorAdapter {
  /** Cheap pre-arm guard used at pointer/key down before starting a hold timer. */
  canArm(source: DictationHoldSource): boolean;
  /** Capture the selection exactly when the hold threshold is reached. */
  capture(source: DictationHoldSource): DictationCaptureResult;
  /** Revalidate editor identity, document version, selection and input state. */
  isTargetValid(target: DictationEditorTarget): boolean;
  /**
   * Resolve the Markdown context only when a valid final is about to be
   * formatted/written; capture-time must stay a cheap same-line slice.
   */
  resolveContext(target: DictationEditorTarget): DictationFormatContext;
  /** Apply formatted text once through the editor transaction port. */
  commit(target: DictationEditorTarget, formatted: string): DictationCommitResult;
}

export interface DictationRendererAccess {
  readonly status: "available" | "unavailable";
  readonly ports?: DictationEditorPorts | null;
}

export interface DesktopDictationEditorOptions {
  readonly getRendererPorts: () => DictationRendererAccess;
  readonly getSnapshot: () => DocumentSnapshot;
  readonly getEditSignal?: () => AbortSignal | undefined;
  /** True when a modal, asset preview, graph, or other non-editor surface is active. */
  readonly isBlocked: () => boolean;
  /** DOM focus hook; tests can inject a stable value. */
  readonly isBodyFocused?: () => boolean;
  readonly hasDocumentFocus?: () => boolean;
  /** Test seam: defaults to the line-scanner context classifier. */
  readonly classifyContext?: typeof classifyDictationContext;
}

function defaultIsBodyFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active) return false;
  const content = active.closest?.<HTMLElement>(".cm-content");
  if (!content) return false;
  const root = content.closest<HTMLElement>("[data-dictation-editor-root]");
  return root !== null;
}

function defaultHasDocumentFocus(): boolean {
  if (typeof document === "undefined") return false;
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

function editorPorts(access: DictationRendererAccess): DictationEditorPorts | null {
  if (access.status !== "available") return null;
  return access.ports ?? null;
}

function selectionRangeCount(ports: DictationEditorPorts): number {
  try {
    return ports.getSelectionRangeCount?.() ?? 1;
  } catch {
    return 1;
  }
}

function selectionClientRect(ports: DictationEditorPorts): SelectionClientRect | null {
  try {
    return ports.getSelectionClientRect?.() ?? null;
  } catch {
    return null;
  }
}

function selectionMatches(
  selection: DictationSelectionSnapshot,
  target: Pick<
    DictationEditorTarget,
    "from" | "to" | "originalText" | "head" | "anchor" | "editAccessToken"
  >,
): boolean {
  return (
    selection.from === target.from &&
    selection.to === target.to &&
    selection.text === target.originalText &&
    selection.head === target.head &&
    selection.anchor === target.anchor &&
    selection.editAccessToken === target.editAccessToken
  );
}

export function createDesktopDictationEditor(
  options: DesktopDictationEditorOptions,
): DictationEditorAdapter {
  const isBodyFocused = options.isBodyFocused ?? defaultIsBodyFocused;
  const hasDocumentFocus = options.hasDocumentFocus ?? defaultHasDocumentFocus;
  const classifyContext = options.classifyContext ?? classifyDictationContext;

  function checkReady(
    source: DictationHoldSource,
    mode: "arm" | "capture",
  ):
    | { readonly ok: true; readonly ports: DictationEditorPorts }
    | { readonly ok: false; readonly reason: DictationCaptureFailure } {
    if (options.isBlocked() || options.getEditSignal?.()?.aborted)
      return { ok: false, reason: "blocked" };
    if (!hasDocumentFocus()) return { ok: false, reason: "focus" };
    const ports = editorPorts(options.getRendererPorts());
    if (!ports) return { ok: false, reason: "unavailable" };
    if (ports.isComposing()) return { ok: false, reason: "composing" };
    if (selectionRangeCount(ports) !== 1) return { ok: false, reason: "multi-cursor" };
    if (source === "body") {
      // Arming only requires a focused window and no pre-existing selection:
      // the normal click is allowed to move focus into the editor first. At the
      // threshold `capture` re-checks that focus actually landed in the body.
      const selection = ports.getSelectionSnapshot();
      if (selection.from !== selection.to) return { ok: false, reason: "selection" };
      if (mode === "capture" && !isBodyFocused()) return { ok: false, reason: "focus" };
    } else if (mode === "capture") {
      // Selection is allowed for the explicit button hold, but only a single range.
      if (selectionRangeCount(ports) !== 1) return { ok: false, reason: "multi-cursor" };
    }
    return { ok: true, ports };
  }

  function canArm(source: DictationHoldSource): boolean {
    return checkReady(source, "arm").ok;
  }

  function capture(source: DictationHoldSource): DictationCaptureResult {
    const ready = checkReady(source, "capture");
    if (!ready.ok) return ready;
    const { ports } = ready;
    const snapshot = options.getSnapshot();
    const selection = ports.getSelectionSnapshot();
    if (source === "body" && selection.from !== selection.to) {
      return { ok: false, reason: "selection" };
    }
    const markdown = snapshot.markdown;
    if (
      !Number.isSafeInteger(selection.from) ||
      !Number.isSafeInteger(selection.to) ||
      selection.from < 0 ||
      selection.to < selection.from ||
      selection.to > markdown.length ||
      markdown.slice(selection.from, selection.to) !== selection.text
    ) {
      return { ok: false, reason: "mismatch" };
    }
    // Capture stays cheap: same-line slices only, no document AST/line scan.
    const surrounding = readDictationSurroundingText(markdown, selection.from, selection.to);
    const caretRect = selectionClientRect(ports);
    return {
      ok: true,
      target: {
        token: ports,
        editSignal: options.getEditSignal?.(),
        ...(selection.editAccessToken !== undefined
          ? { editAccessToken: selection.editAccessToken }
          : {}),
        clientId: selection.clientId,
        documentGeneration: snapshot.documentGeneration,
        contentRevision: snapshot.contentRevision,
        markdown,
        mode: snapshot.mode,
        filePath: snapshot.filePath,
        from: selection.from,
        to: selection.to,
        originalText: selection.text,
        head: selection.head,
        anchor: selection.anchor,
        before: surrounding.before,
        after: surrounding.after,
        caretRect,
      },
    };
  }

  function isTargetValid(target: DictationEditorTarget): boolean {
    if (target.editSignal?.aborted || target.editSignal !== options.getEditSignal?.()) return false;
    if (options.isBlocked()) return false;
    if (!hasDocumentFocus()) return false;
    const ports = editorPorts(options.getRendererPorts());
    if (!ports || ports !== target.token) return false;
    const snapshot = options.getSnapshot();
    if (
      snapshot.documentGeneration !== target.documentGeneration ||
      snapshot.contentRevision !== target.contentRevision ||
      snapshot.mode !== target.mode ||
      snapshot.filePath !== target.filePath ||
      snapshot.markdown !== target.markdown
    ) {
      return false;
    }
    if (ports.isComposing()) return false;
    if (selectionRangeCount(ports) !== 1) return false;
    const selection = ports.getSelectionSnapshot();
    return selectionMatches(selection, target);
  }

  function resolveContext(target: DictationEditorTarget): DictationFormatContext {
    return classifyContext(target.markdown, target.from, target.to);
  }

  function commit(target: DictationEditorTarget, formatted: string): DictationCommitResult {
    if (!isTargetValid(target)) return { status: "stale" };
    const ports = target.token as DictationEditorPorts;
    try {
      const result = ports.applySelectionReplacement({
        clientId: target.clientId,
        documentGeneration: target.documentGeneration,
        contentRevision: target.contentRevision,
        from: target.from,
        to: target.to,
        originalText: target.originalText,
        replacement: formatted,
        highlightInserted: true,
        ...(target.editAccessToken !== undefined
          ? { editAccessToken: target.editAccessToken }
          : {}),
      });
      switch (result.status) {
        case "applied":
          ports.focus();
          return { status: "applied" };
        case "stale":
          return { status: "stale" };
        case "noop":
          return { status: "noop" };
        case "rejected":
          return { status: "failed" };
        case "composing":
          return { status: "composing" };
        case "destroyed":
          return { status: "noEditor" };
      }
    } catch {
      return { status: "failed" };
    }
  }

  return { canArm, capture, isTargetValid, resolveContext, commit };
}
