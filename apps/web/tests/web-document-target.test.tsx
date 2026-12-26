// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentState } from "@md-editor/core";
import type { WebSidebarProps } from "../src/components/WebSidebar";
import type { WebEditorProps } from "../src/components/WebEditor";
import type { WebSettingsDialogProps } from "../src/components/WebSettingsDialog";

const picker = vi.hoisted(() => {
  const folder = vi.fn();
  const single = vi.fn();
  Object.assign(window, { showDirectoryPicker: folder, showOpenFilePicker: single });
  return { folder, single };
});

let state: DocumentState;
let sidebar: WebSidebarProps;
let settings: WebSettingsDialogProps;
let root: Root;

// Keep App, keyboard dispatch, core and the actual Web adapter together. Only
// intercept the component ports and the browser's file picker boundary.
vi.mock("../src/components/WebEditor", () => ({
  WebEditor: (props: WebEditorProps) => {
    state = props.document;
    return null;
  },
}));
vi.mock("../src/components/WebSidebar", () => ({
  WebSidebar: (props: WebSidebarProps) => {
    sidebar = props;
    return null;
  },
}));
vi.mock("../src/components/WebSettingsDialog", () => ({
  WebSettingsDialog: (props: WebSettingsDialogProps) => {
    settings = props;
    return null;
  },
}));
import { App } from "../src/App";
import { webFileSystem } from "../src/lib/web-file-system";
import { loadSavedDraft, saveDraft } from "../src/lib/web-settings";

function file(id: string, name = "note.md") {
  const commits: string[] = [];
  return {
    id,
    name,
    kind: "file",
    commits,
    isSameEntry: vi.fn(async (other: { id: string }) => id === other.id),
    getFile: vi.fn(async () => ({ name, text: async () => id })),
    createWritable: vi.fn(async () => {
      let staged = "";
      return {
        write: async (text: string) => {
          staged = text;
        },
        close: async () => {
          commits.push(staged);
        },
      };
    }),
  };
}

function directory(entry: ReturnType<typeof file>, id = entry.id) {
  return {
    kind: "directory",
    name: "Notes",
    id,
    isSameEntry: async (other: { id: string }) => id === other.id,
    async *entries() {
      yield [entry.name, entry];
    },
  };
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  saveDraft("browser draft");
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<App />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  webFileSystem.closeDirectory();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFolder(entry: ReturnType<typeof file>, id?: string) {
  picker.folder.mockResolvedValueOnce(directory(entry, id));
  await act(async () => sidebar.onOpenFolder());
}

async function openFile(entry: ReturnType<typeof file>) {
  picker.single.mockResolvedValueOnce([entry]);
  await act(async () => sidebar.onOpenSingleFile());
}

async function edit(text: string) {
  await act(async () => {
    state.applyEditorChange(text, { kind: "renderer", clientId: "test", sequence: 1 });
  });
}

async function save() {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true }));
  });
}

it.each(["busy", "rejected"])(
  "retains the workspace, target and draft when replacement is %s",
  async (status) => {
    const a = file("A");
    const b = file("B");
    await openFolder(a);
    await edit("edited A");
    const before = state.getSnapshot();
    const folder = sidebar.folder;
    const replace = vi
      .spyOn(state, "replaceDocument")
      .mockReturnValue(
        status === "busy"
          ? { status, activeOperationId: "test" }
          : { status: "rejected", reason: "listener-reentrancy" },
      );
    await openFolder(b);
    expect.soft(sidebar.folder).toBe(folder);
    await openFile(file("other", "other.md"));
    expect.soft(sidebar.activeFilePath).toBe(before.filePath);
    await act(async () => sidebar.onNewDraft());
    await act(async () => settings.onReset!());
    expect.soft(loadSavedDraft()).toBe("browser draft");
    expect.soft(sidebar.activeFilePath).toBe(before.filePath);
    expect(state.getSnapshot()).toBe(before);
    replace.mockRestore();
    await save();
    expect(a.commits).toEqual(["edited A"]);
    expect(b.commits).toEqual([]);
  },
);

it.each(["file.newDraft", "web.reset"])(
  "%s starts a different document and saves edits only to the browser draft",
  async (commandId) => {
    const original = file("original");
    await openFile(original);
    const replace = vi.spyOn(state, "replaceDocument");
    await act(async () => {
      if (commandId === "file.newDraft") sidebar.onNewDraft();
      else settings.onReset!();
    });
    // Check the host declaration before core applies its default selection policy.
    expect(replace).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: null, replaceIntent: "different" }),
      { kind: "command", commandId },
    );
    expect(sidebar.activeFilePath).toBeNull();
    await edit("draft only");
    await save();
    expect(loadSavedDraft()).toBe("draft only");
    expect(original.createWritable).not.toHaveBeenCalled();
  },
);

it("requires both root and file identity across scans, even for identical display paths", async () => {
  await openFolder(file("one"), "A");
  await openFolder(file("one"), "B");
  expect.soft(state.getSnapshot().replaceIntent).toBe("different");
  await openFolder(file("two"), "B");
  expect.soft(state.getSnapshot().replaceIntent).toBe("different");
  await openFolder(file("two"), "B");
  expect(state.getSnapshot().replaceIntent).toBe("same");
});

