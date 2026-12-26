import { afterEach, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { WebDocumentSession } from "../../src/lib/web-document-session";
import { WebFileSystem } from "../../src/lib/web-file-system";
import { scanDirectory, type FileSystemDirectoryHandleLike } from "../../src/lib/web-directory";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

// Each picker and rescan returns fresh wrappers over the same in-memory entries.
function diskFile(text: string) {
  return {
    text,
    reads: 0,
    writes: [] as string[],
    read: null as Promise<void> | null,
    close: null as Promise<void> | null,
    entered: latch(),
    failure: "" as "" | "denied" | "close" | "unknown",
    comparison: "normal" as "normal" | "missing" | "throws",
  };
}
type Entry = ReturnType<typeof diskFile>;
function wrapper(entry: Entry, name: string) {
  return {
    entry,
    name,
    kind: "file" as const,
    isSameEntry:
      entry.comparison === "missing"
        ? undefined
        : async (other: { entry: Entry }) => {
            if (entry.comparison === "throws") throw new Error("comparison unavailable");
            return other.entry === entry;
          },
    async getFile() {
      const file = new File([entry.text], name);
      entry.reads++;
      const read = entry.read;
      entry.read = null;
      const readText = file.text.bind(file);
      file.text = async () => {
        await read;
        return readText();
      };
      return file;
    },
    async createWritable() {
      const close = entry.close;
      const failure = entry.failure;
      entry.close = null;
      entry.failure = "";
      if (failure === "denied") throw new Error("denied");
      let value = "";
      return {
        async write(data: string | ArrayBuffer) {
          value = typeof data === "string" ? data : new TextDecoder().decode(data);
        },
        async close() {
          entry.entered.resolve();
          await close;
          if (failure === "close") throw new Error("rejected");
          entry.text = value;
          entry.writes.push(value);
          if (failure === "unknown") throw new Error("lost acknowledgement");
        },
      };
    },
  };
}

async function setup() {
  const a = diskFile("A");
  const b = diskFile("B");
  const files = new Map([
    ["a.md", a],
    ["b.md", b],
  ]);
  const created = diskFile("");
  const root = {
    name: "Root",
    kind: "directory",
    async *entries() {
      for (const [name, entry] of files) yield [name, wrapper(entry, name)];
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && options?.create) files.set(name, created);
      const entry = files.get(name);
      if (!entry) throw new DOMException(name, "NotFoundError");
      return wrapper(entry, name);
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
  };
  const fs = new WebFileSystem();
  fs.commitDirectory(await scanDirectory(root as unknown as FileSystemDirectoryHandleLike));
  const state = createDocumentState({ markdown: "draft" });
  const session = new WebDocumentSession(state, fs);
  const tree = (name = "a.md") => session.open({ kind: "tree", path: "/Root/" + name });
  const picker = vi.fn();
  vi.stubGlobal("window", { showOpenFilePicker: picker });
  const single = (entry = a, name = "a.md") => {
    picker.mockResolvedValueOnce([wrapper(entry, name)]);
    return session.open({ kind: "single" });
  };
  let sequence = 0;
  const edit = (value: string) =>
    state.applyEditorChange(value, { kind: "renderer", clientId: "test", sequence: ++sequence });
  return { a, b, files, created, state, session, tree, single, edit, root, fs };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["normal", "throws", "missing"] as const)(
  "waits for earlier closes across wrappers (%s)",
  async (comparison) => {
    const { a, single, session, edit, state } = await setup();
    a.comparison = comparison;
    await single();
    edit("one");
    const gate = latch();
    a.close = gate.promise;
    const first = session.save();
    await a.entered.promise;
    const reopen = single();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect.soft(a.reads).toBe(1);
    edit("two");
    const second = session.save();
    await new Promise((resolve) => setTimeout(resolve, 0));
    gate.resolve();
    await Promise.all([first, second, reopen]);
    expect(a.writes).toEqual(["one", "two"]);
    expect(state.getSnapshot()).toMatchObject({ markdown: "two", isDirty: false });
  },
);

it("rejects an old snapshot even when the later write has left the queue", async () => {
  const { a, tree, single, session, edit, state } = await setup();
  await tree();
  edit("new");
  const gate = latch();
  a.read = gate.promise;
  const open = single();
  await vi.waitFor(() => expect(a.reads).toBe(2));
  await session.save();
  gate.resolve();
  await open;
  expect(state.getSnapshot()).toMatchObject({ markdown: "new", savedMarkdown: "new" });
});

it("retains verification after a lost acknowledgement overlaps a reopen", async () => {
  const { a, tree, single, session, edit, state } = await setup();
  await tree();
  edit("new");
  const gate = latch();
  a.close = gate.promise;
  a.failure = "unknown";
  const save = session.save().catch((error) => error);
  await a.entered.promise;
  const open = single();
  await new Promise((resolve) => setTimeout(resolve, 0));
  gate.resolve();
  await Promise.all([save, open]);
  expect(state.getSnapshot()).toMatchObject({
    markdown: "new",
    persistenceStatus: { kind: "verification-required" },
  });
});

it.each(["denied", "close", "unknown"] as const)(
  "recovers a late %s checkpoint only on explicit reopen of the right entry",
  async (failure) => {
    const { a, b, tree, single, session, edit, state } = await setup();
    await tree();
    edit("keep A");
    const gate = latch();
    a.close = gate.promise;
    a.failure = failure;
    const save = session.save().catch((error) => error);
    await tree("b.md");
    gate.resolve();
    expect((await save).message).toContain("a.md");
    expect(state.getSnapshot()).toMatchObject({ markdown: "B", isDirty: false });
    await single(b);
    expect(state.getSnapshot().markdown).toBe("B");
    await single(a);
    expect(state.getSnapshot()).toMatchObject({
      markdown: "keep A",
      savedMarkdown: a.text,
      isDirty: failure !== "unknown",
    });
    expect(b.writes).toEqual([]);
    expect(a.writes).toEqual(failure === "unknown" ? ["keep A"] : []);
  },
);

it("serializes tree migration with a standalone write and binds future saves to the surviving copy", async () => {
  const { a, files, created, single, session, edit, state } = await setup();
  await single();
  edit("one");
  const gate = latch();
  a.close = gate.promise;
  const save = session.save();
  await a.entered.promise;
  const move = session.rename("/Root/a.md", "c.md");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect.soft(files.has("c.md")).toBe(false);
  gate.resolve();
  await Promise.all([save, move]);
  expect(created.text).toBe("one");
  expect(files.has("a.md")).toBe(false);
  expect(state.getSnapshot().filePath).toBe("c.md");
  edit("two");
  await session.save();
  expect(created.writes).toEqual(["one", "two"]);
});

it.each(["a.md", "b.md"])("never overwrites or removes a rename collision: %s", async (name) => {
  const { a, b, files, session, tree } = await setup();
  await tree();
  await session.rename("/Root/a.md", name).catch(() => {});
  expect(files.get("a.md")).toBe(a);
  expect(files.get("b.md")).toBe(b);
  expect([...a.writes, ...b.writes]).toEqual([]);
});

it.each(["a.md", "c.md"])("preserves source if %s changes during copy", async (name) => {
  const { files, created, session, tree } = await setup();
  await tree();
  const gate = latch();
  created.close = gate.promise;
  const move = session.rename("/Root/a.md", "c.md").catch(() => {});
  await created.entered.promise;
  files.set(name, diskFile("replaced"));
  gate.resolve();
  await move;
  expect(files.has("a.md")).toBe(true);
  expect(files.get(name)?.text).toBe("replaced");
});

it("blocks opening source and destination during a copy of an inactive file", async () => {
  const { b, created, session, tree, single, state } = await setup();
  await tree();
  const gate = latch();
  created.close = gate.promise;
  const move = session.rename("/Root/b.md", "c.md");
  await created.entered.promise;
  await expect(tree("b.md")).rejects.toThrow("b.md");
  await expect(single(created, "c.md")).rejects.toThrow("c.md");
  expect.soft(state.getSnapshot().markdown).toBe("A");
  gate.resolve();
  await move;
  expect(created.text).toBe(b.text);
});

it("refuses to truncate a populated destination that appeared during creation", async () => {
  const { created, files, session, tree } = await setup();
  await tree();
  created.text = "not empty";
  await session.rename("/Root/a.md", "c.md").catch(() => {});
  expect(created.text).toBe("not empty");
  expect(files.has("a.md")).toBe(true);
});

it("preserves a source modified in place while the copy closes", async () => {
  const { a, created, files, session, tree } = await setup();
  await tree();
  const gate = latch();
  created.close = gate.promise;
  const move = session.rename("/Root/a.md", "c.md").catch(() => {});
  await created.entered.promise;
  a.text = "external change";
  gate.resolve();
  await move;
  expect(files.get("a.md")?.text).toBe("external change");
});

async function nested() {
  const { a, b, session, state, tree, edit, fs, single } = await setup();
  let child = a;
  let removed = false;
  const folder = {
    name: "sub",
    kind: "directory",
    async *entries() {
      yield ["a.md", wrapper(child, "a.md")];
    },
    async move(name: string) {
      this.name = name;
    },
  };
  const root = {
    kind: "directory",
    name: "Root",
    async *entries() {
      if (!removed) yield [folder.name, folder];
    },
    async removeEntry() {
      removed = true;
    },
  };
  fs.commitDirectory(await scanDirectory(root as unknown as FileSystemDirectoryHandleLike));
  await tree("sub/a.md");
  edit("in editor");
  return {
    a,
    b,
    session,
    state,
    tree,
    fs,
    single,
    folder,
    replace: () => {
      child = b;
    },
    edit,
    removed: () => removed,
  };
}

it("keeps a dirty editor when an unrefreshed child was replaced before deletion", async () => {
  const { replace, state, session } = await nested();
  replace();
  await session.delete("/Root/sub").catch(() => {});
  expect(state.getSnapshot()).toMatchObject({ markdown: "in editor", isDirty: true });
});

it("deletes a refreshed replacement without clearing the unrelated editor", async () => {
  const { replace, state, fs, session, removed } = await nested();
  replace();
  await fs.refreshDirectory();
  await session.delete("/Root/sub");
  expect(removed()).toBe(true);
  expect(state.getSnapshot()).toMatchObject({ markdown: "in editor", isDirty: true });
});

it.each([false, true])(
  "resolves the moved child and blocks an unverified replacement (%s)",
  async (replaced) => {
    const { a, b, session, state, folder, replace } = await nested();
    if (replaced)
      folder.move = async (name: string) => {
        folder.name = name;
        replace();
      };
    await session.rename("/Root/sub", "new").catch(() => {});
    await session.save().catch(() => {});
    expect(state.getSnapshot()).toMatchObject({ filePath: "/Root/new/a.md", isDirty: replaced });
    expect(a.writes).toEqual(replaced ? [] : ["in editor"]);
    expect(b.writes).toEqual([]);
  },
);

it("blocks a standalone child save and reopen during a recursive delete", async () => {
  const { a, session, single, fs, state } = await nested();
  await single(a);
  const gate = latch(),
    started = latch();
  fs.getDirectory()!.root.removeEntry = async () => {
    started.resolve();
    await gate.promise;
  };
  const remove = session.delete("/Root/sub");
  await started.promise;
  await session.save().catch(() => {});
  await expect(single(a)).rejects.toThrow("a.md");
  gate.resolve();
  await remove;
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot().filePath).toBeNull();
});

