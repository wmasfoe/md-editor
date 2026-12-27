import type { EditorView } from "@codemirror/view";
import {
  getDesktopImageContext,
  type CodeMirrorEditorExternalEditSettlement,
  type CodeMirrorEditorPorts,
} from "./bridge.ts";
import { inlineImageMarkdown, makeImageOperationId } from "./image-insertion.ts";
import {
  captureTableImageTarget,
  isTableImageTargetCurrent,
  planTableImageInsertion,
} from "./wysiwyg/widgets/table/image-insertion.ts";

interface DesktopImageInput {
  readonly alt: string;
  readonly eventTarget?: EventTarget | null;
}

type DesktopImagePreparation =
  | { readonly status: "unavailable"; readonly reason: "stale" | "busy" | "table-selection" }
  | {
      readonly status: "ready";
      readonly acceptFirstSave: (receipt: { checkpointId: string; sequence: number }) => boolean;
      readonly isCurrent: () => boolean;
      readonly insert: (src: string) => CodeMirrorEditorExternalEditSettlement;
    };

const viewActivity = new WeakMap<EditorView, { composition: number; cell: number }>();

function watchImageTarget(view: EditorView, inCell: boolean) {
  let watch = viewActivity.get(view);
  if (!watch) {
    const owner = { composition: 0, cell: 0 };
    // The listeners follow the editor DOM lifetime. A host dialog outside
    // that DOM does not redirect the captured cell's focus.
    view.dom.addEventListener("compositionstart", () => owner.composition++, true);
    view.dom.addEventListener("focusin", () => owner.cell++);
    view.dom.addEventListener("input", () => owner.cell++);
    viewActivity.set(view, owner);
    watch = owner;
  }
  const { composition, cell } = watch;
  const current = watch;
  return () => current.composition === composition && (!inCell || current.cell === cell);
}

/** @internal Desktop asset storage needs synchronous preparation and a post-first-save check. */
export function prepareDesktopImageInsertion(
  ports: CodeMirrorEditorPorts,
  { alt, eventTarget = null }: DesktopImageInput,
): DesktopImagePreparation {
  const context = getDesktopImageContext(ports);
  if (!context) return { status: "unavailable", reason: "stale" };
  const { document, view, renderer, isDestroyed } = context;
  const original = document.getSnapshot();
  let editSignal = document.getEditSignal?.();
  if (renderer.isComposing || view.state.readOnly || editSignal?.aborted)
    return { status: "unavailable", reason: "busy" };

  // Capture the widget selection before its pending draft becomes a CM transaction.
  const capture = captureTableImageTarget(view, eventTarget);
  if (capture.status === "unavailable") return { status: "unavailable", reason: "table-selection" };
  const activityUnchanged = watchImageTarget(view, capture.status === "captured");
  if (!ports.settlePendingEdits?.()) return { status: "unavailable", reason: "busy" };

  let baseline = document.getSnapshot();
  if (
    baseline.documentGeneration !== original.documentGeneration ||
    baseline.filePath !== original.filePath ||
    baseline.mode !== original.mode ||
    document.getEditSignal?.() !== editSignal ||
    view.state.sliceDoc() !== baseline.markdown
  )
    return { status: "unavailable", reason: "stale" };
  const table = capture.status === "captured" ? capture.target : null;
  const { from, to } = renderer.getSelectionSnapshot();
  const placeholder = { src: "assets/image.png", alt };
  if (table && !planTableImageInsertion(view, table, placeholder))
    return { status: "unavailable", reason: "table-selection" };

  const operationId = makeImageOperationId();
  let consumed = false;
  function isCurrent() {
    const current = document.getSnapshot();
    return (
      !isDestroyed() &&
      !renderer.isComposing &&
      activityUnchanged() &&
      !view.state.readOnly &&
      !editSignal?.aborted &&
      document.getEditSignal?.() === editSignal &&
      current.documentGeneration === baseline.documentGeneration &&
      current.contentRevision === baseline.contentRevision &&
      current.filePath === baseline.filePath &&
      current.mode === baseline.mode &&
      (!table || isTableImageTargetCurrent(view, table))
    );
  }

  return {
    status: "ready",
    acceptFirstSave(receipt) {
      const current = document.getSnapshot();
      const signal = document.getEditSignal?.();
      const persisted = current.persistenceStatus;
      // Use only the actual state of this view and its document. The host passes
      // the checkpoint from its verified first-save receipt, without any position.
      if (
        consumed ||
        baseline.filePath !== null ||
        !current.filePath ||
        !signal ||
        signal.aborted ||
        current.documentGeneration !== baseline.documentGeneration ||
        current.contentRevision !== baseline.contentRevision ||
        current.stateRevision !== baseline.stateRevision + 1 ||
        current.isDirty ||
        persisted.kind !== "verified" ||
        persisted.checkpointId !== receipt.checkpointId ||
        persisted.sequence !== receipt.sequence ||
        isDestroyed()
      )
        return false;
      baseline = current;
      editSignal = signal;
      return true;
    },
    isCurrent,
    insert(src) {
      if (consumed) return { status: "cancelled", reason: "superseded", operationId };
      consumed = true;
      if (!isCurrent()) return { status: "cancelled", reason: "aborted", operationId };

      const image = { src, alt };
      const edit = table ? planTableImageInsertion(view, table, image) : null;
      if (table && !edit) return { status: "cancelled", reason: "aborted", operationId };
      const change = edit?.change ?? { from, to, insert: inlineImageMarkdown(image) };
      const abort = new AbortController();
      const result = ports.applyExternalEdit({
        operationId,
        markdown:
          baseline.markdown.slice(0, change.from) +
          change.insert +
          baseline.markdown.slice(change.to),
        selection: { anchor: edit?.caret ?? from + change.insert.length },
        expectedGeneration: baseline.documentGeneration,
        expectedContentRevision: baseline.contentRevision,
        signal: abort.signal,
      });
      // Desktop already stored the asset. Never leave a late editor write behind.
      if (result.status === "queued-composition" || result.operationId !== operationId) {
        abort.abort();
        return { status: "cancelled", reason: "aborted", operationId };
      }
      if (result.status === "applied") {
        if (edit) edit.restoreFocus();
        else renderer.focus();
      }
      return result;
    },
  };
}