it.each(["same", "different", "missing", "throws"])(
  "checks standalone identity when comparison is %s",
  async (mode) => {
    const a = file("a");
    const b = file(mode === "different" ? "b" : "a");
    for (const entry of [a, b]) {
      if (mode === "missing") Reflect.deleteProperty(entry, "isSameEntry");
      if (mode === "throws") entry.isSameEntry.mockRejectedValue(new Error("identity unavailable"));
    }
    await openFile(a);
    await openFile(b);
    expect(state.getSnapshot().replaceIntent).toBe(mode === "same" ? "same" : "different");
  },
);

it("does not publish a new tree or redirect writes when its first read fails", async () => {
  const a = file("A");
  await openFolder(a);
  await edit("keep A");
  const before = sidebar.folder;
  const b = file("B");
  b.getFile.mockRejectedValueOnce(new Error("read denied"));
  await openFolder(b);
  await save();
  expect.soft(sidebar.folder).toBe(before);
  expect.soft(a.commits).toEqual(["keep A"]);
  expect(b.commits).toEqual([]);
});

it("serializes saves while capturing each shortcut's bytes before the first close", async () => {
  const a = file("A");
  await openFolder(a);
  const gate = Promise.withResolvers<void>();
  const create = a.createWritable.getMockImplementation()!;
  a.createWritable.mockImplementationOnce(async () => {
    const stream = await create();
    return {
      ...stream,
      close: async () => {
        await gate.promise;
        await stream.close();
      },
    };
  });
  await edit("first");
  await save();
  await edit("second");
  await save();
  await edit("third");
  expect.soft(a.commits).toEqual([]);
  await act(async () => gate.resolve());
  expect(a.commits).toEqual(["first", "second"]);
  expect(state.getSnapshot()).toMatchObject({
    markdown: "third",
    savedMarkdown: "second",
    isDirty: true,
  });
});

it("does not bind a same-path replacement discovered by rescan to the old editor on rename", async () => {
  const original = file("A");
  const replacement = file("B");
  const folder = directory(original);
  picker.folder.mockResolvedValueOnce(folder);
  await act(async () => sidebar.onOpenFolder());
  await edit("belongs to A");
  const move = vi.fn(async (name: string) => {
    replacement.name = name;
  });
  Object.assign(replacement, { move });
  folder.entries = directory(replacement).entries;
  await act(async () => sidebar.onRefreshFolder());
  const node = sidebar.folder!.tree.children![0];
  await act(async () => sidebar.onRenameItem(node, "changed.md"));
  await save();
  expect(replacement.commits).toEqual([]);
  expect(original.commits).toEqual(["belongs to A"]);
});

it("synchronizes the core path before saving a renamed entry and never writes through a rejected path update", async () => {
  const a = file("A");
  Object.assign(a, {
    move: async (name: string) => {
      a.name = name;
    },
  });
  await openFolder(a);
  await edit("keep this");
  const pathUpdate = vi
    .spyOn(state, "setDocumentPath")
    .mockReturnValueOnce({ status: "busy", activeOperationId: "rename" });
  const node = sidebar.folder!.tree.children![0];
  await act(async () => sidebar.onRenameItem(node, "changed.md"));
  expect(sidebar.activeFilePath).toBe("/Notes/note.md");
  expect(state.getSnapshot().isDirty).toBe(true);
  pathUpdate.mockReturnValueOnce({ status: "rejected", reason: "listener-reentrancy" });
  await save();
  expect(a.commits).toEqual([]);
  expect(state.getSnapshot().isDirty).toBe(true);
  await save();
  expect(state.getSnapshot()).toMatchObject({ filePath: "/Notes/changed.md", isDirty: false });
  expect(a.commits).toEqual(["keep this"]);
});

it("allows an independent file to finish saving before the first file closes", async () => {
  const a = file("A");
  const b = file("B");
  await openFile(a);
  const gate = Promise.withResolvers<void>();
  const create = a.createWritable.getMockImplementation()!;
  a.createWritable.mockImplementationOnce(async () => {
    await gate.promise;
    return create();
  });
  await edit("first");
  await save();
  await openFile(b);
  await edit("second");
  await save();
  expect(b.commits).toEqual(["second"]);
  await edit("later");
  await act(async () => gate.resolve());
  expect(a.commits).toEqual(["first"]);
  expect(state.getSnapshot()).toMatchObject({
    markdown: "later",
    savedMarkdown: "second",
    isDirty: true,
  });
});

it("ignores a pending rescan after a newer standalone choice", async () => {
  const a = file("A");
  const b = file("B");
  const folder = directory(a);
  picker.folder.mockResolvedValueOnce(folder);
  await act(async () => sidebar.onOpenFolder());
  const original = sidebar.folder;
  const gate = Promise.withResolvers<void>();
  folder.entries = async function* () {
    await gate.promise;
    yield [b.name, b];
  };
  await act(async () => sidebar.onRefreshFolder());
  await openFile(b);
  await act(async () => gate.resolve());
  expect(sidebar.folder).toBe(original);
  await edit("B editor");
  await save();
  expect(b.commits).toEqual(["B editor"]);
  expect(a.commits).toEqual([]);
});

it("keeps the newest draft and discards pending identity checks and their handles", async () => {
  const a = file("a");
  await openFile(a);
  const gate = Promise.withResolvers<boolean>();
  a.isSameEntry.mockReturnValueOnce(gate.promise);
  const b = file("b");
  await openFile(b);
  await act(async () => sidebar.onNewDraft());
  await edit("new draft");
  await act(async () => gate.resolve(false));
  await save();
  expect(sidebar.activeFilePath).toBeNull();
  expect(loadSavedDraft()).toBe("new draft");
  expect(a.commits).toEqual([]);
  expect(b.commits).toEqual([]);
});
