import { describe, expect, it, vi } from "vitest";
import type { DocumentSnapshot } from "@md-editor/core";
import {
  createDesktopDictationEditor,
  type DictationEditorPorts,
} from "../../src/dictation/editor-adapter";

function snapshot(overrides: Partial<DocumentSnapshot> = {}): DocumentSnapshot {
  return {
    markdown: "Hello world\n",
    savedMarkdown: "Hello world\n",
    filePath: "/fixtures/test.md",
    mode: "wysiwyg",
    isDirty: false,
    documentGeneration: 1,
    replaceIntent: "different",
    stateRevision: 1,
    contentRevision: 1,
    persistenceStatus: { kind: "verified", checkpointId: null, sequence: null },
    ...overrides,
  };
}

function createPorts(overrides: Partial<DictationEditorPorts> = {}) {
  let selection = {
    from: 5,
    to: 5,
    text: "",
    head: 5,
    anchor: 5,
  };
  const ports: DictationEditorPorts = {
    isComposing: () => false,
    getSelectionSnapshot: () => ({ ...selection, clientId: "editor-test" }),
    getSelectionRangeCount: () => 1,
    getSelectionClientRect: () => ({ top: 10, bottom: 30, left: 20, right: 21 }),
    applySelectionReplacement: vi.fn(() => ({ status: "applied" as const })),
    focus: vi.fn(),
    ...overrides,
  };
  return {
    ports,
    setSelection(next: typeof selection) {
      selection = next;
    },
  };
}

function createAdapter(
  ports: DictationEditorPorts | null,
  options: {
    readonly snapshot?: DocumentSnapshot;
    readonly blocked?: boolean;
    readonly focused?: boolean;
    readonly documentFocus?: boolean;
    readonly classifyContext?: (markdown: string, from: number, to: number) => "prose";
  } = {},
) {
  let currentSnapshot = options.snapshot ?? snapshot();
  let blocked = options.blocked ?? false;
  let focused = options.focused ?? true;
  let documentFocus = options.documentFocus ?? true;
  let currentPorts = ports;
  const adapter = createDesktopDictationEditor({
    getRendererPorts: () =>
      currentPorts ? { status: "available", ports: currentPorts } : { status: "unavailable" },
    getSnapshot: () => currentSnapshot,
    isBlocked: () => blocked,
    isBodyFocused: () => focused,
    hasDocumentFocus: () => documentFocus,
    ...(options.classifyContext ? { classifyContext: options.classifyContext } : {}),
  });
  return {
    adapter,
    setSnapshot(next: DocumentSnapshot) {
      currentSnapshot = next;
    },
    setBlocked(next: boolean) {
      blocked = next;
    },
    setFocused(next: boolean) {
      focused = next;
    },
    setDocumentFocus(next: boolean) {
      documentFocus = next;
    },
    setPorts(next: DictationEditorPorts | null) {
      currentPorts = next;
    },
  };
}

