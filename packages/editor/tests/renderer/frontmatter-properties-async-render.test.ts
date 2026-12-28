// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";

const delayedLoad = vi.hoisted(() => {
  let releaseImport!: () => void;
  let markStarted!: () => void;
  const waitForRelease = new Promise<void>((resolve) => {
    releaseImport = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return { waitForRelease, started, releaseImport, markStarted };
});

vi.mock("../../src/wysiwyg/widgets/frontmatter-properties-panel.ts", async (importOriginal) => {
  delayedLoad.markStarted();
  await delayedLoad.waitForRelease;
  return importOriginal();
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  delayedLoad.releaseImport();
  for (const dispose of cleanup.splice(0)) dispose();
});

function toggle(details: HTMLDetailsElement, open: boolean): Promise<void> {
  const toggled = new Promise<void>((resolve) => {
    details.addEventListener("toggle", () => resolve(), { once: true });
  });
  details.open = open;
  return toggled;
}

it("discards a pending render after close and renders the latest open request", async () => {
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
  const body = details.querySelector(".cm-md-frontmatter-properties__body")!;
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });

  await toggle(details, true);
  await delayedLoad.started;
  expect(view.dom.contains(details)).toBe(true);
  expect(body.getAttribute("aria-busy")).toBe("true");
  await toggle(details, false);
  expect(body.hasAttribute("aria-busy")).toBe(false);
  expect(body.childElementCount).toBe(0);
  const replaceChildren = vi.spyOn(body, "replaceChildren");
  await toggle(details, true);
  delayedLoad.releaseImport();

  await vi.dynamicImportSettled();
  expect(details.querySelector("[data-property-key='title']")).toBeTruthy();
  expect(replaceChildren).toHaveBeenCalledTimes(1);
  expect(details.open).toBe(true);
  expect(details.querySelector(".cm-md-frontmatter-properties__source")).toBeTruthy();
});
