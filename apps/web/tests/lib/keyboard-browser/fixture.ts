import { createDocumentState, createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { bindWebKeyboardShortcuts } from "../../../src/lib/keyboard-shortcuts";

const documentState = createDocumentState({ markdown: "alpha" });
const bridge = createCodeMirrorEditorBridge({
  parent: document.querySelector("#editor")!,
  document: documentState,
  onSyncError(error) {
    reportError(error);
  },
  onQueuedExternalEditResult() {},
  plugins: ["alpha", "beta"].map<MarkdownSyntaxPlugin>((language) => ({
    id: language,
    name: language,
    graphicalEditorShortcut: { language },
    graphicalEditor: {
      id: language,
      diagramTypes: [],
      async inspect() {
        return { supported: true };
      },
      async mount({ container, source }) {
        container.textContent = language + " " + source.trim();
        return {
          destroy() {
            container.replaceChildren();
          },
        };
      },
    },
  })),
});
let exports = 0;
bindWebKeyboardShortcuts({
  onExport: () => exports++,
  onSave: () => {},
  onToggleSidebar: () => {},
  onOpenSettings: () => {},
  onTriggerAi: () => {},
  onCloseOverlay: () => {},
});
Object.assign(window, {
  probe: {
    documentState,
    select(word: string) {
      const offset = documentState.getSnapshot().markdown.indexOf(word);
      bridge.ports.setSelection(offset, offset);
    },
    setTable(entries: [string, string][]) {
      bridge.ports.setKeymaps(new Map(entries));
    },
    get exports() {
      return exports;
    },
    set(overrides: Record<string, string | null>) {
      bridge.ports.setKeymaps(resolveKeymaps(createBuiltInKeymaps(), overrides));
    },
  },
});