it("protects standalone children that are absent from the rendered Markdown tree", async () => {
  const { a, session, single, fs, state, folder, edit } = await nested();
  folder.entries = async function* () {
    yield ["note.txt", wrapper(a, "note.txt")];
  };
  Object.assign(folder, {
    resolve: async (handle: { entry: Entry }) => (handle.entry === a ? ["note.txt"] : null),
  });
  await fs.refreshDirectory();
  await single(a, "note.txt");
  edit("unsaved");
  const gate = latch(),
    started = latch();
  fs.getDirectory()!.root.removeEntry = async () => {
    started.resolve();
    await gate.promise;
  };
  const remove = session.delete("/Root/sub");
  await started.promise;
  await session.save().catch(() => {});
  gate.resolve();
  await remove;
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot().filePath).toBeNull();
});

it("does not finish a pending copy by deleting the source after a document switch", async () => {
  const { files, created, session, tree, state } = await setup();
  await tree();
  const gate = latch();
  created.close = gate.promise;
  const move = session.rename("/Root/a.md", "c.md").catch(() => {});
  await created.entered.promise;
  await tree("b.md");
  gate.resolve();
  await move;
  expect(files.has("a.md")).toBe(true);
  expect(state.getSnapshot()).toMatchObject({ markdown: "B", filePath: "/Root/b.md" });
});

