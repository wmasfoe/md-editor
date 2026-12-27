import { StateField, type EditorState, type Extension, type Transaction } from "@codemirror/state";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  type EditorMessageTranslator,
} from "@md-editor/plugin-sdk/syntax";
import { lintLanguageField } from "../lint/markdown-lint-i18n.ts";

const readTranslatorInput = Symbol("readTranslatorInput");
type TranslatorInput = () => EditorMessageTranslator | undefined;
type ForwardingTranslator = EditorMessageTranslator & { [readTranslatorInput]?: TranslatorInput };

/** Capture the current host callback without reconfiguring the view on a React render. */
export function forwardEditorMessageTranslator(read: TranslatorInput): EditorMessageTranslator {
  const translate: ForwardingTranslator = (key, fallback) => read()?.(key, fallback) ?? fallback;
  translate[readTranslatorInput] = read;
  return translate;
}

const translatorInputField = StateField.define<
  | { readonly read: TranslatorInput; readonly value: EditorMessageTranslator | undefined }
  | undefined
>({
  create: () => undefined,
  update(input) {
    if (!input) return input;
    const value = input.read();
    return value === input.value ? input : { read: input.read, value };
  },
});

export function trackEditorMessageTranslator(translate?: ForwardingTranslator): Extension {
  const read = translate?.[readTranslatorInput];
  return read ? translatorInputField.init(() => ({ read, value: read() })) : [];
}

export function syntaxPluginProjectionInputsChanged({ startState, state }: Transaction): boolean {
  return (
    startState.readOnly !== state.readOnly ||
    startState.field(lintLanguageField, false) !== state.field(lintLanguageField, false) ||
    startState.facet(syntaxPluginHostPortsFacet) !== state.facet(syntaxPluginHostPortsFacet) ||
    startState.facet(syntaxPluginTranslatorFacet) !== state.facet(syntaxPluginTranslatorFacet) ||
    startState.field(translatorInputField, false) !== state.field(translatorInputField, false)
  );
}

export function readEditorMessageTranslator(
  state: EditorState,
): EditorMessageTranslator | undefined {
  const translate = state.facet(syntaxPluginTranslatorFacet);
  if (translate) return translate;
  // Standalone extensions may supply raw ports without the renderer's translator configuration.
  const hostPorts = state.facet(syntaxPluginHostPortsFacet);
  return hostPorts.translateEditorMessage?.bind(hostPorts);
}
