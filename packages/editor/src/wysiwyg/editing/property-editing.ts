import { StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { isolatedViewEditFacet } from "../../renderer/controller/isolated-edit-commit.ts";

interface PropertyEditRevision {
  readonly document: object;
  readonly revision: number;
}

// The renderer installs a new state at each document boundary, even when the text matches.
export const propertyEditRevisionField = StateField.define<PropertyEditRevision>({
  create: () => ({ document: {}, revision: 0 }),
  update(value, transaction) {
    const { startState, state } = transaction;
    if (
      transaction.docChanged ||
      startState.readOnly !== state.readOnly ||
      startState.field(editorModeField, false) !== state.field(editorModeField, false)
    ) {
      return { document: value.document, revision: value.revision + 1 };
    }
    return value;
  },
});

export interface PropertyEditTarget extends SourceRange {
  readonly revision: PropertyEditRevision;
  readonly original: string;
}

export type PropertyEditResult = "committed" | "unchanged" | "invalid" | "stale" | "unavailable";

export function capturePropertyEdit(
  view: EditorView,
  range: SourceRange,
): PropertyEditTarget | null {
  const { state } = view;
  const revision = state.field(propertyEditRevisionField, false);
  if (!revision || state.readOnly || state.field(editorModeField, false) !== "wysiwyg") return null;
  if (range.from < 0 || range.to < range.from || range.to > state.doc.length) return null;
  return { ...range, revision, original: state.sliceDoc(range.from, range.to) };
}

/** Guard a single source replacement, then commit it through the renderer's reserved history path. */
export function commitPropertyEdit(
  view: EditorView,
  target: PropertyEditTarget,
  validate: () => { readonly insert: string } | "invalid" | "stale" | "unchanged",
): PropertyEditResult {
  const { state } = view;
  const commit = state.facet(isolatedViewEditFacet);
  if (!commit || state.readOnly || view.compositionStarted) return "unavailable";
  if (
    state.field(editorModeField, false) !== "wysiwyg" ||
    state.field(propertyEditRevisionField, false) !== target.revision ||
    state.sliceDoc(target.from, target.to) !== target.original
  ) {
    return "stale";
  }
  const result = validate();
  if (typeof result === "string") return result;
  if (view.state !== state) return "stale";
  if (result.insert === target.original) return "unchanged";
  return commit({
    changes: { from: target.from, to: target.to, insert: result.insert },
    userEvent: "edit.property",
  })
    ? "committed"
    : "unavailable";
}