it("keeps an established standalone alias locked when moving the parent makes comparisons stale", async () => {
  const { a, session, state, folder, edit } = await nested();
  const alias = wrapper(a, "a.md");
  vi.stubGlobal("window", { showOpenFilePicker: async () => [alias] });
  await session.open({ kind: "single" });
  edit("dirty");
  const gate = latch(),
    started = latch();
  folder.move = async (name) => {
    folder.name = name;
    alias.isSameEntry = async () => false;
    started.resolve();
    await gate.promise;
  };
  const move = session.rename("/Root/sub", "new");
  await started.promise;
  await session.save().catch(() => {});
  gate.resolve();
  await move;
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot().isDirty).toBe(true);
});

it("keeps external bytes and makes the failed checkpoint separately retrievable", async () => {
  const { a, session, single, edit, state } = await setup();
  await single();
  edit("failed");
  a.failure = "close";
  await expect(session.save()).rejects.toThrow("a.md");
  a.text = "external";
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "external", isDirty: false });
  expect(session.recovery.copies()).toMatchObject([{ name: "a.md", markdown: "failed" }]);
  await session.save();
  expect(a.writes).toEqual(["external"]);
  expect(session.recovery.copies()).toHaveLength(1);
});

it("never resurrects a verified checkpoint after the disk changes", async () => {
  const { a, session, single, edit, state } = await setup();
  await single();
  edit("confirmed");
  a.failure = "unknown";
  await expect(session.save()).rejects.toThrow("a.md");
  await single();
  a.text = "external";
  await single();
  expect(state.getSnapshot().markdown).toBe("external");
  expect(session.recovery.copies()).toEqual([]);
});

