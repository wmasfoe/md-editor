import { EditorView } from "@codemirror/view";
import { EditorState, StateEffect } from "@codemirror/state";
import { createDesktopPluginBindings } from "../../src/app/plugins/shortcut-bindings";
import {
  loadAppSettings,
  listenToAppSettingsChanged,
} from "../../src/app/settings/persistence/storage";
import type { Disposable } from "@md-editor/plugin-sdk";

// No package loader, installation, file system or IPC. The simulated command
// contributes only a counter through the same desktop ports as the plugin host.
const id = "example.draw.open";
let shortcuts = (await loadAppSettings()).shortcuts;
let registration: Disposable | undefined;
let configured = "";
let calls = 0;
const bindings = createDesktopPluginBindings(
  () => ({ [id]: configured }),
  () => bindings.reconcile(shortcuts),
);
listenToAppSettingsChanged((settings) => {
  shortcuts = settings.shortcuts;
  bindings.reconcile(shortcuts);
});

export function register(key: string) {
  registration?.dispose();
  configured = key;
  if (key)
    registration = bindings.commands.register(
      {
        id,
        title: "Draw",
        run: () => {
          calls++;
        },
      },
      "example.draw",
    );
  else registration = undefined;
  return bindings.reconcile(shortcuts).keymaps[0];
}

export function count() {
  return calls;
}

export function makeReadOnly() {
  const view = EditorView.findFromDOM(document.querySelector(".cm-content")!);
  if (!view) throw Error("missing editor");
  view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
  return view.state.readOnly;
}
