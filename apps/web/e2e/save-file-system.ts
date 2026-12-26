// Browser-only File System Access fixture. Entry IDs survive a move and differ
// across identical display paths. Each scan/picker returns fresh handle objects.
type Entry = { id: string; name: string; text: string };
type Root = "A" | "B";
type Operation = "read" | "scan" | "close";
export type Choice = Root | "single" | "cancel" | "input";
type Write = { id: string; name: string; bytes: number[] };

export interface SaveFixture {
  files: Record<string, Entry>;
  events: string[];
  writes: Write[];
  commits: Write[];
  next: Choice;
  move: "native" | "reject" | "copy";
  hold(operation: Operation, id: string): void;
  release(): Promise<void>;
}

declare global {
  interface Window {
    saveFixture: SaveFixture;
  }
}

export function installSaveFixture() {
  localStorage.setItem("md-editor:web:draft", "Initial draft");
  Object.defineProperty(navigator, "clipboard", { value: undefined });

  const files: Record<string, Entry> = {
    A: { id: "A", name: "note.md", text: "First notebook" },
    B: { id: "B", name: "note.md", text: "Other notebook" },
    sibling: { id: "sibling", name: "second.md", text: "Second document" },
    single: { id: "single", name: "note.md", text: "Loose document" },
  };
  const children = { A: [files.A, files.sibling], B: [files.B] };
  const events: string[] = [];
  const writes: Write[] = [];
  const commits: Write[] = [];
  let pending = "";
  let resume: (() => void) | undefined;
  async function checkpoint(operation: Operation, id: string) {
    const key = operation + ":" + id;
    events.push(key);
    if (pending === key) {
      pending = "";
      await new Promise<void>((resolve) => {
        resume = resolve;
        events.push("held:" + key);
      });
      events.push("released:" + key);
    }
  }

  const fixture: SaveFixture = {
    files,
    events,
    writes,
    commits,
    next: "A",
    move: "native",
    hold(operation, id) {
      pending = operation + ":" + id;
    },
    async release() {
      if (!resume) throw new Error("No pending file operation");
      resume();
      resume = undefined;
      // Let promise continuations and the resulting React render run before observation.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    },
  };
  window.saveFixture = fixture;

  const identities = new WeakMap<object, string>();
  let sequence = 0;
  function handleFor(entry: Entry) {
    const handleId = entry.id + "#" + ++sequence;
    events.push("handle:" + handleId);
    const handle = {
      kind: "file",
      get name() {
        return entry.name;
      },
      async isSameEntry(other: object) {
        events.push("compare:" + handleId + ":" + identities.get(other));
        return identities.get(other) === entry.id;
      },
      async queryPermission() {
        return "granted";
      },
      async requestPermission() {
        return "granted";
      },
      async getFile() {
        events.push("get:" + handleId);
        const snapshot = new File([entry.text], entry.name, { type: "text/markdown" });
        const text = await snapshot.text();
        snapshot.text = async () => {
          await checkpoint("read", entry.id);
          return text;
        };
        return snapshot;
      },
      move:
        fixture.move === "copy"
          ? undefined
          : async (name: string) => {
              events.push("move:" + handleId + ":" + name);
              if (fixture.move === "reject")
                throw new DOMException("move denied", "NotAllowedError");
              entry.name = name;
            },
      async createWritable() {
        events.push("writable:" + handleId);
        const chunks: BlobPart[] = [];
        return {
          async write(data: BlobPart) {
            const bytes = Array.from(new Uint8Array(await new Blob([data]).arrayBuffer()));
            events.push("write:" + handleId);
            writes.push({ id: entry.id, name: entry.name, bytes });
            chunks.push(data);
          },
          async close() {
            await checkpoint("close", entry.id);
            const blob = new Blob(chunks);
            entry.text = await blob.text();
            const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
            commits.push({ id: entry.id, name: entry.name, bytes });
            events.push("committed:" + handleId);
          },
        };
      },
    };
    identities.set(handle, entry.id);
    return handle;
  }

  function directory(root: Root) {
    const entries = children[root];
    const handle = {
      kind: "directory",
      name: "Notes",
      async isSameEntry(other: object) {
        return identities.get(other) === "root:" + root;
      },
      async *entries() {
        await checkpoint("scan", root);
        for (const entry of entries) yield [entry.name, handleFor(entry)];
      },
      async getFileHandle(name: string, options?: { create?: boolean }) {
        const entry = entries.find((item) => item.name === name);
        if (entry) return handleFor(entry);
        if (!options?.create) throw new DOMException(name, "NotFoundError");
        const id = root + "/" + name;
        files[id] = { id, name, text: "" };
        entries.push(files[id]);
        return handleFor(files[id]);
      },
      async removeEntry(name: string) {
        const index = entries.findIndex((item) => item.name === name);
        if (index < 0) throw new DOMException(name, "NotFoundError");
        const [removed] = entries.splice(index, 1);
        events.push("remove:" + removed.id);
        delete files[removed.id];
      },
    };
    identities.set(handle, "root:" + root);
    return handle;
  }

  function pick(kind: string) {
    events.push(kind + ":" + fixture.next);
    if (fixture.next === "cancel") throw new DOMException("cancelled", "AbortError");
    return fixture.next;
  }
  Object.assign(window, {
    async showDirectoryPicker() {
      const root = pick("folder");
      if (root !== "A" && root !== "B") throw new Error("Unexpected folder choice");
      return directory(root);
    },
    async showOpenFilePicker() {
      return [handleFor(files[pick("file")])];
    },
    async showSaveFilePicker() {
      events.push("unexpected-save-picker");
      throw new DOMException("Unexpected save picker", "AbortError");
    },
  });

  // The legacy picker receives only a File, never a writable handle or a system dialog.
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type !== "file") return click.call(this);
    events.push("input:" + fixture.next);
    const data = new DataTransfer();
    data.items.add(new File(["Imported document"], "note.md", { type: "text/markdown" }));
    this.files = data.files;
    this.dispatchEvent(new Event("change", { bubbles: true }));
  };
}