it("preserves later input on reopen and follows a failed file across a copy rename", async () => {
  const { a, session, single, edit, tree, state } = await setup();
  await single();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  edit("later");
  await single();
  expect(state.getSnapshot().markdown).toBe("later");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  await session.rename("/Root/a.md", "c.md");
  await tree("c.md");
  expect(state.getSnapshot()).toMatchObject({
    markdown: "later",
    savedMarkdown: "A",
    isDirty: true,
  });
});

it("retires every earlier wrapper on a confirmed save during a comparison outage", async () => {
  const { a, session, single, edit, state } = await setup();
  await single();
  edit("failed");
  a.failure = "close";
  await expect(session.save()).rejects.toThrow("a.md");
  await single();
  edit("new");
  a.comparison = "throws";
  await session.save();
  a.comparison = "normal";
  a.text = "A";
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "A", isDirty: false });
  expect(session.recovery.copies()).toEqual([]);
});

it("keeps a deleted recovery copy isolated even if a path handle comes back", async () => {
  const { a, session, single, edit, tree, state } = await setup();
  await single();
  edit("old failure");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  await session.delete("/Root/a.md");
  await single();
  expect(state.getSnapshot().markdown).toBe("A");
  expect(session.recovery.copies()).toMatchObject([{ markdown: "old failure" }]);
});

it("distinguishes failed copies with the same name and clears only the confirmed entry", async () => {
  const { a, b, session, single, edit } = await setup();
  for (const file of [a, b]) {
    await single(file);
    edit("failed " + file.text);
    file.failure = "denied";
    await expect(session.save()).rejects.toThrow("a.md");
  }
  expect(session.recovery.copies()).toMatchObject([
    { name: "a.md", sequence: 2, markdown: "failed B" },
    { name: "a.md", sequence: 1, markdown: "failed A" },
  ]);
  await session.save();
  expect(session.recovery.copies()).toMatchObject([{ name: "a.md", markdown: "failed A" }]);
  expect(a.writes).toEqual([]);
  expect(b.writes).toEqual(["failed B"]);
});

it("checks for denied permission before creating a copy destination", async () => {
  const { root, session, tree, files } = await setup();
  Object.assign(root, { queryPermission: async () => "denied" });
  await tree();
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("c.md");
  expect([...files.keys()]).toEqual(["a.md", "b.md"]);
});

it.each(["empty", "changed"])(
  "preserves a competing %s destination when the stream is denied",
  async (kind) => {
    const { root, session, tree, files, a } = await setup();
    await tree();
    const original = root.getFileHandle.bind(root);
    const other = diskFile("");
    root.getFileHandle = async (name, options) => {
      if (!options?.create) return original(name);
      // The non-exclusive create can return someone else's newly created empty file.
      files.set(name, other);
      const handle = await original(name);
      handle.createWritable = async () => {
        if (kind === "changed") other.text = "external";
        throw new DOMException("no permission", "NotAllowedError");
      };
      return handle;
    };
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(
      /c\.md.*(remain|残留|残って)/,
    );
    expect(files.get("c.md")).toBe(other);
    expect(other.text).toBe(kind === "empty" ? "" : "external");
    expect(files.get("a.md")).toBe(a);
    expect(other.writes).toEqual([]);
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(/.+/);
  },
);

it("refuses an existing create target and never writes empty bytes, even on fresh creation", async () => {
  const { fs, tree, edit, state, a, created } = await setup();
  await tree();
  edit("keep edit");
  await expect(fs.createItem("/Root", "a.md", "markdown")).rejects.toThrow(/.+/);
  expect(a.text).toBe("A");
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot()).toMatchObject({ markdown: "keep edit", isDirty: true });
  await fs.createItem("/Root", "fresh.md", "markdown");
  expect(created.writes).toEqual([]);
});

it("does not rebind a deleted editor when the same name is created again", async () => {
  const { session, root, tree, edit, state, created } = await setup();
  await tree();
  const entered = latch();
  const gate = latch();
  const remove = root.removeEntry.bind(root);
  root.removeEntry = async (name) => {
    entered.resolve();
    await gate.promise;
    await remove(name);
  };
  const deletion = session.delete("/Root/a.md");
  await entered.promise;
  edit("typed during deletion");
  gate.resolve();
  await deletion;
  expect(await session.createItem("/Root", "a.md", "markdown")).toBe(false);
  await expect(session.save()).rejects.toThrow(/.+/);
  expect(created.writes).toEqual([]);
  expect(state.getSnapshot()).toMatchObject({ markdown: "typed during deletion", isDirty: true });
});

