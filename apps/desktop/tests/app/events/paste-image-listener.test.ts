// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { bindPasteImageListener } from "../../../src/app/events/paste-image-listener";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import { documentEditLock, runtime } from "../../../src/app/runtime/editor-runtime";
import type { PasteImageRuntime } from "../../../src/lib/paste-image";

beforeAll(attachMainWindowWorkspaceSession);

afterEach(() => {
  documentEditLock.setLocked(runtime.document.getSnapshot(), false);
  document.body.replaceChildren();
});

const origin = { kind: "command", commandId: "fixture.paste-listener" } as const;

function clipboardImage({ text = "", image = true } = {}) {
  const file = new File(["fake"], "fixture.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => Uint8Array.of(1, 2, 3).buffer,
  });
  const clipboardData = {
    items: [
      ...(text ? [{ kind: "string", type: "text/plain", getAsFile: () => null }] : []),
      ...(image ? [{ kind: "file", type: file.type, getAsFile: () => file }] : []),
    ],
    getData: (type: string) => (type === "text/plain" ? text : ""),
  };
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  return { event, clipboardData };
}

function fixture(filePath: string | null = null) {
  runtime.document.replaceDocument({ filePath, markdown: "fixture draft" }, origin);
  const search = document.createElement("input");
  search.type = "search";
  const result = document.createElement("button");
  const content = document.createElement("div");
  content.className = "cm-content";
  content.setAttribute("contenteditable", "true");
  content.tabIndex = 0;
  document.body.append(search, result, content);
  const insert = vi.fn(() => {
    const snapshot = runtime.document.getSnapshot();
    return {
      status: "applied",
      operationId: "test:insert",
      receipt: {
        status: "finalized",
        operationId: "test:insert",
        documentGeneration: snapshot.documentGeneration,
        previousContentRevision: snapshot.contentRevision,
        contentRevision: snapshot.contentRevision + 1,
        stateRevision: snapshot.stateRevision + 1,
      },
    } as const;
  });
  const save = vi.fn(async () => ({ src: "assets/fixture.png" }));
  const ensureDocumentSaved = vi.fn(async () => ({ status: "did-not-save" }) as const);
  const checkDirectoryExists = vi.fn(async () => true);
  const prepareImageInsertion = vi.fn<PasteImageRuntime["prepareImageInsertion"]>(() => ({
    status: "ready",
    acceptFirstSave: () => false,
    isCurrent: () => true,
    insert,
  }));
  const completed: Promise<void>[] = [];
  const actions: PasteImageRuntime = {
    ensureDocumentSaved,
    prepareImageInsertion,
    checkDirectoryExists,
    storageProvider: { save },
    runFileAction: async (_label, action) => {
      const pending = Promise.resolve().then(action);
      completed.push(pending);
      await pending.catch(() => {});
    },
  };
  return {
    search,
    result,
    content,
    insert,
    save,
    ensureDocumentSaved,
    checkDirectoryExists,
    prepareImageInsertion,
    actions,
    completed,
  };
}

