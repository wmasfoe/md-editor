import { historyKeymap, redo, undo } from "@codemirror/commands";
import { StateField } from "@codemirror/state";
import { keymap, runScopeHandlers, type EditorView } from "@codemirror/view";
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

const PROPERTY_HISTORY_SCOPE = "property-panel-history";

export function createPropertyHistoryKeymap(runHistory: (direction: "undo" | "redo") => boolean) {
  const undoProperty = () => runHistory("undo");
  const redoProperty = () => runHistory("redo");
  return keymap.of(
    historyKeymap.flatMap((binding) => {
      if (binding.run !== undo && binding.run !== redo) return [];
      return [
        {
          ...binding,
          scope: PROPERTY_HISTORY_SCOPE,
          run: binding.run === undo ? undoProperty : redoProperty,
        },
      ];
    }),
  );
}

/** Bind document history to a panel for its lifetime, leaving native input history in the field. */
export function createPropertyHistoryHandler(view: EditorView, panel: HTMLElement) {
  const identity = view.state.field(propertyEditRevisionField, false)?.document;
  return (event: KeyboardEvent): boolean => {
    const focused = view.root.activeElement;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      view.compositionStarted ||
      event.target !== focused ||
      !focused?.matches("button, summary") ||
      !panel.contains(focused) ||
      !view.contentDOM.contains(panel) ||
      view.state.field(editorModeField, false) !== "wysiwyg" ||
      !identity ||
      view.state.field(propertyEditRevisionField, false)?.document !== identity ||
      !runScopeHandlers(view, event, PROPERTY_HISTORY_SCOPE)
    ) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
}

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
