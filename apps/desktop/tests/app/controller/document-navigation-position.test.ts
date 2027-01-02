// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  version: "v1" as string | undefined,
  openedAsset: null as unknown,
}));

vi.mock("../../../src/app/controller/document-disk-sync", () => ({
  expectedVersionFor: () => mocks.version,
}));
vi.mock("../../../src/app/stores/document-ui-store", () => ({
  useDocumentUiStore: { getState: () => ({ openedAsset: mocks.openedAsset }) },
}));

import { runtime } from "../../../src/app/runtime/editor-runtime";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";
import {
  positionDocumentNavigation,
  resolveDocumentNavigation,
} from "../../../src/app/controller/document-navigation-position";

function openDocument(markdown: string, filePath = "/notes/a.md") {
  runtime.document.replaceDocument(
    { filePath, markdown, savedMarkdown: markdown, replaceIntent: "different" },
    { kind: "command", commandId: "nav-test.open" },
  );
  return runtime.document.getSnapshot();
}

function ports(options: {
  readonly ready?: boolean;
  readonly composing?: boolean;
  readonly availableAfter?: number;
}) {
  let checks = 0;
  const setSelection = vi.fn();
  const scrollToLine = vi.fn();
  const jumpToMarkdownFragment = vi.fn();
  const access = {
    getRendererPorts: () => {
      checks++;
      if (
        options.ready === false ||
        (options.availableAfter !== undefined && checks <= options.availableAfter)
      ) {
        return { status: "unavailable" as const };
      }
      return {
        status: "available" as const,
        ports: {
          isComposing: () => options.composing === true,
          getSelectionSnapshot: () => {
            const snapshot = runtime.document.getSnapshot();
            return {
              documentGeneration: snapshot.documentGeneration,
              contentRevision: snapshot.contentRevision,
            };
          },
          setSelection,
          scrollToLine,
        },
      };
    },
    jumpToMarkdownFragment,
  };
  return { access, setSelection, scrollToLine, jumpToMarkdownFragment };
}

beforeEach(() => {
  mocks.version = "v1";
  mocks.openedAsset = null;
});

describe("explicit document navigation positioning", () => {
  it("validates and positions search matches against the live document", async () => {
    const target = openDocument("hello search world");
    const renderer = ports({});
    const navigation = {
      kind: "search",
      version: "v1",
      match: {
        line: 1,
        from: 6,
        to: 12,
        context: { text: "hello search world", from: 0 },
      },
    };
    expect(await positionDocumentNavigation(navigation, target, renderer.access)).toBe(true);
    expect(renderer.setSelection).toHaveBeenCalledWith(6, 12);
    expect(renderer.scrollToLine).toHaveBeenCalledWith(1, { select: false, focus: true });
  });

  it("rejects stale versions, changed live content and missing heading anchors", async () => {
    const target = openDocument("# Existing\nbody");
    const renderer = ports({});
    expect(
      await positionDocumentNavigation(
        {
          kind: "search",
          version: "old-version",
          match: { line: 1, from: 0, to: 4, context: { text: "# Existing", from: 0 } },
        },
        target,
        renderer.access,
      ),
    ).toBe(false);
    mocks.version = "v1";
    const staleTarget = { ...target, markdown: "# Changed" };
    expect(
      await positionDocumentNavigation(
        {
          kind: "search",
          version: "v1",
          match: { line: 1, from: 0, to: 4, context: { text: "# Existing", from: 0 } },
        },
        staleTarget,
        renderer.access,
      ),
    ).toBe(false);
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "missing-heading" },
        target,
        renderer.access,
      ),
    ).toBe(false);
    expect(renderer.jumpToMarkdownFragment).not.toHaveBeenCalled();
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "existing" },
        target,
        renderer.access,
      ),
    ).toBe(true);
    expect(renderer.jumpToMarkdownFragment).toHaveBeenCalledWith("# Existing\nbody", "existing");
  });

  it("resolves reference occurrence against live markdown and rejects changed occurrences", async () => {
    const markdown = "[first](./a.md) and [second](./b.md)\n";
    const target = openDocument(markdown);
    const [first] = extractReferenceSource(markdown).occurrences;
    expect(
      await resolveDocumentNavigation(
        {
          kind: "reference",
          line: 1,
          occurrence: first,
        },
        markdown,
        "/notes/a.md",
        "v1",
        new AbortController().signal,
      ),
    ).toMatchObject({ line: 1 });
    expect(
      await resolveDocumentNavigation(
        {
          kind: "reference",
          line: 1,
          occurrence: { ...first!, ordinal: first!.ordinal + 1 },
        },
        target.markdown,
        "/notes/a.md",
        "v1",
        new AbortController().signal,
      ),
    ).toBeNull();
  });

  it("waits cancellably for slow renderer layout and never reports a timed-out position", async () => {
    const target = openDocument("slow body");
    const slow = ports({ availableAfter: 2 });
    expect(
      await positionDocumentNavigation({ kind: "fragment", fragment: "" }, target, slow.access, {
        maxFrames: 6,
        frameDelay: 1,
      }),
    ).toBe(true);
    expect(slow.scrollToLine).toHaveBeenCalledWith(1);

    const never = ports({ ready: false });
    expect(
      await positionDocumentNavigation({ kind: "fragment", fragment: "" }, target, never.access, {
        maxFrames: 3,
        frameDelay: 1,
      }),
    ).toBe(false);
    expect(never.scrollToLine).not.toHaveBeenCalled();

    const aborted = new AbortController();
    aborted.abort();
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "" },
        target,
        ports({}).access,
        { signal: aborted.signal },
      ),
    ).toBe(false);
  });

  it("rechecks native target identity immediately before applying and aborts on failure or swap", async () => {
    const target = openDocument("# Existing\nbody");
    const renderer = ports({});
    const verified = vi.fn(async () => true);
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "existing" },
        target,
        renderer.access,
        { verifyBeforeApply: verified },
      ),
    ).toBe(true);
    expect(verified).toHaveBeenCalledOnce();
    expect(renderer.jumpToMarkdownFragment).toHaveBeenCalledWith("# Existing\nbody", "existing");

    renderer.jumpToMarkdownFragment.mockClear();
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "existing" },
        target,
        renderer.access,
        { verifyBeforeApply: async () => false },
      ),
    ).toBe(false);
    expect(renderer.jumpToMarkdownFragment).not.toHaveBeenCalled();

    // Swapping the live document after verification resolves must not move the cursor.
    expect(
      await positionDocumentNavigation(
        { kind: "fragment", fragment: "existing" },
        target,
        renderer.access,
        {
          verifyBeforeApply: async () => {
            runtime.document.replaceDocument(
              {
                filePath: "/notes/other.md",
                markdown: "# Other\nbody",
                savedMarkdown: "# Other\nbody",
                replaceIntent: "different",
              },
              { kind: "command", commandId: "nav-test.swap" },
            );
            return true;
          },
        },
      ),
    ).toBe(false);
    expect(renderer.jumpToMarkdownFragment).not.toHaveBeenCalled();
  });

  it("cancels the wait when the live document or asset preview changes", async () => {
    const target = openDocument("waiting");
    const pending = ports({ availableAfter: 100 });
    const promise = positionDocumentNavigation(
      { kind: "fragment", fragment: "" },
      target,
      pending.access,
      { maxFrames: 20, frameDelay: 2 },
    );
    await Promise.resolve();
    runtime.document.applyEditorChange("changed", {
      kind: "renderer",
      clientId: "nav-test",
      sequence: 1,
    });
    expect(await promise).toBe(false);
    expect(pending.scrollToLine).not.toHaveBeenCalled();
  });
});