it.each([
  { control: "search", text: "", composing: false, path: "/fixtures/named.md" },
  { control: "search", text: "find fixture", composing: false, path: null },
  { control: "search", text: "組字", composing: true, path: "/fixtures/named.md" },
  { control: "result", text: "", composing: false, path: "/fixtures/named.md" },
  { control: "result", text: "find fixture", composing: false, path: null },
] as const)(
  "leaves image paste native to $control ($text, $path)",
  async ({ control, text, composing, path }) => {
    const host = fixture(path);
    const target = host[control];
    const stop = bindPasteImageListener(host.actions, () => host.content);
    try {
      const bubbled = vi.fn();
      target.addEventListener("paste", bubbled);
      target.focus();
      if (composing)
        target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const before = runtime.document.getSnapshot();
      const { event, clipboardData } = clipboardImage({ text });
      target.dispatchEvent(event);
      await Promise.allSettled(host.completed);
      expect(event.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledWith(event);
      expect(clipboardData.getData("text/plain")).toBe(text);
      expect(document.activeElement).toBe(target);
      expect(host.ensureDocumentSaved).not.toHaveBeenCalled();
      expect(host.save).not.toHaveBeenCalled();
      expect(host.insert).not.toHaveBeenCalled();
      expect(runtime.document.getSnapshot()).toBe(before);
    } finally {
      stop();
    }
  },
);

it.each(["blurred", "different-editor", "nested-input", "stale-editor", "plain-text"] as const)(
  "does not take a %s paste",
  async (scenario) => {
    const host = fixture();
    const other = document.createElement("div");
    other.className = "cm-content";
    other.setAttribute("contenteditable", "true");
    other.tabIndex = 0;
    const nestedInput = document.createElement("textarea");
    document.body.append(other);
    host.content.append(nestedInput);
    host.content.focus();
    if (scenario === "blurred") host.search.focus();
    if (scenario === "nested-input") nestedInput.focus();
    const target =
      scenario === "different-editor"
        ? other
        : scenario === "nested-input"
          ? nestedInput
          : host.content;
    const stop = bindPasteImageListener(host.actions, () =>
      scenario === "stale-editor" ? null : host.content,
    );
    try {
      const { event } = clipboardImage({ text: "fixture", image: scenario !== "plain-text" });
      target.dispatchEvent(event);
      await Promise.allSettled(host.completed);
      expect(event.defaultPrevented).toBe(false);
      expect(host.prepareImageInsertion).not.toHaveBeenCalled();
      expect(host.ensureDocumentSaved).not.toHaveBeenCalled();
      expect(host.save).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

it.each(["body", "table cell"] as const)("takes a mixed image paste in the %s", async (surface) => {
  const host = fixture("/fixtures/named.md");
  const cell = document.createElement("div");
  cell.className = "cm-md-table-widget__cell-editor";
  cell.setAttribute("contenteditable", "true");
  cell.tabIndex = 0;
  host.content.append(cell);
  const target = surface === "body" ? host.content : cell;
  target.focus();
  const stop = bindPasteImageListener(host.actions, () => host.content);
  try {
    const { event } = clipboardImage({ text: "fixture" });
    target.dispatchEvent(event);
    await Promise.all(host.completed);
    expect(event.defaultPrevented).toBe(true);
    expect(host.prepareImageInsertion).toHaveBeenCalledWith({
      alt: "fixture",
      eventTarget: target,
    });
    expect(host.ensureDocumentSaved).not.toHaveBeenCalled();
    expect(host.save).toHaveBeenCalledOnce();
    expect(host.insert).toHaveBeenCalledWith("assets/fixture.png");
  } finally {
    stop();
  }
});

it("only asks for first save when an unnamed editor body owns the paste", async () => {
  const host = fixture();
  host.content.focus();
  const stop = bindPasteImageListener(host.actions, () => host.content);
  try {
    const { event } = clipboardImage();
    host.content.dispatchEvent(event);
    await Promise.all(host.completed);
    expect(event.defaultPrevented).toBe(true);
    expect(host.ensureDocumentSaved).toHaveBeenCalledOnce();
    expect(host.save).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it.each(["locked", "composing"] as const)(
  "keeps the %s editor from writing an image",
  async (state) => {
    const host = fixture("/fixtures/named.md");
    host.content.focus();
    const locked =
      state === "locked" && documentEditLock.setLocked(runtime.document.getSnapshot(), true);
    expect(locked).toBe(state === "locked");
    if (state === "composing") {
      host.content.addEventListener("compositionstart", () => {
        host.prepareImageInsertion.mockReturnValue({ status: "unavailable", reason: "busy" });
      });
      host.content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    }
    const stop = bindPasteImageListener(host.actions, () => host.content);
    try {
      const { event } = clipboardImage();
      host.content.dispatchEvent(event);
      await Promise.allSettled(host.completed);
      expect(host.ensureDocumentSaved).not.toHaveBeenCalled();
      expect(host.save).not.toHaveBeenCalled();
      expect(host.insert).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

it("does not write after the document switches during paste preparation", async () => {
  const host = fixture("/fixtures/starting.md");
  host.content.focus();
  let finish!: (exists: boolean) => void;
  host.checkDirectoryExists.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const stop = bindPasteImageListener(host.actions, () => host.content);
  try {
    const { event } = clipboardImage();
    host.content.dispatchEvent(event);
    await vi.waitFor(() => expect(host.checkDirectoryExists).toHaveBeenCalledOnce());
    runtime.document.replaceDocument({ filePath: "/fixtures/other.md", markdown: "other" }, origin);
    finish(true);
    await Promise.allSettled(host.completed);
    expect(host.save).not.toHaveBeenCalled();
    expect(host.insert).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/fixtures/other.md",
      markdown: "other",
    });
  } finally {
    stop();
  }
});