it("preserves changes to a destination made while acquiring the copy stream", async () => {
  const { root, session, tree, files, a, created } = await setup();
  await tree();
  const original = root.getFileHandle.bind(root);
  root.getFileHandle = async (name, options) => {
    const handle = await original(name, options);
    if (options?.create) {
      const create = handle.createWritable;
      handle.createWritable = async () => {
        created.text = "external";
        return create();
      };
    }
    return handle;
  };
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("c.md");
  expect(files.get("a.md")).toBe(a);
  expect(created.text).toBe("external");
  expect(created.writes).toEqual([]);
});

it("reconciles an unverified wrapper with a newer confirmed alias once comparison recovers", async () => {
  const { a, session, single, edit, state } = await setup();
  await single();
  edit("obsolete");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  a.comparison = "throws";
  await single();
  expect(state.getSnapshot().markdown).toBe("A");
  edit("confirmed");
  await session.save();
  expect(session.recovery.copies()).toHaveLength(1);
  a.comparison = "normal";
  a.text = "A";
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "A", isDirty: false });
  expect(session.recovery.copies()).toMatchObject([{ markdown: "obsolete", conflict: true }]);
});

it("keeps the old copy if the later confirmation proves to be for a different namesake", async () => {
  const { a, b, session, single, edit, state } = await setup();
  await single();
  edit("still needed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  a.comparison = "throws";
  await single(b);
  edit("confirmed B");
  await session.save();
  a.comparison = "normal";
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "A", isDirty: false });
  expect(session.recovery.copies()).toMatchObject([{ markdown: "still needed", conflict: true }]);
  expect(a.writes).toEqual([]);
});

it("keeps the original directory label on detached and renamed recovery copies", async () => {
  const { a, session, tree, edit, created } = await setup();
  await tree();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  await session.rename("/Root/a.md", "c.md");
  created.text = "external";
  await tree("c.md");
  expect(session.recovery.copies()).toMatchObject([
    {
      origin: "/Root/a.md",
      destination: "/Root/c.md",
      name: "a.md",
      markdown: "failed",
      conflict: true,
    },
  ]);
});

it.each(["denied", "cancel", "unchanged", "edited"] as const)(
  "does not settle an independent failed copy by a later %s save",
  async (retry) => {
    const { a, session, single, edit, state } = await setup();
    await single();
    edit("keep me");
    a.failure = "denied";
    await expect(session.save()).rejects.toThrow("a.md");
    a.comparison = "throws";
    const next = wrapper(a, "a.md");
    if (retry === "cancel")
      next.createWritable = async () => {
        throw new DOMException("cancel", "AbortError");
      };
    vi.stubGlobal("window", { showOpenFilePicker: async () => [next] });
    await session.open({ kind: "single" });
    expect(state.getSnapshot().markdown).toBe("A");
    a.comparison = "normal";
    if (retry === "edited") edit("separate");
    if (retry === "denied") a.failure = "denied";
    await session.save().catch(() => {});
    await session.open({ kind: "single" });
    expect(session.recovery.copies()).toContainEqual(
      expect.objectContaining({ markdown: "keep me", conflict: true }),
    );
    expect(state.getSnapshot()).toMatchObject({
      markdown: retry === "edited" ? "separate" : "A",
      isDirty: false,
    });
    a.text = "keep me";
    await session.open({ kind: "single" });
    expect(session.recovery.copies()).toEqual([]);
  },
);

it.each(["missing", "throws", "normal"] as const)(
  "retains input after a pending save on switch (%s)",
  async (mode) => {
    const { a, session, single, edit, state, tree } = await setup();
    if (mode === "missing") a.comparison = mode;
    await single();
    edit("older");
    a.failure = "close";
    const close = latch();
    a.close = close.promise;
    const pending = session.save().catch(() => {});
    await a.entered.promise;
    edit("latest");
    if (mode === "normal") await tree("b.md");
    close.resolve();
    await pending;
    a.comparison = mode;
    await single();
    expect(
      state.getSnapshot().markdown === "latest" ||
        session.recovery.copies().some((c) => c.markdown === "latest"),
    ).toBe(true);
    expect(a.writes).toEqual([]);
  },
);

it("does not use a deleted B confirmation after A is moved into the old path", async () => {
  const { a, b, session, tree, edit, state, root, files } = await setup();
  await tree();
  edit("recover A");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  a.comparison = "throws";
  await tree("b.md");
  edit("confirmed B");
  await session.save();
  a.comparison = "normal";
  await session.delete("/Root/b.md");
  const lookup = root.getFileHandle.bind(root);
  root.getFileHandle = async (name, options) => {
    if (options?.create) {
      b.text = "";
      files.set(name, b);
    }
    return lookup(name, options);
  };
  await session.rename("/Root/a.md", "b.md");
  await tree("b.md");
  expect(
    state.getSnapshot().markdown === "recover A" ||
      session.recovery.copies().some((c) => c.markdown === "recover A"),
  ).toBe(true);
});

