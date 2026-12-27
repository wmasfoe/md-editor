import { EditorView } from "@codemirror/view";
import type { CodeMirrorEditorPorts, EditorSelectionSnapshot } from "@md-editor/editor";
import type { i18n } from "@md-editor/i18n";

const key = "desktopBlockInsertion.readOnly";
const messages = {
  zh: "文档处于只读状态，无法插入内容。",
  "zh-Hant": "文件處於唯讀狀態，無法插入內容。",
  en: "This document is read-only. Insertion is unavailable.",
  ja: "ドキュメントは読み取り専用のため、挿入できません。",
} as const;

export function getBlockInsertionReadOnlyNotice(
  instance: typeof i18n,
  ports: CodeMirrorEditorPorts,
  target?: EditorSelectionSnapshot,
): string | null {
  // Read the live facet of the desktop editor even when the dialog or menu has focus.
  const editor = document.querySelector<HTMLElement>("[data-desktop-editor-root] .cm-editor");
  if (!editor || !EditorView.findFromDOM(editor)?.state.readOnly) return null;
  if (target) {
    const current = ports.getSelectionSnapshot();
    // Let the renderer report stale targets or active composition as usual.
    if (
      current.clientId !== target.clientId ||
      current.documentGeneration !== target.documentGeneration ||
      current.contentRevision !== target.contentRevision ||
      ports.isComposing()
    )
      return null;
  }

  if (!instance.getResource("en", "translation", key)) {
    for (const [locale, message] of Object.entries(messages)) {
      instance.addResource(locale, "translation", key, message);
    }
  }
  return (instance.t as (key: string) => string)(key);
}
