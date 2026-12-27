import { afterEach, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { WebDocumentSession } from "../../src/lib/web-document-session";
import { WebFileSystem } from "../../src/lib/web-file-system";
import { WebEntryMutation } from "../../src/lib/web-entry-mutation";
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
    raw: null as Uint8Array | null,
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
      const file = new File([entry.raw?.slice().buffer ?? entry.text], name);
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
          entry.raw = null;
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
  return { a, b, files, created, state, session, tree, single, edit, root, fs, picker };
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

const guidance = /file manager|文件管理器|檔案管理員|ファイルマネージャー/i;

it("keeps a closing standalone write and subsequent saves on the original entry", async () => {
  const { a, files, created, single, session, edit, state } = await setup();
  await single();
  edit("one");
  const gate = latch();
  a.close = gate.promise;
  const save = session.save();
  await a.entered.promise;
  const move = session.rename("/Root/a.md", "c.md");
  edit("two");
  gate.resolve();
  await expect(move).rejects.toThrow(guidance);
  await save;
  expect(files.has("c.md")).toBe(false);
  expect(files.get("a.md")).toBe(a);
  expect(state.getSnapshot()).toMatchObject({ filePath: "a.md", markdown: "two", isDirty: true });
  await session.save();
  expect(a.writes).toEqual(["one", "two"]);
  expect(created.writes).toEqual([]);
});

it.each(["a.md", "b.md"])("never overwrites or removes a rename collision: %s", async (name) => {
  const { a, b, files, session, tree } = await setup();
  await tree();
  const result = await session.rename("/Root/a.md", name).catch((error: Error) => error.message);
  const refusal = expect.stringMatching(guidance);
  expect(result).toEqual(name === "a.md" ? undefined : refusal);
  expect(files.get("a.md")).toBe(a);
  expect(files.get("b.md")).toBe(b);
  expect([...a.writes, ...b.writes]).toEqual([]);
});

// A name-only move can overwrite another entry even after a successful absence check.
// Check the session and the lower file-operation boundary independently.
it.each(["absent", "move", "reject"] as const)(
  "rejects %s capability without touching the disk",
  async (mode) => {
    const { fs, root, a, session, tree, files, state, edit } = await setup();
    await tree();
    edit("draft");
    const snapshot = state.getSnapshot();
    const source = fs.getDirectory()!.files.get("/Root/a.md")!;
    const move = vi.fn(async () => {
      if (mode === "reject") throw new Error("denied");
      files.delete("a.md");
    });
    if (mode !== "absent") Object.assign(source, { move });
    const read = vi.spyOn(source, "getFile");
    const write = vi.spyOn(source, "createWritable");
    const lookup = vi.spyOn(root, "getFileHandle");
    const remove = vi.spyOn(root, "removeEntry");
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    const mutation = new WebEntryMutation(fs.getDirectory()!, "/Root/a.md", "c.md");
    await expect(mutation.apply(() => true, "/Root/a.md")).rejects.toThrow(guidance);
    for (const method of [read, write, lookup, remove, move]) expect(method).not.toHaveBeenCalled();
    expect(files.get("a.md")).toBe(a);
    expect(files.has("c.md")).toBe(false);
    expect(state.getSnapshot()).toBe(snapshot);
  },
);

it("leaves independent opens available after rejecting an inactive rename", async () => {
  const { session, tree, state, single, created, files } = await setup();
  await tree();
  await expect(session.rename("/Root/b.md", "c.md")).rejects.toThrow(guidance);
  expect(state.getSnapshot().markdown).toBe("A");
  expect(files.has("c.md")).toBe(false);
  expect(await tree("b.md")).toBe(true);
  expect(await single(created, "c.md")).toBe(true);
});

it("never truncates a populated destination", async () => {
  const { created, files, session, tree } = await setup();
  await tree();
  created.text = "not empty";
  files.set("c.md", created);
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  expect(created.text).toBe("not empty");
  expect(files.has("a.md")).toBe(true);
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
  "does not move a parent or adopt a replacement child (replaced=%s)",
  async (replaced) => {
    const { a, b, session, state, folder, replace, fs, removed } = await nested();
    const move = vi.spyOn(folder, "move");
    if (replaced) {
      replace();
      await fs.refreshDirectory();
    }
    const before = state.getSnapshot();
    await expect(session.rename("/Root/sub", "new")).rejects.toThrow(guidance);
    await expect(
      new WebEntryMutation(fs.getDirectory()!, "/Root/sub", "new").apply(() => true, null),
    ).rejects.toThrow(guidance);
    expect(move).not.toHaveBeenCalled();
    expect(removed()).toBe(false);
    expect(state.getSnapshot()).toBe(before);
    expect(state.getSnapshot()).toMatchObject({ filePath: "/Root/sub/a.md", isDirty: true });
    await session.save();
    expect(a.writes).toEqual(["in editor"]);
    expect(b.writes).toEqual([]);
  },
);

it.each([
  "unchanged",
  "external bytes",
  "same-byte replacement",
  "unverifiable binding",
  "late refusal",
] as const)("keeps the original binding and baseline until close (%s)", async (change) => {
  const { a, b, edit, files, fs, root, session, state, tree } = await setup();
  await tree();
  const active = fs.getDirectory()!.files.get("/Root/a.md")!;
  const comparison = vi.spyOn(active, "isSameEntry").mockRejectedValue(new Error("unavailable"));
  const openStream = active.createWritable.bind(active);
  const abort = vi.fn(async () => {});
  const firstRefusal = change === "late refusal" ? null : "/Root/b.md";
  const refusal = firstRefusal
    ? await session.rename(firstRefusal).catch((error: Error) => error.message)
    : "";
  expect(guidance.test(refusal ?? "")).toBe(firstRefusal !== null);
  const lateRefusal = vi.fn();
  vi.spyOn(active, "createWritable").mockImplementationOnce(async () => {
    const stream = await openStream();
    return {
      ...stream,
      abort,
      async write(data) {
        await stream.write(data);
        comparison.mockRestore();
        if (change === "external bytes" || change === "late refusal") a.text = "external";
        if (change === "same-byte replacement") files.set("a.md", diskFile("A"));
        if (change === "unverifiable binding") {
          vi.spyOn(root, "getFileHandle").mockRejectedValueOnce(new Error("unavailable"));
        }
        if (change === "late refusal") {
          await session.rename("/Root/a.md").catch((error: Error) => lateRefusal(error.message));
        }
      },
    };
  });
  edit("local A");
  const error = await session.save().catch((reason: Error) => reason.message);
  const saved = change === "unchanged";
  expect(typeof error === "string").toBe(!saved);
  expect(lateRefusal.mock.calls.map(([message]) => guidance.test(message))).toEqual(
    change === "late refusal" ? [true] : [],
  );
  expect(abort).toHaveBeenCalledTimes(saved ? 0 : 1);
  expect(a.writes).toEqual(saved ? ["local A"] : []);
  expect(b.writes).toEqual([]);
  expect(files.get("a.md")!.text).toBe(
    saved ? "local A" : ["late refusal", "external bytes"].includes(change) ? "external" : "A",
  );
  expect(state.getSnapshot()).toMatchObject({ markdown: "local A", isDirty: !saved });
  expect(session.recovery.copies()).toMatchObject(
    saved ? [] : [{ markdown: "local A", conflict: true }],
  );
});

it("rechecks a later independent save after the fallback comparison recovers", async () => {
  const { a, edit, fs, session, tree } = await setup();
  await tree();
  const active = fs.getDirectory()!.files.get("/Root/a.md")!;
  const comparison = vi.spyOn(active, "isSameEntry").mockRejectedValue(new Error("unavailable"));
  const openStream = active.createWritable.bind(active);
  vi.spyOn(active, "createWritable").mockImplementationOnce(async () => {
    comparison.mockRestore();
    return openStream();
  });
  await expect(session.rename("/Root/b.md")).rejects.toThrow(guidance);
  edit("first save");
  await session.save();
  const reads = a.reads;
  a.text = "external before ordinary save";
  edit("ordinary save");
  await session.save();
  expect(a.writes).toEqual(["first save", "ordinary save"]);
  expect(a.reads).toBe(reads);
});

async function setupInterruptedOriginalCheck(hold?: Promise<void>) {
  const fixture = await setup();
  const { fs, root, session, tree, edit } = fixture;
  await tree();
  const active = fs.getDirectory()!.files.get("/Root/a.md")!;
  const comparison = vi.spyOn(active, "isSameEntry").mockRejectedValue(new Error("unavailable"));
  const getHandle = root.getFileHandle.bind(root);
  let lookupAvailable = true;
  const lookup = vi.spyOn(root, "getFileHandle").mockImplementation(async (name, options) => {
    if (name === "a.md" && !lookupAvailable) throw new Error("original lookup unavailable");
    return getHandle(name, options);
  });
  const openStream = active.createWritable.bind(active);
  const abort = vi.fn(async () => {});
  const staged = latch();
  const stream = vi.spyOn(active, "createWritable").mockImplementationOnce(async () => {
    const writable = await openStream();
    return {
      ...writable,
      abort,
      async write(data) {
        await writable.write(data);
        comparison.mockRestore();
        lookupAvailable = false;
        staged.resolve();
        await hold;
      },
    };
  });
  await expect(session.rename("/Root/b.md")).rejects.toThrow(guidance);
  edit("first local");
  return {
    ...fixture,
    abort,
    lookup,
    staged,
    stream,
    restoreLookup: () => {
      lookupAvailable = true;
    },
  };
}

it.each(["outage", "same bytes", "external bytes", "replacement"] as const)(
  "revalidates the original on unchanged and edited retries after the candidate was excluded (%s)",
  async (condition) => {
    const { a, b, abort, lookup, stream, files, edit, restoreLookup, session, state } =
      await setupInterruptedOriginalCheck();
    await expect(session.save()).rejects.toThrow(/verify|核实/i);
    expect(abort).toHaveBeenCalledOnce();
    const disk = condition === "external bytes" || condition === "outage" ? "external A" : "A";
    a.text = disk;
    const before = lookup.mock.calls.length;
    await expect(session.save()).rejects.toThrow(/verify|核实/i);
    expect(lookup.mock.calls.slice(before).map(([name]) => name)).toEqual(["a.md"]);
    expect(state.getSnapshot()).toMatchObject({ markdown: "first local", isDirty: true });
    expect(stream).toHaveBeenCalledOnce();
    if (condition !== "outage") restoreLookup();
    if (condition === "replacement") files.set("a.md", diskFile("A"));
    edit("latest local");
    const result = await session.save().catch((error: Error) => error.message);
    const saved = condition === "same bytes";
    expect(typeof result === "string").toBe(!saved);
    expect(stream).toHaveBeenCalledTimes(saved ? 2 : 1);
    expect(a.writes).toEqual(saved ? ["latest local"] : []);
    expect(b.writes).toEqual([]);
    expect(files.get("a.md")!.text).toBe(saved ? "latest local" : disk);
    expect(state.getSnapshot()).toMatchObject({ markdown: "latest local", isDirty: !saved });
    expect(session.recovery.copies()[0]?.markdown).toBe(saved ? "first local" : "latest local");
  },
);

it("retries a standalone target when its original tree alias can be verified", async () => {
  const { a, edit, session, single, state } = await setup();
  await single();
  a.comparison = "throws";
  await expect(session.rename("/Root/a.md")).rejects.toThrow(guidance);
  edit("standalone A");
  await expect(session.save()).rejects.toThrow(/verify|核实/i);
  expect(a.writes).toEqual([]);
  a.comparison = "normal";
  await session.save();
  expect(a.writes).toEqual(["standalone A"]);
  expect(state.getSnapshot()).toMatchObject({ markdown: "standalone A", isDirty: false });
});

it("revalidates queued saves after an interrupted original check", async () => {
  const release = latch();
  const { a, staged, stream, edit, session, state } = await setupInterruptedOriginalCheck(
    release.promise,
  );
  const first = session.save().catch((error: Error) => error.message);
  await staged.promise;
  edit("queued local");
  const second = session.save().catch((error: Error) => error.message);
  a.text = "stable external";
  release.resolve();
  expect(await first).toMatch(/verify|核实/i);
  expect(await second).toMatch(/verify|核实/i);
  expect(stream).toHaveBeenCalledOnce();
  expect(a.writes).toEqual([]);
  expect(a.text).toBe("stable external");
  expect(state.getSnapshot()).toMatchObject({ markdown: "queued local", isDirty: true });
  expect(session.recovery.copies()).toMatchObject([{ markdown: "queued local", conflict: true }]);
});

it.each([false, true])(
  "keeps newer verification across a guarded close receipt (external=%s)",
  async (external) => {
    const { a, edit, fs, session, state, tree } = await setup();
    await tree();
    const active = fs.getDirectory()!.files.get("/Root/a.md")!;
    const comparison = vi.spyOn(active, "isSameEntry").mockRejectedValue(new Error("unavailable"));
    const openStream = active.createWritable.bind(active);
    const entered = latch();
    const release = latch();
    const streams = vi.spyOn(active, "createWritable").mockImplementationOnce(async () => {
      const writable = await openStream();
      comparison.mockRestore();
      return {
        ...writable,
        async close() {
          entered.resolve();
          await release.promise;
          await writable.close();
          if (external) a.text = "external after v1";
        },
      };
    });
    await expect(session.rename("/Root/b.md")).rejects.toThrow(guidance);
    edit("v1");
    const first = session.save();
    await entered.promise;
    await expect(session.rename("/Root/b.md")).rejects.toThrow(guidance);
    edit("v2");
    const second = session.save().catch((error: Error) => error.message);
    release.resolve();
    await first;
    expect(typeof (await second) === "string").toBe(external);
    expect(streams).toHaveBeenCalledTimes(external ? 1 : 2);
    expect(a.writes).toEqual(external ? ["v1"] : ["v1", "v2"]);
    expect(state.getSnapshot()).toMatchObject({ markdown: "v2", isDirty: external });
  },
);

it("retains the latest guarded draft on departure without attaching its check to the new session", async () => {
  const { a, b, edit, session, state, tree } = await setupInterruptedOriginalCheck();
  await expect(session.save()).rejects.toThrow(/verify|核实/i);
  a.text = "external A";
  edit("latest A");
  await tree("b.md");
  edit("new B");
  await session.save();
  expect(b.writes).toEqual(["new B"]);
  expect(a.writes).toEqual([]);
  expect(session.recovery.copies()[0]).toMatchObject({ markdown: "latest A", conflict: true });
  await tree();
  expect(state.getSnapshot()).toMatchObject({ markdown: "external A", isDirty: false });
  edit("explicitly reopened A");
  await session.save();
  expect(a.writes).toEqual(["explicitly reopened A"]);
});

it.each([false, true])(
  "settles a late failure safely when reopening before departure verification (refused=%s)",
  async (refused) => {
    const { a, edit, session, single, state, tree } = await setup();
    await single();
    const close = latch();
    const compared = latch();
    const verify = latch();
    a.close = close.promise;
    a.failure = "close";
    edit("submitted draft");
    const saving = session.save().catch((error: Error) => error.message);
    await a.entered.promise;
    const refusal = refused
      ? await session.rename("/Root/a.md").catch((error: Error) => error.message)
      : "";
    expect(guidance.test(refusal ?? "")).toBe(refused);
    const compare = WebEntryMutation.prototype.sourcePath;
    const gate = vi
      .spyOn(WebEntryMutation.prototype, "sourcePath")
      .mockImplementation(async function (this: WebEntryMutation, handle) {
        compared.resolve();
        await verify.promise;
        return compare.call(this, handle);
      });
    const leaving = tree("b.md");
    try {
      await (refused ? compared.promise : leaving);
      expect(state.getSnapshot()).toMatchObject({ markdown: "B", isDirty: false });
      close.resolve();
      expect(await saving).toContain("rejected");
      await tree();
      expect(state.getSnapshot()).toMatchObject({
        markdown: refused ? "A" : "submitted draft",
        isDirty: !refused,
      });
      edit("reopened session");
    } finally {
      close.resolve();
      verify.resolve();
      await leaving;
      gate.mockRestore();
    }
    expect(state.getSnapshot()).toMatchObject({ markdown: "reopened session", isDirty: true });
    expect(a.writes).toEqual([]);
    expect(session.recovery.copies()[0]).toMatchObject({ markdown: "submitted draft" });
    expect(session.recovery.copies()[0].conflict ?? false).toBe(refused);
  },
);

it.each(["plain", "valid replacement character", "added BOM", "invalid UTF-8"] as const)(
  "restores a failed draft only for the exact committed UTF-8 baseline (%s)",
  async (variant) => {
    const { a, edit, session, state, tree } = await setup();
    await tree();
    const submitted = variant === "plain" ? "confirmed" : "confirmed \ufffd";
    edit(submitted);
    await session.save();
    edit("later draft");
    a.failure = "close";
    await expect(session.save()).rejects.toThrow("rejected");
    await tree("b.md");
    const encoder = new TextEncoder();
    if (variant === "added BOM") a.raw = encoder.encode("\ufeff" + submitted);
    if (variant === "invalid UTF-8") {
      a.raw = Uint8Array.from([...encoder.encode("confirmed "), 0xff]);
    }
    await tree();
    const trusted = variant === "plain" || variant === "valid replacement character";
    expect(state.getSnapshot()).toMatchObject({
      markdown: trusted ? "later draft" : submitted,
      isDirty: trusted,
    });
    expect(a.writes).toEqual([submitted]);
    expect(session.recovery.copies()[0]).toMatchObject({ markdown: "later draft" });
    expect(session.recovery.copies()[0].conflict ?? false).toBe(!trusted);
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

it("does not cancel an in-flight open or remove its source on rename refusal", async () => {
  const { session, tree, b, files, state } = await setup();
  await tree();
  const gate = latch();
  b.read = gate.promise;
  const open = tree("b.md");
  await vi.waitFor(() => expect(b.reads).toBe(1));
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  gate.resolve();
  expect(await open).toBe(true);
  expect(files.has("a.md")).toBe(true);
  expect(state.getSnapshot()).toMatchObject({ markdown: "B", filePath: "/Root/b.md" });
});

it("keeps a standalone alias untouched on a refused parent rename", async () => {
  const { a, session, state, folder, edit, single } = await nested();
  await single();
  edit("dirty");
  const move = vi.spyOn(folder, "move");
  await expect(session.rename("/Root/sub", "new")).rejects.toThrow(guidance);
  expect(move).not.toHaveBeenCalled();
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot()).toMatchObject({ filePath: "a.md", isDirty: true });
  await session.save();
  expect(a.writes).toEqual(["dirty"]);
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

it("preserves later input on reopen and keeps a failed file on its original path", async () => {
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
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  await tree();
  expect(state.getSnapshot()).toMatchObject({
    markdown: "later",
    savedMarkdown: "A",
    isDirty: true,
  });
});

it.each([
  { via: "tree", fault: "denied" },
  { via: "single", fault: "unknown" },
] as const)(
  "reports protected $via reopen after $fault without changing the false result",
  async ({ via, fault }) => {
    const { a, edit, picker, session, state, tree, single } = await setup();
    await (via === "tree" ? tree() : single());
    edit("submitted");
    a.failure = fault;
    await expect(session.save()).rejects.toThrow("a.md");
    edit("latest local text");
    const before = state.getSnapshot();
    const copies = session.recovery.copies();
    if (via === "single") picker.mockResolvedValueOnce([wrapper(a, "a.md")]);
    const notify = vi.fn();
    const request =
      via === "tree"
        ? ({ kind: "tree", path: "/Root/a.md" } as const)
        : ({ kind: "single" } as const);
    await expect(session.open(request, notify)).resolves.toBe(false);
    expect(notify).toHaveBeenCalledOnce();
    expect(state.getSnapshot()).toBe(before);
    expect(session.recovery.copies()).toEqual(copies);
    expect(a.writes).toEqual(fault === "unknown" ? ["submitted"] : []);
  },
);

it.each(["same entry", "namesake"] as const)(
  "reports an edit during file selection only for the same entry (%s)",
  async (relation) => {
    const { a, b, edit, picker, session, state, single } = await setup();
    await single();
    const chosen = Promise.withResolvers<ReturnType<typeof wrapper>[]>();
    picker.mockReturnValueOnce(chosen.promise);
    const notify = vi.fn();
    const opening = session.open({ kind: "single" }, notify);
    edit("during the picker");
    chosen.resolve([wrapper(relation === "same entry" ? a : b, "a.md")]);
    await expect(opening).resolves.toBe(false);
    expect(notify).toHaveBeenCalledTimes(relation === "same entry" ? 1 : 0);
    expect(state.getSnapshot()).toMatchObject({ markdown: "during the picker", isDirty: true });
  },
);

it("keeps a late recovery comparison and cancellation quiet", async () => {
  const { a, edit, picker, session, state, tree } = await setup();
  await tree();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  edit("latest A");
  const entered = latch();
  const release = latch();
  const prepare = session.recovery.prepare.bind(session.recovery);
  vi.spyOn(session.recovery, "prepare").mockImplementationOnce(async (...args) => {
    const result = await prepare(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  const notify = vi.fn();
  const reopening = session.open({ kind: "tree", path: "/Root/a.md" }, notify);
  await entered.promise;
  await tree("b.md");
  edit("new B");
  release.resolve();
  await expect(reopening).resolves.toBe(false);
  picker.mockRejectedValueOnce(new DOMException("cancelled", "AbortError"));
  await expect(session.open({ kind: "single" }, notify)).resolves.toBe(false);
  expect(notify).not.toHaveBeenCalled();
  expect(state.getSnapshot()).toMatchObject({ markdown: "new B", isDirty: true });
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

it.each(["granted", "denied", "prompt"])(
  "never requests permissions or creates a rename target (%s)",
  async (permission) => {
    const { root, session, tree, files } = await setup();
    const queryPermission = vi.fn(async () => permission);
    const requestPermission = vi.fn();
    Object.assign(root, { queryPermission, requestPermission });
    await tree();
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    expect(queryPermission).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect([...files.keys()]).toEqual(["a.md", "b.md"]);
  },
);

it.each(["", "changed"])(
  "keeps a competing destination intact on repeated attempts (%j)",
  async (content) => {
    const { session, tree, files, a } = await setup();
    await tree();
    const other = diskFile(content);
    files.set("c.md", other);
    for (let i = 0; i < 2; i++)
      await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    expect(files.get("c.md")).toBe(other);
    expect(other.text).toBe(content);
    expect(files.get("a.md")).toBe(a);
    expect(other.writes).toEqual([]);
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

it("does not consume a denial intended for the next explicit save", async () => {
  const { a, session, edit, tree, files } = await setup();
  await tree();
  edit("draft");
  a.failure = "denied";
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  expect(files.get("a.md")).toBe(a);
  expect(files.has("c.md")).toBe(false);
  await expect(session.save()).rejects.toThrow("a.md");
  expect(a.writes).toEqual([]);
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

it("keeps the original directory label on detached recovery copies after refusal", async () => {
  const { a, session, tree, edit } = await setup();
  await tree();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  await tree("b.md");
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  a.text = "external";
  await tree();
  expect(session.recovery.copies()).toMatchObject([
    {
      origin: "/Root/a.md",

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

it("does not use a deleted B confirmation on refused rename and explicit path reuse", async () => {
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
  await expect(session.rename("/Root/a.md", "b.md")).rejects.toThrow(guidance);
  expect(files.has("b.md")).toBe(false);
  expect(await session.createItem("/Root", "b.md", "markdown")).toBe(true);
  expect(state.getSnapshot().markdown).toBe("");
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

it.each(["denied", "close", "unknown"] as const)(
  "retains a %s recovery checkpoint through a refused rename",
  async (failure) => {
    const { a, session, tree, edit, files, state } = await setup();
    await tree();
    edit("failed");
    a.failure = failure;
    await expect(session.save()).rejects.toThrow("a.md");
    const copies = session.recovery.copies();
    expect(copies).toMatchObject([{ markdown: "failed", origin: "/Root/a.md" }]);
    edit("latest");
    const before = state.getSnapshot();
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    expect(state.getSnapshot()).toBe(before);
    expect(session.recovery.copies()).toEqual(copies);
    expect(files.has("c.md")).toBe(false);
    expect(files.get("a.md")).toBe(a);
    expect(a.writes).toEqual(failure === "unknown" ? ["failed"] : []);
  },
);

it("refuses a directory rename without a move method even at the operation boundary", async () => {
  const { folder, fs, removed } = await nested();
  Reflect.deleteProperty(folder, "move");
  const op = new WebEntryMutation(fs.getDirectory()!, "/Root/sub", "new");
  await expect(op.apply(() => true, null)).rejects.toThrow(guidance);
  expect(removed()).toBe(false);
  expect(folder.name).toBe("sub");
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

it.each(["tree", "standalone", "inactive", "draft", "unopened"] as const)(
  "never starts a copy or changes the %s document on rename",
  async (mode) => {
    const { session, a, b, tree, single, edit, state, root, files, created } = await setup();
    if (mode === "tree") await tree();
    if (mode === "standalone") await single();
    if (mode === "inactive") await tree("b.md");
    if (mode === "draft") session.newDraft("untitled", "file.newDraft");
    edit("unsaved");
    const before = state.getSnapshot();
    const remove = vi.spyOn(root, "removeEntry");
    const lookup = vi.spyOn(root, "getFileHandle");
    a.text = "external-source";
    const request = session.rename("/Root/a.md", "c.md");
    expect(state.getSnapshot()).toBe(before);
    edit("latest");
    await expect(request).rejects.toThrow(guidance);
    expect(state.getSnapshot()).toMatchObject({
      markdown: "latest",
      isDirty: true,
      filePath: before.filePath,
    });
    expect(remove).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(files.get("a.md")).toBe(a);
    expect(files.has("c.md")).toBe(false);
    expect(a.text).toBe("external-source");
    expect([...a.writes, ...created.writes, ...b.writes]).toEqual([]);
    expect(await tree()).toBe(true);
    expect(state.getSnapshot()).toMatchObject({ markdown: "external-source", isDirty: false });
    edit("reviewed");
    await session.save();
    expect(a.writes).toEqual(["reviewed"]);
  },
);

it("leaves a namesake writable and retains a failed recovery copy", async () => {
  const { session, a, b, tree, single, edit } = await setup();
  await tree();
  edit("failed");
  a.failure = "denied";
  await expect(session.save()).rejects.toThrow("a.md");
  a.text = "external";
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  edit("later");
  await single(b, "a.md");
  edit("other");
  await session.save();
  expect(a.text).toBe("external");
  expect(b.writes).toEqual(["other"]);
  expect(session.recovery.copies()).toContainEqual(
    expect.objectContaining({ markdown: "later", conflict: true }),
  );
});

it.each(["\ufeff原稿\r\n", "\ufeffA"])(
  "keeps original UTF-8 bytes and dirty input (%j)",
  async (bytes) => {
    const { session, a, tree, edit, files, state } = await setup();
    if (bytes.endsWith("\n")) a.text = bytes;
    await tree();
    a.text = bytes;
    edit("draft");
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    expect(files.has("c.md")).toBe(false);
    expect(a.text).toBe(bytes);
    expect(a.writes).toEqual([]);
    expect(state.getSnapshot()).toMatchObject({
      filePath: "/Root/a.md",
      markdown: "draft",
      isDirty: true,
    });
  },
);

for (const from of ["tree", "single"] as const) {
  for (const refreshed of [true, false]) {
    it.each(["a.md", "c.md"])(
      "never adopts a replacement at %s (" + from + ", refreshed=" + refreshed + ")",
      async (replaced) => {
        const { session, tree, single, edit, state, fs, root, files, created, a } = await setup();
        if (from === "tree") await tree();
        else await single();
        edit("draft");
        files.set("c.md", created);
        const replacement = diskFile("unrelated");
        files.set("archive.md", files.get(replaced)!);
        files.set(replaced, replacement);
        if (refreshed) await fs.refreshDirectory();
        const remove = vi.spyOn(root, "removeEntry");
        const rename = session.rename("/Root/a.md", "c.md");
        edit("latest");
        await expect(rename).rejects.toThrow(guidance);
        expect(remove).not.toHaveBeenCalled();
        expect(created.writes).toEqual([]);
        expect(files.get("a.md")).toBe(replaced === "a.md" ? replacement : a);
        expect(files.get("c.md")).toBe(replaced === "c.md" ? replacement : created);
        expect(state.getSnapshot()).toMatchObject({
          filePath: from === "tree" ? "/Root/a.md" : "a.md",
          markdown: "latest",
          isDirty: true,
        });
        expect(a.writes).toEqual([]);
        // A rescan before the request identifies the other entry as unrelated.
        // Without it the original binding must be checked again before saving.
        const changed = !refreshed && replaced === "a.md";
        const error = await session.save().catch((reason: Error) => reason.message);
        const blocked = expect.stringContaining("a.md");
        expect(error).toEqual(changed ? blocked : undefined);
        expect(a.writes).toEqual(changed ? [] : ["latest"]);
        expect(replacement.text).toBe("unrelated");
        expect(replacement.writes).toEqual([]);
        await single(replacement);
        expect(state.getSnapshot()).toMatchObject({ markdown: "unrelated", isDirty: false });
      },
    );
  }
}

it.each([
  "clean",
  "dirty",
  "alias",
  "case alias",
  "renamed alias",
  "refreshed alias",
  "refreshed namesake",
  "byte-only",
] as const)(
  "blocks an explicit save after a refused rename with external changes (%s)",
  async (mode) => {
    const { a, b, tree, single, session, state, edit, files, fs } = await setup();
    if (mode === "case alias") await single(a, "A.md");
    else if (mode === "renamed alias") await single(a, "prior.md");
    else if (mode === "alias" || mode === "refreshed namesake") await single();
    else await tree();
    if (mode !== "clean") edit("draft");
    const before = state.getSnapshot();
    a.text = mode === "byte-only" ? "\ufeffA" : "external";
    if (mode === "refreshed alias") {
      files.delete("a.md");
      files.set("moved.md", a);
      await fs.refreshDirectory();
    }
    const name = mode === "refreshed alias" ? "moved.md" : "a.md";
    const path = "/Root/" + name;
    await expect(session.rename(path, "c.md")).rejects.toThrow(guidance);
    let namesakeRefusal: string | void;
    if (mode === "refreshed namesake") {
      files.set("a.md", b);
      await fs.refreshDirectory();
      namesakeRefusal = await session.rename(path, "c.md").catch((error: Error) => error.message);
      files.set("a.md", a);
      await fs.refreshDirectory();
    }
    expect(guidance.test(namesakeRefusal ?? "")).toBe(mode === "refreshed namesake");
    expect(state.getSnapshot()).toBe(before);
    const one = session.save();
    edit("latest");
    const two = session.save();
    const results = await Promise.allSettled([one, two]);
    expect(results.some((result) => result.status === "rejected")).toBe(true);
    await expect(session.save()).rejects.toThrow(/(?:a|prior|moved)\.md/i);
    expect(a.writes).toEqual([]);
    expect(a.text).toBe(mode === "byte-only" ? "\ufeffA" : "external");
    expect(files.has("c.md")).toBe(false);
    expect(state.getSnapshot()).toMatchObject({ markdown: "latest", isDirty: true });
    await tree(name);
    expect(state.getSnapshot()).toMatchObject({
      markdown: mode === "byte-only" ? "A" : "external",
      isDirty: false,
    });
    expect(session.recovery.copies()).toContainEqual(
      expect.objectContaining({ markdown: "latest", conflict: true }),
    );
    edit("reviewed");
    await session.save();
    expect(a.writes).toEqual(["reviewed"]);
  },
);

it("aborts an explicit write after refusal if the original changes while writing", async () => {
  const { a, tree, session, fs, state, edit } = await setup();
  await tree();
  edit("local");
  const handle = fs.getDirectory()!.files.get("/Root/a.md")!;
  const create = handle.createWritable.bind(handle);
  const abort = vi.fn(async () => {});
  handle.createWritable = async () => {
    const stream = await create();
    return {
      ...stream,
      abort,
      async write(data) {
        await stream.write(data);
        a.text = "X";
        edit("newer");
      },
    };
  };
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  await expect(session.save()).rejects.toThrow("a.md");
  expect(abort).toHaveBeenCalledOnce();
  expect(a.text).toBe("X");
  expect(a.writes).toEqual([]);
  expect(state.getSnapshot()).toMatchObject({ markdown: "newer", isDirty: true });
  await expect(session.save()).rejects.toThrow("a.md");
  expect(session.recovery.copies()).toMatchObject([{ markdown: "newer", conflict: true }]);
});

it.each(["queued", "newer refusal"] as const)(
  "retains rename protection across an older successful write (%s)",
  async (mode) => {
    const { a, tree, session, fs, state, edit } = await setup();
    await tree();
    edit("v1");
    const pending = latch();
    const entered = latch();
    const handle = fs.getDirectory()!.files.get("/Root/a.md")!;
    const create = handle.createWritable.bind(handle);
    handle.createWritable = async () => {
      const stream = await create();
      return {
        ...stream,
        async close() {
          entered.resolve();
          await pending.promise;
          await stream.close();
          a.text = "XX";
        },
      };
    };
    const earlyRefusal =
      mode === "newer refusal"
        ? await session.rename("/Root/a.md", "c.md").catch((error: Error) => error.message)
        : undefined;
    expect(guidance.test(earlyRefusal ?? "")).toBe(mode === "newer refusal");
    const one = session.save();
    await entered.promise;
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    edit("v2");
    const two = mode === "queued" ? session.save() : null;
    await expect(session.rename("/Root/b.md", "c.md")).rejects.toThrow(guidance);
    pending.resolve();
    await one;
    await expect(two ?? session.save()).rejects.toThrow("a.md");
    expect(a.writes).toEqual(["v1"]);
    expect(a.text).toBe("XX");
    expect(state.getSnapshot()).toMatchObject({ markdown: "v2", isDirty: true });
  },
);

it.each(["success", "failure"] as const)(
  "preserves a pending departure draft only if confirmation fails (%s)",
  async (outcome) => {
    const { a, tree, session, state, edit } = await setup();
    await tree();
    edit("submitted");
    const close = latch();
    a.close = close.promise;
    if (outcome === "failure") a.failure = "close";
    const save = session.save().catch((error) => error);
    await a.entered.promise;
    await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
    await tree("b.md");
    edit("new document");
    expect(session.recovery.copies()).toEqual([]);
    close.resolve();
    await save;
    expect(state.getSnapshot()).toMatchObject({ markdown: "new document", isDirty: true });
    const succeeded = outcome === "success";
    const saved = succeeded ? "submitted" : "A";
    expect(a.text).toBe(saved);
    expect(session.recovery.copies()).toMatchObject(
      succeeded ? [] : [{ markdown: "submitted", conflict: true }],
    );
    await tree();
    expect(state.getSnapshot()).toMatchObject({ markdown: saved, isDirty: false });
  },
);

it("leaves an unrelated namesake writable and ordinary dirty switches unchanged", async () => {
  const { a, b, tree, single, session, edit } = await setup();
  await single(b);
  await expect(session.rename("/Root/a.md", "c.md")).rejects.toThrow(guidance);
  edit("save B");
  b.text = "external B";
  await session.save();
  expect(b.writes).toEqual(["save B"]);
  await expect(session.rename("/Root/a.md", "d.md")).rejects.toThrow(guidance);
  edit("unsaved B");
  await tree();
  expect(a.writes).toEqual([]);
  expect(session.recovery.copies()).toEqual([]);
});

it.each([
  { refusal: "a.md", outcome: "confirm" },
  { refusal: "b.md", outcome: "confirm" },
  { refusal: null, outcome: "confirm" },
  { refusal: "a.md", outcome: "fail" },
  { refusal: "a.md", outcome: "cancel" },
] as const)(
  "retains a newer revision equal to the disk baseline after $outcome and refusal $refusal",
  async ({ refusal, outcome }) => {
    const { a, b, edit, fs, session, state, tree } = await setup();
    await tree();
    edit("submitted v1");
    const release = latch();
    const opening = latch();
    const handle = fs.getDirectory()!.files.get("/Root/a.md")!;
    if (outcome === "cancel") {
      vi.spyOn(handle, "createWritable").mockImplementationOnce(async () => {
        opening.resolve();
        await release.promise;
        throw new DOMException("cancelled", "AbortError");
      });
    } else {
      a.close = release.promise;
      if (outcome === "fail") a.failure = "close";
    }
    const saving = session.save().catch((error: Error) => error.message);
    await (outcome === "cancel" ? opening.promise : a.entered.promise);
    edit("A");
    expect(state.getSnapshot()).toMatchObject({ markdown: "A", isDirty: false });
    const refused = refusal
      ? await session.rename("/Root/" + refusal).catch((error: Error) => error.message)
      : undefined;
    expect(guidance.test(refused ?? "")).toBe(refusal !== null);
    try {
      await tree("b.md");
      edit("active B");
    } finally {
      release.resolve();
      await saving;
    }
    expect(a.writes).toEqual(outcome === "confirm" ? ["submitted v1"] : []);
    expect(b.writes).toEqual([]);
    expect(state.getSnapshot()).toMatchObject({ markdown: "active B", isDirty: true });
    expect(session.recovery.copies().filter((copy) => copy.markdown === "A")).toMatchObject([
      { markdown: "A", conflict: true },
    ]);
  },
);

it.each([
  { comparison: "throws", disk: "unchanged", result: "saved" },
  { comparison: "missing", disk: "unchanged", result: "saved" },
  { comparison: "throws", disk: "replacement", result: "unverified" },
  { comparison: "missing", disk: "replacement", result: "unverified" },
  { comparison: "throws", disk: "changed", result: "changed" },
  { comparison: "missing", disk: "outage", result: "unverified" },
] as const)(
  "requires independent binding and bytes after a $comparison comparison with $disk on disk",
  async ({ comparison, disk, result }) => {
    const { a, b, edit, files, fs, session, state, tree } = await setup();
    await tree();
    const active = fs.getDirectory()!.files.get("/Root/a.md")!;
    if (comparison === "missing") Reflect.deleteProperty(active, "isSameEntry");
    else vi.spyOn(active, "isSameEntry").mockRejectedValue(new Error("old handle unavailable"));
    if (disk === "replacement") files.set("a.md", diskFile("A"));
    if (disk === "changed") a.text = "external A";
    if (disk === "outage") a.comparison = "missing";
    const stream = vi.spyOn(active, "createWritable");
    const saveError = /could not be verified|无法核实原文件/i;
    edit("local A");
    await expect(session.rename("/Root/b.md")).rejects.toThrow(guidance);
    const error = await session.save().catch((reason: Error) => reason.message);
    expect(error).toEqual(
      {
        saved: undefined,
        unverified: expect.stringMatching(saveError),
        changed: expect.not.stringMatching(saveError),
      }[result],
    );
    const saved = result === "saved";
    expect(stream).toHaveBeenCalledTimes(saved ? 1 : 0);
    expect(a.writes).toEqual(saved ? ["local A"] : []);
    expect(b.writes).toEqual([]);
    expect(files.get("a.md")!.text).toBe(
      saved ? "local A" : disk === "changed" ? "external A" : "A",
    );
    expect(state.getSnapshot()).toMatchObject({ markdown: "local A", isDirty: !saved });
    expect(session.recovery.copies()).toMatchObject(
      saved ? [] : [{ markdown: "local A", conflict: true }],
    );
  },
);

it.each([false, true])(
  "keeps a prior failed checkpoint eligible for reopen only with the same baseline bytes (changed=%s)",
  async (byteChange) => {
    const { a, edit, session, state, tree } = await setup();
    await tree();
    edit("failed draft");
    a.failure = "close";
    await expect(session.save()).rejects.toThrow("rejected");
    await expect(session.rename("/Root/a.md")).rejects.toThrow(guidance);
    await tree("b.md");
    expect(session.recovery.copies()).toMatchObject([{ markdown: "failed draft" }]);
    if (byteChange) a.text = "\ufeffA";
    await tree();
    expect(state.getSnapshot()).toMatchObject({
      markdown: byteChange ? "A" : "failed draft",
      isDirty: !byteChange,
    });
    expect(a.writes).toEqual([]);
    expect(session.recovery.copies()[0].conflict ?? false).toBe(byteChange);
  },
);