it("opens and saves only the verified new entry", async () => {
  const { session, tree, edit, created, state, a } = await setup();
  await tree();
  edit("dirty A");
  expect(await session.createItem("/Root", "c.md", "markdown")).toBe(true);
  expect(state.getSnapshot().filePath).toBe("/Root/c.md");
  edit("new file");
  await session.save();
  expect(created.writes).toEqual(["new file"]);
  expect(a.writes).toEqual([]);
});

it.each(["rescan", "unverified", "after-read"] as const)(
  "checks the actual created file after scan and read (%s)",
  async (stage) => {
    const { session, tree, edit, files, created, root, state, a } = await setup();
    await tree();
    edit("dirty A");
    const other = diskFile("unrelated");
    if (stage === "unverified") created.comparison = "missing";
    const scan = root.entries.bind(root);
    root.entries = async function* () {
      if (stage === "rescan" && files.has("c.md")) files.set("c.md", other);
      for await (const pair of scan()) {
        if (stage === "after-read" && pair[0] === "c.md") {
          const handle = pair[1] as ReturnType<typeof wrapper>;
          const read = handle.getFile;
          handle.getFile = async () => {
            const file = await read();
            files.set("c.md", other);
            return file;
          };
        }
        yield pair;
      }
    };
    const create = session.createItem("/Root", "c.md", "markdown");
    await expect(create).rejects.toThrow(/.+/);
    expect(state.getSnapshot()).toMatchObject({
      filePath: "/Root/a.md",
      markdown: "dirty A",
      isDirty: true,
    });
    await session.save();
    expect(a.writes).toEqual(["dirty A"]);
    expect(other.writes).toEqual([]);
  },
);

it("checks the recovered baseline again before retrying, without discarding either text", async () => {
  const { session, single, edit, state, a, tree } = await setup();
  await single();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "failed", isDirty: true });
  a.text = "external";
  await expect(session.save()).rejects.toThrow("a.md");
  await expect(session.save()).rejects.toThrow("a.md");
  expect(state.getSnapshot()).toMatchObject({ markdown: "failed", isDirty: true });
  expect(a.writes).toEqual([]);
  expect(a.text).toBe("external");
  await single();
  expect(state.getSnapshot()).toMatchObject({ markdown: "external", isDirty: false });
  expect(session.recovery.copies()).toMatchObject([{ markdown: "failed", conflict: true }]);
});

it.each(["destination", "source", "swapped"] as const)(
  "aborts before copy close when %s changes during write",
  async (stage) => {
    const { session, tree, root, files, created, a } = await setup();
    await tree();
    const abort = vi.fn(async () => {});
    const lookup = root.getFileHandle.bind(root);
    root.getFileHandle = async (name, options) => {
      const handle = await lookup(name, options);
      if (options?.create) {
        const create = handle.createWritable;
        handle.createWritable = async () => {
          const stream = await create();
          return {
            ...stream,
            abort,
            async write(data) {
              await stream.write(data);
              if (stage === "destination") created.text = "external";
              if (stage === "source") a.text = "source changed";
              if (stage === "swapped") files.set(name, diskFile(""));
            },
          };
        };
      }
      return handle;
    };
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("c.md");
    expect(abort).toHaveBeenCalledOnce();
    expect(created.writes).toEqual([]);
    expect(files.get("a.md")).toBe(a);
    expect(files.get("c.md")?.text).toBe(stage === "destination" ? "external" : "");
  },
);

it("requires matching destination bytes after close before removing the source", async () => {
  const { session, tree, root, files, created, a } = await setup();
  await tree();
  const lookup = root.getFileHandle.bind(root);
  root.getFileHandle = async (name, options) => {
    const handle = await lookup(name, options);
    if (options?.create) {
      const create = handle.createWritable;
      handle.createWritable = async () => {
        const stream = await create();
        return {
          ...stream,
          async close() {
            await stream.close();
            created.text = "changed after close";
          },
        };
      };
    }
    return handle;
  };
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("c.md");
  expect(files.get("a.md")).toBe(a);
  expect(files.get("c.md")?.text).toBe("changed after close");
});

