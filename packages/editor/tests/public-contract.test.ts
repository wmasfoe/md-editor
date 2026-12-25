import { describe, expect, it } from "vitest";
import type * as Editor from "../src/index.ts";
// @ts-expect-error The internal renderer protocol is not a stable root export.
type CodeMirrorRenderer = Editor.CodeMirrorRenderer;
void (null as unknown as CodeMirrorRenderer);
import type { RendererTestHarness } from "../src/testing.ts";
type TestRenderer = RendererTestHarness["renderer"];

describe("stable public type boundary", () => {
  it("keeps insertion and dynamic configuration contracts nameable", () => {
    const input: Editor.ImageInsertionInput = { src: "image.png", alt: "image" };
    const accept: Parameters<Editor.PreparedImageInsertion>[0] = input;
    expect(accept).toEqual(input);
  });
});

// These checks compile without executing an editor, including negative declaration tests.
function checkTypes(ports: Editor.CodeMirrorEditorPorts, renderer: TestRenderer): void {
  ports.configureMarkdownLint({ enabled: false, engine: undefined });
  ports.setHostVisibility(false);
  // @ts-expect-error React MDX coordination must not leak through the test surface.
  renderer.setMdxMode(true);
  // @ts-expect-error Plugin replacement must not return the full renderer.
  const leaked: TestRenderer = renderer.setSyntaxPlugins([]);
  void leaked;
}
void checkTypes;
