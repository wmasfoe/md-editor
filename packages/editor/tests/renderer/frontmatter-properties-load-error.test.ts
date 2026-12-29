// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";

vi.mock("../../src/wysiwyg/widgets/frontmatter-properties-panel.ts", () => {
  throw new Error("simulated lazy panel load failure");
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

it("shows the fallback status when the lazy properties panel fails to load", async () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    document: createDocumentState({
      mode: "wysiwyg",
      markdown: "---\ntitle: draft\n---\n\nBody\n",
    }),
    parent,
    onSyncError: vi.fn(),
    onQueuedExternalEditResult: vi.fn(),
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const details = parent.querySelector<HTMLDetailsElement>(".cm-md-frontmatter-properties")!;
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });

  details.open = true;
  await vi.waitFor(() => {
    expect(details.querySelector("[role='status']")?.textContent).toBe(
      "Properties could not be opened. See the YAML source below.",
    );
  });
  expect(
    details.querySelector(".cm-md-frontmatter-properties__body")?.getAttribute("aria-busy"),
  ).toBeNull();
  expect(view.state.doc.toString()).toContain("title: draft");
});