it("aborts a retry if its recovered baseline changes while writing", async () => {
  const { session, tree, single, edit, state, a } = await setup();
  await single();
  edit("my draft");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  const reopened = wrapper(a, "a.md");
  const create = reopened.createWritable;
  const abort = vi.fn(async () => {});
  reopened.createWritable = async () => {
    const stream = await create();
    return {
      ...stream,
      abort,
      async write(data) {
        await stream.write(data);
        a.text = "external change";
      },
    };
  };
  vi.stubGlobal("window", { showOpenFilePicker: async () => [reopened] });
  await session.open({ kind: "single" });
  await expect(session.save()).rejects.toThrow("a.md");
  expect(abort).toHaveBeenCalledOnce();
  expect(state.getSnapshot()).toMatchObject({ markdown: "my draft", isDirty: true });
  expect(a.text).toBe("external change");
  expect(a.writes).toEqual([]);
});

it.each(["confirmed", "independent"] as const)(
  "uses the last confirmed revision when leaving during a delayed read (%s)",
  async (mode) => {
    const { a, b, session, tree, single, edit, state } = await setup();
    await tree();
    edit("v1");
    a.failure = "denied";
    await expect(session.save()).rejects.toThrow("a.md");
    if (mode === "independent") {
      a.comparison = "throws";
      await single();
      a.comparison = "normal";
    }
    edit("v2");
    const gate = latch();
    b.read = gate.promise;
    const open = tree("b.md");
    await vi.waitFor(() => expect(b.reads).toBe(1));
    await session.save();
    expect(state.getSnapshot()).toMatchObject({ markdown: "v2", isDirty: false });
    gate.resolve();
    await open;
    expect(state.getSnapshot().markdown).toBe("B");
    expect(session.recovery.copies().map((copy) => copy.markdown)).toEqual(
      mode === "independent" ? ["v1"] : [],
    );
  },
);

it("keeps newer input and a late failure after a confirmed version", async () => {
  const { a, session, tree, edit } = await setup();
  await tree();
  edit("v2");
  await session.save();
  edit("pending");
  const close = latch();
  a.close = close.promise;
  a.failure = "close";
  const save = session.save().catch((error) => error);
  edit("v3");
  await tree("b.md");
  close.resolve();
  await save;
  expect(session.recovery.copies().map((copy) => copy.markdown)).toEqual(["v3", "pending"]);
  expect(a.text).toBe("v2");
});

it.each(["before", "write", "close", "close-error", "close-both"] as const)(
  "guards an active source conflict at %s until explicit reopen",
  async (stage) => {
    const { session, a, tree, single, edit, state, root, files, created } = await setup();
    await single();
    edit("unsaved");
    const entered = latch();
    const gate = latch();
    const lookup = root.getFileHandle.bind(root);
    root.getFileHandle = async (name, options) => {
      const handle = await lookup(name, options);
      if (options?.create) {
        const create = handle.createWritable;
        handle.createWritable = async () => {
          const stream = await create();
          const pause = async () => {
            entered.resolve();
            await gate.promise;
          };
          return {
            async write(data) {
              await stream.write(data);
              if (stage === "write") await pause();
            },
            async close() {
              if (stage.startsWith("close")) await pause();
              if (stage === "close-error") throw new Error("close failed");
              await stream.close();
              if (stage === "close-both") created.text = "external-destination";
            },
          };
        };
      }
      return handle;
    };
    if (stage === "before") a.text = "external-source";
    const move = session.rename("/Root/a.md", "c.md").catch((e: Error) => e);
    if (stage !== "before") {
      await entered.promise;
      a.text = "external-source";
      edit("during copy");
      const queued = session.save().catch((e: Error) => e);
      gate.resolve();
      await queued;
    }
    expect(await move).toBeInstanceOf(Error);
    expect(state.getSnapshot()).toMatchObject({
      filePath: "a.md",
      isDirty: true,
      markdown: stage === "before" ? "unsaved" : "during copy",
    });
    await expect(session.save()).rejects.toThrow("a.md");
    edit("latest");
    await expect(session.save()).rejects.toThrow("a.md");
    expect(a.writes).toEqual([]);
    expect(a.text).toBe("external-source");
    expect(files.get("c.md")?.text).toBe(
      stage === "before"
        ? undefined
        : stage === "close"
          ? "A"
          : stage === "close-both"
            ? "external-destination"
            : "",
    );
    expect(created.writes).toEqual(stage === "close" || stage === "close-both" ? ["A"] : []);
    expect(await tree()).toBe(true);
    expect(state.getSnapshot()).toMatchObject({ markdown: "external-source", isDirty: false });
    expect(session.recovery.copies()).toContainEqual(
      expect.objectContaining({ markdown: "latest", conflict: true }),
    );
    edit("reviewed");
    await session.save();
    expect(a.writes).toEqual(["reviewed"]);
  },
);

