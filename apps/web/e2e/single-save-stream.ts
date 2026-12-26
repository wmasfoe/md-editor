import type { SaveFixture } from "./save-file-system";

export type Failure = "denied" | "cancel" | "write" | "close" | "unknown";
export type Stage = "create" | "write" | "close";

interface PickerHandle {
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
}

interface StreamProbe {
  failure?: Failure;
  pauses: Stage[];
  release(): void;
}

declare global {
  interface Window {
    singleSave: StreamProbe;
  }
}

// Decorate only the simulated single-file picker. The directory remains writable,
// so a fallback to its namesake will appear in the original fixture's write log.
export function instrumentSinglePicker() {
  const fs: SaveFixture = window.saveFixture;
  const picker = window as Window & { showOpenFilePicker?(): Promise<PickerHandle[]> };
  const pick = picker.showOpenFilePicker;
  if (!fs || !pick) throw new Error("Install the simulated picker before adding stream controls");
  let resume: (() => void) | undefined;
  const probe: StreamProbe = {
    pauses: [],
    release() {
      if (!resume) throw new Error("No pending operation");
      const resolve = resume;
      resume = undefined;
      resolve();
    },
  };
  window.singleSave = probe;
  // Record short-lived clean states as well as the states sampled by Playwright.
  const header = document.querySelector("header")!;
  let previous = "";
  new MutationObserver(() => {
    const title = header.innerText.split("\n").find((line) => /^note\.md\*?$/.test(line));
    if (title && title !== previous) {
      previous = title;
      fs.events.push(title.endsWith("*") ? "marker:dirty" : "marker:clean");
    }
  }).observe(header, { childList: true, subtree: true, characterData: true });

  async function pause(stage: Stage, id: string) {
    fs.events.push(stage + "-called:" + id);
    if (probe.pauses[0] !== stage) return;
    probe.pauses.shift();
    await new Promise<void>((resolve) => {
      resume = resolve;
      fs.events.push("paused:" + stage + ":" + id);
    });
    fs.events.push("released:" + stage + ":" + id);
  }

  picker.showOpenFilePicker = async () => {
    const id = fs.next;
    const [handle] = await pick();
    const create = handle.createWritable.bind(handle);
    function reject(reason: Failure, name: string): never {
      fs.events.push("rejected:" + reason + ":" + id);
      throw new DOMException("Simulated " + reason, name);
    }
    // Also enforce denial at createWritable for callers relying on the implicit
    // permission check, without requiring any particular permission API sequence.
    async function permission(options?: { mode?: string }) {
      if (options?.mode !== "readwrite" || probe.failure !== "denied") return "granted";
      fs.events.push("rejected:denied:" + id);
      return "denied";
    }
    Object.assign(handle, {
      queryPermission: permission,
      requestPermission: permission,
      async createWritable() {
        await pause("create", id);
        if (probe.failure === "denied") reject("denied", "NotAllowedError");
        if (probe.failure === "cancel") reject("cancel", "AbortError");
        const stream = await create();
        return {
          async write(data: BlobPart) {
            // The underlying fixture stages the bytes but cannot publish them until close.
            await stream.write(data);
            await pause("write", id);
            if (probe.failure === "write") reject("write", "QuotaExceededError");
            fs.events.push("write-resolved:" + id);
          },
          async close() {
            await pause("close", id);
            if (probe.failure === "close") reject("close", "InvalidStateError");
            await stream.close();
            // Lost acknowledgement: disk has the bytes, the caller has no proof.
            if (probe.failure === "unknown") reject("unknown", "UnknownError");
            fs.events.push("close-resolved:" + id);
          },
          async abort() {
            fs.events.push("aborted:" + id);
          },
        };
      },
    });
    return [handle];
  };
}
