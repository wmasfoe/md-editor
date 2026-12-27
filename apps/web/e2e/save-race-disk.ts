// Fresh wrappers can refer to the same entry. Paths are *only* directory bindings:
// deleting a name must not make a write to a detached handle look successful.
type Identity = "known" | "missing" | "throws";
type Layout = "flat" | "nested" | "path-bound";
type Fault = "reject" | "lost-ack";
type Entry = { id: string; text: string };
type IO = { path: string; handle: string; entry: string; bytes: number[] };

interface RaceDisk {
  identity: Identity;
  layout: Layout;
  pick: string;
  fault?: Fault;
  hold(key: string): void;
  release(key?: string): void;
  replaceParent(): void;
  inspect(): {
    files: Record<string, Entry>;
    events: string[];
    writes: IO[];
    commits: IO[];
    held: string[];
    messages: string[];
  };
}

declare global {
  interface Window {
    raceDisk: RaceDisk;
  }
}

export function installRaceDisk() {
  localStorage.setItem("md-editor:web:draft", "Preserved draft");
  Object.defineProperty(navigator, "clipboard", { value: undefined });
  const events: string[] = [];
  const messages: string[] = [];
  const writes: IO[] = [];
  const commits: IO[] = [];
  const files = new Map<string, Entry>([
    ["a.md", { id: "A", text: "Original A" }],
    ["b.md", { id: "B", text: "Original B" }],
  ]);
  const identities = new WeakMap<object, Entry>();
  const armed = new Set<string>();
  const held = new Map<string, () => void>();
  let sequence = 0;
  let sub = "sub";

  async function gate(key: string) {
    if (!armed.delete(key)) return;
    events.push("held:" + key);
    await new Promise<void>((resume) => held.set(key, resume));
  }

  const disk: RaceDisk = {
    identity: "known",
    layout: "flat",
    pick: "a.md",
    hold(key) {
      armed.add(key);
    },
    release(key) {
      // A safe implementation may be waiting *before* the second gate. Disarm
      // gates not reached yet so that queued operations can also run to completion.
      for (const name of key ? [key] : [...armed, ...held.keys()]) {
        armed.delete(name);
        events.push("release:" + name);
        held.get(name)?.();
        held.delete(name);
      }
    },
    replaceParent() {
      files.set("sub/a.md", { id: "replacement", text: "Different child" });
      files.set("sub/new.md", { id: "witness", text: "New directory" });
      child = directory(sub);
      events.push("replace:sub");
    },
    inspect() {
      return {
        files: Object.fromEntries(files),
        events,
        writes,
        commits,
        held: [...held.keys()],
        messages,
      };
    },
  };
  window.raceDisk = disk;

  function missing(path: string): never {
    events.push("missing:" + path);
    throw new DOMException(path, "NotFoundError");
  }

  function file(path: string) {
    const entry = files.get(path) ?? missing(path);
    const handle = entry.id + "#" + ++sequence;
    events.push("handle:" + handle + ":" + path);
    function resolve() {
      if (disk.layout === "path-bound") return path;
      return [...files].find(([, value]) => value === entry)?.[0] ?? missing(path);
    }
    const wrapper = {
      name: path.split("/").pop()!,
      kind: "file",
      async isSameEntry(other: object) {
        events.push("compare:" + handle + ":" + disk.identity);
        if (disk.identity === "throws") throw new DOMException("unavailable", "NotAllowedError");
        return identities.get(other) === entry;
      },
      async getFile() {
        const target = files.get(resolve()) ?? missing(path);
        const text = target.text;
        events.push("snapshot:" + handle + ":" + text);
        const snapshot = new File([text], wrapper.name);
        snapshot.text = async () => {
          await gate("read:" + path);
          events.push("read:" + handle + ":" + text);
          return text;
        };
        snapshot.arrayBuffer = async () => new TextEncoder().encode(text).buffer;
        return snapshot;
      },
      async createWritable() {
        const name = resolve();
        const target = files.get(name) ?? missing(name);
        const fault = disk.fault;
        disk.fault = undefined;
        events.push("open-stream:" + handle + ":" + name);
        const bytes: number[] = [];
        return {
          async write(data: BlobPart) {
            const chunk = Array.from(
              typeof data === "string"
                ? new TextEncoder().encode(data)
                : data instanceof ArrayBuffer
                  ? new Uint8Array(data)
                  : new Uint8Array(await new Blob([data]).arrayBuffer()),
            );
            writes.push({ path: name, entry: target.id, handle, bytes: chunk });
            bytes.push(...chunk);
          },
          async close() {
            await gate("close:" + name);
            if (fault === "reject") {
              events.push("rejected:" + handle);
              throw new Error("close rejected");
            }
            if (files.get(name) !== target) missing(name);
            target.text = new TextDecoder().decode(new Uint8Array(bytes));
            commits.push({ path: name, entry: target.id, handle, bytes });
            events.push("commit:" + handle + ":" + target.text);
            if (fault === "lost-ack") {
              events.push("unconfirmed:" + handle);
              throw new Error("confirmation lost");
            }
          },
        };
      },
    };
    if (disk.identity === "missing") Reflect.deleteProperty(wrapper, "isSameEntry");
    identities.set(wrapper, entry);
    return wrapper;
  }

  // No file.move: exercise the browser copy/delete fallback, including collisions.
  function directory(prefix: string) {
    const folder = {
      kind: "directory",
      name: prefix || "Root",
      async isSameEntry(other: object) {
        return other === folder;
      },
      async *entries(): AsyncGenerator<[string, object]> {
        events.push("scan:" + folder.name);
        if (!prefix && disk.layout !== "flat") {
          if (sub) yield [sub, child];
          return;
        }
        const base = prefix ? folder.name + "/" : "";
        for (const path of files.keys()) {
          if (path.startsWith(base)) yield [path.slice(base.length), file(path)];
        }
      },
      async getFileHandle(name: string, options?: { create?: boolean }) {
        const path = prefix ? folder.name + "/" + name : name;
        if (!files.has(path)) {
          if (!options?.create) missing(path);
          files.set(path, { id: "created:" + path, text: "" });
          events.push("create:" + path);
        }
        return file(path);
      },
      async getDirectoryHandle(name: string): Promise<object> {
        if (!sub || name !== sub) missing(name);
        return child;
      },
      async removeEntry(name: string) {
        events.push("remove:" + name);
        if (name === sub) {
          for (const key of files.keys()) if (key.startsWith(sub + "/")) files.delete(key);
          sub = "";
        } else if (!files.delete(name)) missing(name);
      },
      async move(name: string) {
        const old = sub + "/a.md";
        files.set(name + "/a.md", files.get(old) ?? missing(old));
        // Simulate immediate reuse of the old location by a different entry.
        files.set(old, { id: "unrelated", text: "Do not touch" });
        folder.name = sub = name;
        events.push("move-parent:" + name);
      },
    };
    return folder;
  }
  let child = directory(sub);
  const root = directory("");
  Object.assign(window, {
    async showDirectoryPicker() {
      if (disk.layout !== "flat" && files.has("a.md")) {
        const original = files.get("a.md")!;
        files.clear();
        files.set("sub/a.md", original);
      }
      return root;
    },
    async showOpenFilePicker() {
      events.push("pick:" + disk.pick);
      return [file(disk.pick)];
    },
    async showSaveFilePicker() {
      events.push("unexpected-save-picker");
      throw new DOMException("unexpected picker", "AbortError");
    },
  });
  // Never open a system picker if a regression switches to legacy file input.
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type !== "file") return click.call(this);
    events.push("unexpected-input");
    this.dispatchEvent(new Event("cancel"));
  };
  new MutationObserver(() => {
    for (const node of document.querySelectorAll(".fixed.bottom-6, [role=alert], [role=status]")) {
      const message = node.textContent?.trim();
      if (message && !messages.includes(message)) messages.push(message);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
}