it("leaves a namesake writable after a source conflict and retains the latest unsaved copy", async () => {
  const { session, a, b, tree, single, edit } = await setup();
  await tree();
  a.text = "external";
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("a.md");
  edit("later");
  await single(b, "a.md");
  edit("other");
  await session.save();
  expect(a.text).toBe("external");
  expect(b.writes).toEqual(["other"]);
  expect(session.recovery.copies()).toMatchObject([{ markdown: "later", conflict: true }]);
});

it("copies the original UTF-8 bytes including BOM and CRLF without writing editor edits", async () => {
  const { session, a, tree, edit, root, state } = await setup();
  a.text = "\ufeff原稿\r\n";
  await tree();
  edit("draft");
  const lookup = root.getFileHandle.bind(root);
  let payload: Uint8Array | undefined;
  root.getFileHandle = async (name, options) => {
    const h = await lookup(name, options);
    if (options?.create) {
      const create = h.createWritable;
      h.createWritable = async () => {
        const stream = await create();
        return {
          ...stream,
          async write(data) {
            if (typeof data === "string") throw new Error("expected raw bytes");
            payload = new Uint8Array(data);
            await stream.write(new TextDecoder("utf-8", { ignoreBOM: true }).decode(data));
          },
        };
      };
    }
    return h;
  };
  await session.rename("/Root/a.md", "c.md");
  expect(payload).toEqual(new TextEncoder().encode(a.text));
  expect(state.getSnapshot()).toMatchObject({
    filePath: "/Root/c.md",
    markdown: "draft",
    isDirty: true,
  });
});

it("detects a byte-only change to the active source before creating a copy", async () => {
  const { session, a, tree, files } = await setup();
  await tree();
  a.text = "\ufeffA";
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow("a.md");
  expect(files.has("c.md")).toBe(false);
  await expect(session.save()).rejects.toThrow("a.md");
  expect(a.writes).toEqual([]);
});

it.each([
  ["staged", "a.md", "a.md"],
  ["staged", "a.md", "c.md"],
  ["staged", "c.md", "a.md"],
  ["staged", "c.md", "c.md"],
  ["committed", "a.md", "a.md"],
  ["committed", "a.md", "c.md"],
  ["committed", "c.md", "a.md"],
  ["committed", "c.md", "c.md"],
] as const)(
  "rechecks %s bindings after reading %s when %s is replaced",
  async (phase, read, replaced) => {
    const { session, tree, single, edit, state, fs, root, files, created, a } = await setup();
    await tree();
    edit("draft");
    const captured = latch();
    const resume = latch();
    const abort = vi.fn(async () => {});
    const remove = vi.spyOn(root, "removeEntry");
    const source = fs.getDirectory()!.files.get("/Root/a.md")!;
    const lookup = root.getFileHandle.bind(root);
    root.getFileHandle = async (name, options) => {
      const handle = await lookup(name, options);
      if (!options?.create) return handle;
      const entry = read === "a.md" ? source : handle;
      // Pause an acquired snapshot once, leaving the original handle valid under its new name.
      const holdSnapshot = () => {
        const get = entry.getFile.bind(entry);
        entry.getFile = async () => {
          entry.getFile = get;
          const file = await get();
          const bytes = file.arrayBuffer.bind(file);
          file.arrayBuffer = async () => {
            captured.resolve();
            await resume.promise;
            return bytes();
          };
          return file;
        };
      };
      const open = handle.createWritable;
      handle.createWritable = async () => {
        const stream = await open();
        return {
          abort,
          async write(data) {
            await stream.write(data);
            if (phase === "staged") holdSnapshot();
          },
          async close() {
            await stream.close();
            if (phase === "committed") holdSnapshot();
          },
        };
      };
      return handle;
    };

    const move = session.rename("/Root/a.md", "c.md");
    await captured.promise;
    const replacement = diskFile("unrelated");
    files.set("archive.md", files.get(replaced)!);
    files.set(replaced, replacement);
    edit("latest");
    resume.resolve();
    await expect(move).rejects.toThrow("c.md");
    expect(remove).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(phase === "staged" ? 1 : 0);
    expect(created.writes).toEqual(phase === "staged" ? [] : ["A"]);
    expect(files.get("a.md")).toBe(replaced === "a.md" ? replacement : a);
    expect(files.get("c.md")).toBe(replaced === "c.md" ? replacement : created);
    expect(replacement.text).toBe("unrelated");
    expect(state.getSnapshot()).toMatchObject({
      filePath: "/Root/a.md",
      markdown: "latest",
      isDirty: true,
    });
    if (replaced !== "a.md") return;
    await expect(session.save()).rejects.toThrow("a.md");
    expect(a.writes).toEqual([]);
    expect(replacement.writes).toEqual([]);
    await single(replacement);
    expect(state.getSnapshot()).toMatchObject({ markdown: "unrelated", isDirty: false });
    expect(session.recovery.copies()).toMatchObject([{ markdown: "latest", conflict: true }]);
  },
);
