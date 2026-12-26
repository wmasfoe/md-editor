import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const readOnly = new Compartment();

export function setReadOnly(value: boolean): boolean {
  const root = document.querySelector<HTMLElement>("[data-desktop-editor-root] .cm-editor");
  const view = root && EditorView.findFromDOM(root);
  if (!view) throw new Error("The desktop editor is not mounted");
  const extension = EditorState.readOnly.of(value);
  view.dispatch({
    effects: readOnly.get(view.state)
      ? readOnly.reconfigure(extension)
      : StateEffect.appendConfig.of(readOnly.of(extension)),
  });
  return view.state.readOnly;
}
