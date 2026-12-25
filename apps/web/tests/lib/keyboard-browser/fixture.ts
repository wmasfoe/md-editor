import { createDocumentState, createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { bindWebKeyboardShortcuts } from "../../../src/lib/keyboard-shortcuts";

const documentState = createDocumentState({ markdown: "alpha" });
const bridge = createCodeMirrorEditorBridge({
  parent: document.querySelector("#editor")!,
  document: documentState,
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
    get exports() {
      return exports;
    },
    set(overrides: Record<string, string | null>) {
      const map = new Map(resolveKeymaps(createBuiltInKeymaps(), overrides));
      for (const id of ["editor.find", "editor.replace"]) {
        const key = overrides[id];
        if (key) map.set(id, key);
      }
      bridge.ports.setKeymaps(map);
    },
  },
});
