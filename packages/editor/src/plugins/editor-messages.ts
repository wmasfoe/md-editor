import { Facet, type EditorState } from "@codemirror/state";
import {
  syntaxPluginHostPortsFacet,
  type EditorMessageTranslator,
  type SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";

// The React adapter supplies an instance-local translator without decorating the host ports.
export const dynamicEditorMessageTranslator = Symbol("dynamicEditorMessageTranslator");

export interface EditorMessageTranslationOptions {
  readonly [dynamicEditorMessageTranslator]?: EditorMessageTranslator | undefined;
}

export function resolveEditorMessageTranslator(
  options: EditorMessageTranslationOptions & {
    readonly syntaxPluginHostPorts?: SyntaxPluginHostPorts;
    readonly translateEditorMessage?: EditorMessageTranslator | undefined;
  },
): EditorMessageTranslator | undefined {
  const hostPorts = options.syntaxPluginHostPorts;
  return (
    options[dynamicEditorMessageTranslator] ??
    hostPorts?.translateEditorMessage?.bind(hostPorts) ??
    options.translateEditorMessage
  );
}

export const editorMessageTranslatorFacet = Facet.define<
  EditorMessageTranslator | undefined,
  EditorMessageTranslator | undefined
>({
  combine: (translators) => translators[0],
});

export function readEditorMessageTranslator(
  state: EditorState,
): EditorMessageTranslator | undefined {
  const translate = state.facet(editorMessageTranslatorFacet);
  if (translate) return translate;
  const hostPorts = state.facet(syntaxPluginHostPortsFacet);
  return hostPorts.translateEditorMessage?.bind(hostPorts);
}
