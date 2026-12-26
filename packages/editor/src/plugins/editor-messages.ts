import type { EditorState } from "@codemirror/state";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  type EditorMessageTranslator,
} from "@md-editor/plugin-sdk/syntax";

export function readEditorMessageTranslator(
  state: EditorState,
): EditorMessageTranslator | undefined {
  const translate = state.facet(syntaxPluginTranslatorFacet);
  if (translate) return translate;
  // Standalone extensions may supply raw ports without the renderer's translator configuration.
  const hostPorts = state.facet(syntaxPluginHostPortsFacet);
  return hostPorts.translateEditorMessage?.bind(hostPorts);
}
