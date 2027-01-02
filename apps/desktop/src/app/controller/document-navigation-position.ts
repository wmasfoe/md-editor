import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import { resolveHeadingAnchor } from "@md-editor/markdown-fidelity";
import { normalizeLineEndings } from "@md-editor/shared";
import { runtime } from "../runtime/editor-runtime";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { expectedVersionFor } from "./document-disk-sync";
import { resolveReferenceLine } from "./use-document-source-navigation";

type RendererAccess = Pick<EditorUiActionsContextValue, "getRendererPorts"> & {
  readonly jumpToMarkdownFragment?: EditorUiActionsContextValue["jumpToMarkdownFragment"];
};

export interface ResolvedDocumentNavigation {
  readonly line: number | null;
  readonly selection: { readonly from: number; readonly to: number } | null;
  readonly fragment: string | null;
}

export interface NavigationPositionOptions {
  readonly maxFrames?: number;
  readonly frameDelay?: number;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly getSnapshot?: () => DocumentSnapshot;
  readonly focusLine?: boolean;
  readonly verifyBeforeApply?: () => Promise<boolean>;
}

const DEFAULT_MAX_FRAMES = 120;
const DEFAULT_FRAME_DELAY = 16;

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function matchContextIsAt(markdown: string, match: Record<string, unknown>): boolean {
  const from = match.from;
  const to = match.to;
  if (!natural(from) || !natural(to) || to <= from) return false;
  const text = normalizeLineEndings(markdown);
  if (to > text.length) return false;
  const context = object(match.context);
  if (!context) return true;
  if (
    !natural(context.from) ||
    typeof context.text !== "string" ||
    from < context.from ||
    context.from + context.text.length > text.length
  ) {
    return false;
  }
  return text.slice(context.from, context.from + context.text.length) === context.text;
}

/** Validate a navigation payload against the target's live markdown and version. */
export async function resolveDocumentNavigation(
  input: unknown,
  markdown: string,
  filePath: string,
  expectedVersion: string | undefined,
  signal: AbortSignal,
): Promise<ResolvedDocumentNavigation | null> {
  const navigation = object(input);
  if (!navigation) return null;
  if (navigation.kind === "reference") {
    const occurrence = object(navigation.occurrence);
    if ((!natural(navigation.line) || navigation.line === 0) && navigation.line !== null) {
      return null;
    }
    if (
      navigation.occurrence !== undefined &&
      (!occurrence ||
        typeof occurrence.key !== "string" ||
        !natural(occurrence.ordinal) ||
        !natural(occurrence.count))
    ) {
      return null;
    }
    const line = await resolveReferenceLine(
      {
        line: navigation.line as number | null,
        ...(occurrence
          ? {
              occurrence: {
                key: occurrence.key as string,
                ordinal: occurrence.ordinal as number,
                count: occurrence.count as number,
              },
            }
          : {}),
      },
      markdown,
      signal,
    );
    if (signal.aborted || line === null) return null;
    return { line, selection: null, fragment: null };
  }
  if (navigation.kind === "search") {
    const match = object(navigation.match);
    if (
      !match ||
      typeof navigation.version !== "string" ||
      expectedVersion !== navigation.version ||
      !natural(match.line) ||
      match.line === 0 ||
      !matchContextIsAt(markdown, match)
    ) {
      return null;
    }
    return {
      line: match.line,
      selection: { from: match.from as number, to: match.to as number },
      fragment: null,
    };
  }
  if (navigation.kind === "fragment") {
    if (typeof navigation.fragment !== "string") return null;
    if (
      navigation.fragment.length > 0 &&
      resolveHeadingAnchor(normalizeLineEndings(markdown), navigation.fragment) === null
    ) {
      return null;
    }
    return { line: null, selection: null, fragment: navigation.fragment };
  }
  return null;
}

/** Position an explicit navigation request against the target's live document. */
export async function positionDocumentNavigation(
  input: unknown,
  target: DocumentSnapshot,
  ports: RendererAccess,
  options: NavigationPositionOptions = {},
): Promise<boolean> {
  const navigation = object(input);
  if (!navigation || !target.filePath) return false;
  const signal = options.signal ?? new AbortController().signal;
  const readSnapshot = options.getSnapshot ?? runtime.document.getSnapshot;
  const liveMatches = () => {
    const snapshot = readSnapshot();
    return (
      snapshot.documentGeneration === target.documentGeneration &&
      snapshot.contentRevision === target.contentRevision &&
      snapshot.filePath === target.filePath &&
      useDocumentUiStore.getState().openedAsset === null &&
      (options.isCurrent?.() ?? true)
    );
  };
  if (signal.aborted || !liveMatches()) return false;
  const resolved = await resolveDocumentNavigation(
    navigation,
    target.markdown,
    target.filePath,
    expectedVersionFor(target.filePath),
    signal,
  );
  if (!resolved || signal.aborted || !liveMatches()) return false;

  const maxFrames = options.maxFrames ?? DEFAULT_MAX_FRAMES;
  const frameDelay = options.frameDelay ?? DEFAULT_FRAME_DELAY;
  for (let frame = 0; frame < maxFrames; frame++) {
    if (signal.aborted || !liveMatches()) return false;
    if (
      navigation.kind === "search" &&
      expectedVersionFor(target.filePath) !== navigation.version
    ) {
      return false;
    }
    const access = ports.getRendererPorts();
    if (access.status === "available") {
      if (access.ports.isComposing()) return false;
      const selection = access.ports.getSelectionSnapshot();
      if (
        selection.documentGeneration === target.documentGeneration &&
        selection.contentRevision === target.contentRevision
      ) {
        if (!liveMatches()) return false;
        let currentAccess = access;
        if (options.verifyBeforeApply) {
          let verified = false;
          try {
            verified = await options.verifyBeforeApply();
          } catch {
            return false;
          }
          if (!verified || signal.aborted || !liveMatches()) return false;
          const latestAccess = ports.getRendererPorts();
          if (latestAccess.status !== "available") return false;
          if (latestAccess.ports.isComposing()) return false;
          const latestSelection = latestAccess.ports.getSelectionSnapshot();
          if (
            latestSelection.documentGeneration !== target.documentGeneration ||
            latestSelection.contentRevision !== target.contentRevision
          ) {
            return false;
          }
          currentAccess = latestAccess;
        }
        if (resolved.fragment !== null) {
          if (resolved.fragment) {
            const jump = ports.jumpToMarkdownFragment;
            if (!jump) return false;
            jump(target.markdown, resolved.fragment);
          } else {
            currentAccess.ports.scrollToLine(1);
          }
          return true;
        }
        if (resolved.line !== null) {
          if (resolved.selection) {
            currentAccess.ports.setSelection(resolved.selection.from, resolved.selection.to);
          }
          if (options.focusLine === false) currentAccess.ports.scrollToLine(resolved.line);
          else currentAccess.ports.scrollToLine(resolved.line, { select: false, focus: true });
          return true;
        }
        return false;
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, frameDelay));
  }
  return false;
}
