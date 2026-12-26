import { forEachDiagnostic } from "@codemirror/lint";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { createDocumentState } from "@md-editor/core";
import { describe, expect, it, vi } from "vitest";
import { executeDocumentLint } from "../../src/lint/index.ts";
import { createRendererTestHarness } from "../../src/testing.ts";

const markdown = "[link](note.md)";
const issue = { from: 7, to: 14, message: "missing" };
const linksOnly = { enableMarkdownLint: false };
const snapshot = createDocumentState({ markdown, mode: "source" }).getSnapshot();

function createView() {
  return {
    state: EditorState.create({ doc: markdown }),
    dispatch(spec: TransactionSpec) {
      this.state = this.state.update(spec).state;
    },
    messages() {
      const messages: string[] = [];
      forEachDiagnostic(this.state, (diagnostic) => messages.push(diagnostic.message));
      return messages;
    },
  };
}

function createHarness() {
  return createRendererTestHarness({
    initialSnapshot: snapshot,
    onEditorChange() {},
    onQueuedExternalEditReady() {},
    onQueuedExternalEditCancelled() {},
  });
}

describe("document link validation", () => {
  it("clears a previous issue on a successful clean check, even after a selection change", async () => {
    const view = createView();
    const result = await executeDocumentLint(view, { ...linksOnly, validateLinks: () => [issue] });
    expect(result).toMatchObject([{ from: 7, to: 14, severity: "error" }]);
    expect(view.messages()).toEqual([expect.stringContaining("missing")]);
    const pending = executeDocumentLint(view, { ...linksOnly, validateLinks: () => [] });
    view.dispatch({ selection: { anchor: 2 } });
    await expect(pending).resolves.toEqual([]);
    expect(view.messages()).toEqual([]);
  });

  it("keeps markdown-only diagnostics when link checking is disabled", async () => {
    const validateLinks = vi.fn(() => [issue]);
    const result = await executeDocumentLint(createView(), {
      enableLinkCheck: false,
      validateLinks,
      markdownlint: { lint: () => ({ content: [{ lineNumber: 1, ruleNames: ["MD001"] }] }) },
    });
    expect(validateLinks).not.toHaveBeenCalled();
    expect(result).toMatchObject([{ source: "markdownlint" }]);
  });

  it("does not call the validator after destruction", async () => {
    const { renderer } = createHarness();
    renderer.destroy();
    const validateLinks = vi.fn(() => [issue]);
    await expect(renderer.runDocumentLint({ ...linksOnly, validateLinks })).resolves.toEqual([]);
    expect(validateLinks).not.toHaveBeenCalled();
  });
});

describe("in-flight link validation", () => {
  it.each(["throw", "reject", "abort"])(
    "propagates %s without clearing existing diagnostics",
    async (kind) => {
      const view = createView();
      await executeDocumentLint(view, { ...linksOnly, validateLinks: () => [issue] });
      const error =
        kind === "abort" ? new DOMException("cancelled", "AbortError") : new Error("probe failed");
      const result = executeDocumentLint(view, {
        ...linksOnly,
        validateLinks() {
          if (kind === "throw") throw error;
          return Promise.reject(error);
        },
      });
      await expect(result).rejects.toBe(error);
      expect(view.messages()).toEqual([expect.stringContaining("missing")]);
    },
  );

  it("prevents an older clean response from clearing a newer diagnostic", async () => {
    const view = createView();
    let finish!: () => void;
    const pending = executeDocumentLint(view, {
      ...linksOnly,
      validateLinks: () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    });
    await executeDocumentLint(view, { ...linksOnly, validateLinks: () => [issue] });
    finish();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(view.messages()).toEqual([expect.stringContaining("missing")]);
  });

  it("does not cancel a pending newer check when an older failure settles", async () => {
    const view = createView();
    const first = executeDocumentLint(view, {
      ...linksOnly,
      validateLinks: async () => {
        throw new Error("stale");
      },
    });
    let finish!: () => void;
    const next = executeDocumentLint(view, {
      ...linksOnly,
      validateLinks: () =>
        new Promise((resolve) => {
          finish = () => resolve([issue]);
        }),
    });
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    finish();
    await expect(next).resolves.toHaveLength(1);
    expect(view.messages()).toEqual([expect.stringContaining("missing")]);
  });

  it("rejects coordinates computed before an edit even if the replacement is long enough", async () => {
    const view = createView();
    const pending = executeDocumentLint(view, { ...linksOnly, validateLinks: () => [issue] });
    view.dispatch({ changes: { from: 0, insert: "prefix " } });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(view.messages()).toEqual([]);
  });

  it.each(["generation", "revision", "path", "destroy"])(
    "drops pending diagnostics on a change of %s",
    async (reason) => {
      const { renderer } = createHarness();
      try {
        const pending = renderer.runDocumentLint({ ...linksOnly, validateLinks: () => [issue] });
        if (reason === "destroy") renderer.destroy();
        else
          renderer.reconcile({
            ...snapshot,
            filePath: reason === "path" ? "/another/note.md" : snapshot.filePath,
            documentGeneration: snapshot.documentGeneration + Number(reason === "generation"),
            stateRevision: snapshot.stateRevision + 1,
            contentRevision: snapshot.contentRevision + Number(reason === "revision"),
          });
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      } finally {
        renderer.destroy();
      }
    },
  );
});

it.each(["clear", "disable", "toggle"])(
  "respects %s while a combined lint is pending",
  async (action) => {
    const { renderer } = createRendererTestHarness({
      initialSnapshot: snapshot,
      enableMarkdownLint: true,
      markdownlint: { lint: () => ({ content: [{ lineNumber: 1, ruleNames: ["MD001"] }] }) },
      onEditorChange() {},
      onQueuedExternalEditReady() {},
      onQueuedExternalEditCancelled() {},
    });
    try {
      await renderer.runDocumentLint({ enableLinkCheck: false });
      const pending = renderer.runDocumentLint({ validateLinks: () => [] });
      if (action === "clear") renderer.clearMarkdownLint();
      else if (action === "disable") renderer.setMarkdownLint(false);
      else renderer.runMarkdownLintCommand();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      renderer.destroy();
    }
  },
);

it("preserves unrelated diagnostics when running link checks alone", async () => {
  const view = createView();
  await executeDocumentLint(view, {
    enableLinkCheck: false,
    markdownlint: { lint: () => ({ content: [{ lineNumber: 1, ruleNames: ["MD001"] }] }) },
  });
  const before = view.messages();
  const result = await executeDocumentLint(view, { ...linksOnly, validateLinks: () => [issue] });
  expect(result).toHaveLength(1);
  expect(view.messages()).toEqual(
    expect.arrayContaining([...before, expect.stringContaining("missing")]),
  );
});