describe("dictation editor adapter", () => {
  it("captures same-line slices cheaply and resolves context only when writing", () => {
    const classifyContext = vi.fn(() => "prose" as const);
    const { ports } = createPorts();
    const { adapter } = createAdapter(ports, { classifyContext });
    expect(adapter.canArm("body")).toBe(true);
    const result = adapter.capture("body");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.target).toMatchObject({
      from: 5,
      to: 5,
      originalText: "",
      before: "Hello",
      after: " world",
      documentGeneration: 1,
      contentRevision: 1,
      mode: "wysiwyg",
      caretRect: { top: 10, bottom: 30, left: 20, right: 21 },
    });
    // Capture must not scan/parse the document; the final write resolves once.
    expect(classifyContext).not.toHaveBeenCalled();
    expect(adapter.resolveContext(result.target)).toBe("prose");
    expect(classifyContext).toHaveBeenCalledTimes(1);
    expect(classifyContext).toHaveBeenCalledWith("Hello world\n", 5, 5);
  });

  it("allows an explicit selection only for button holds", () => {
    const { ports, setSelection } = createPorts();
    setSelection({ from: 0, to: 5, text: "Hello", head: 5, anchor: 0 });
    const { adapter } = createAdapter(ports);
    expect(adapter.canArm("body")).toBe(false);
    expect(adapter.capture("body")).toMatchObject({ ok: false, reason: "selection" });
    expect(adapter.canArm("button")).toBe(true);
    const result = adapter.capture("button");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.target).toMatchObject({
      from: 0,
      to: 5,
      originalText: "Hello",
      before: "",
      after: " world",
    });
  });

  it("rejects blocked, unfocused, composing, multi-cursor and mismatched editors", () => {
    const { ports, setSelection } = createPorts();
    const env = createAdapter(ports);
    env.setBlocked(true);
    expect(env.adapter.canArm("body")).toBe(false);
    env.setBlocked(false);
    env.setDocumentFocus(false);
    expect(env.adapter.canArm("button")).toBe(false);
    env.setDocumentFocus(true);
    env.setFocused(false);
    // Arming no longer requires prior editor focus: the normal click may move
    // focus into the body first; capture re-checks it at the threshold.
    expect(env.adapter.canArm("body")).toBe(true);
    expect(env.adapter.capture("body")).toMatchObject({ ok: false, reason: "focus" });
    env.setFocused(true);

    const composing = createAdapter(createPorts({ isComposing: () => true }).ports).adapter;
    expect(composing.capture("body")).toMatchObject({ ok: false, reason: "composing" });

    const multi = createAdapter(createPorts({ getSelectionRangeCount: () => 2 }).ports).adapter;
    expect(multi.capture("button")).toMatchObject({ ok: false, reason: "multi-cursor" });

    setSelection({ from: 0, to: 3, text: "Wrong", head: 3, anchor: 0 });
    expect(env.adapter.capture("button")).toMatchObject({ ok: false, reason: "mismatch" });

    const unavailable = createAdapter(null).adapter;
    expect(unavailable.capture("body")).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("degrades safely when optional selection metadata ports are absent or throw", () => {
    const base = createPorts();
    const withoutMetadata: DictationEditorPorts = {
      isComposing: base.ports.isComposing,
      getSelectionSnapshot: base.ports.getSelectionSnapshot,
      applySelectionReplacement: base.ports.applySelectionReplacement,
      focus: base.ports.focus,
    };
    const adapter = createAdapter(withoutMetadata).adapter;
    expect(adapter.canArm("body")).toBe(true);
    const result = adapter.capture("body");
    expect(result).toMatchObject({ ok: true, target: { caretRect: null } });

    const throwing = createPorts({
      getSelectionRangeCount: () => {
        throw new Error("gone");
      },
      getSelectionClientRect: () => {
        throw new Error("layout");
      },
    }).ports;
    const safe = createAdapter(throwing).adapter;
    const captured = safe.capture("body");
    expect(captured).toMatchObject({ ok: true, target: { caretRect: null } });
  });

  it("does not read caret rectangles during arm/validation checks", () => {
    const rectSpy = vi.fn(() => ({ top: 1, bottom: 2, left: 3, right: 4 }));
    const { ports } = createPorts({ getSelectionClientRect: rectSpy });
    const env = createAdapter(ports);
    expect(env.adapter.canArm("body")).toBe(true);
    expect(env.adapter.canArm("button")).toBe(true);
    const captured = env.adapter.capture("body");
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    rectSpy.mockClear();
    expect(env.adapter.canArm("body")).toBe(true);
    expect(env.adapter.isTargetValid(captured.target)).toBe(true);
    expect(env.adapter.resolveContext(captured.target)).toBe("prose");
    expect(rectSpy).not.toHaveBeenCalled();
    expect(env.adapter.capture("body").ok).toBe(true);
    expect(rectSpy).toHaveBeenCalledTimes(1);
  });

  it("invalidates targets on document, revision, mode, path, selection, focus and editor changes", () => {
    const { ports } = createPorts();
    const env = createAdapter(ports);
    const captured = env.adapter.capture("body");
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    expect(env.adapter.isTargetValid(captured.target)).toBe(true);

    env.setFocused(false);
    expect(env.adapter.isTargetValid(captured.target)).toBe(true); // body focus only gates arming
    env.setFocused(true);
    env.setDocumentFocus(false);
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setDocumentFocus(true);
    env.setBlocked(true);
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setBlocked(false);
    env.setSnapshot(snapshot({ contentRevision: 2 }));
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setSnapshot(snapshot({ mode: "source" }));
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setSnapshot(snapshot({ filePath: "/fixtures/other.md" }));
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setSnapshot(snapshot({ markdown: "Hello world!\n" }));
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    env.setSnapshot(snapshot());
    env.setPorts(createPorts().ports);
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
  });

  it("commits once through selection replacement, focuses on success and maps failures", () => {
    const replace = vi.fn(() => ({ status: "applied" as const }));
    const focus = vi.fn();
    const { ports } = createPorts({ applySelectionReplacement: replace, focus });
    const env = createAdapter(ports);
    const captured = env.adapter.capture("body");
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    expect(env.adapter.commit(captured.target, " written")).toEqual({ status: "applied" });
    expect(replace).toHaveBeenCalledWith({
      clientId: "editor-test",
      documentGeneration: 1,
      contentRevision: 1,
      from: 5,
      to: 5,
      originalText: "",
      replacement: " written",
      highlightInserted: true,
    });
    expect(focus).toHaveBeenCalledTimes(1);

    replace.mockReturnValueOnce({ status: "stale" } as never);
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "stale" });
    replace.mockReturnValueOnce({ status: "composing" } as never);
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "composing" });
    replace.mockReturnValueOnce({ status: "rejected" } as never);
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "failed" });
    replace.mockReturnValueOnce({ status: "noop" } as never);
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "noop" });
    expect(focus).toHaveBeenCalledTimes(1);
    replace.mockReturnValueOnce({ status: "destroyed" } as never);
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "noEditor" });
    replace.mockImplementationOnce(() => {
      throw new Error("dispatch failed");
    });
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "failed" });

    env.setSnapshot(snapshot({ contentRevision: 9 }));
    replace.mockClear();
    expect(env.adapter.commit(captured.target, "x")).toEqual({ status: "stale" });
    expect(replace).not.toHaveBeenCalled();
  });

  it("forwards editAccessToken when present and invalidates targets when the token rotates", () => {
    let token = "edit-access-1";
    const replace = vi.fn(() => ({ status: "applied" as const }));
    const { ports } = createPorts({
      getSelectionSnapshot: () => ({
        clientId: "editor-test",
        from: 5,
        to: 5,
        text: "",
        head: 5,
        anchor: 5,
        editAccessToken: token,
      }),
      applySelectionReplacement: replace,
    });
    const env = createAdapter(ports);
    const captured = env.adapter.capture("body");
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;

    expect(env.adapter.commit(captured.target, " ok")).toEqual({ status: "applied" });
    expect(replace).toHaveBeenCalledWith(
      expect.objectContaining({ editAccessToken: "edit-access-1" }),
    );

    token = "edit-access-2";
    replace.mockClear();
    expect(env.adapter.isTargetValid(captured.target)).toBe(false);
    expect(env.adapter.commit(captured.target, " stale")).toEqual({ status: "stale" });
    expect(replace).not.toHaveBeenCalled();
  });
});
