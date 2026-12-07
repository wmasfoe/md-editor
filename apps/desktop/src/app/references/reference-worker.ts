import type { ReferenceExtraction } from "./reference-extraction";

export function extractReferenceSourceInWorker(
  markdown: string,
  signal: AbortSignal,
): Promise<ReferenceExtraction> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./reference-extraction.worker.ts", import.meta.url), {
      type: "module",
    });
    function finish(): void {
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
    }
    function onAbort(): void {
      finish();
      reject(signal.reason);
    }
    signal.addEventListener("abort", onAbort, { once: true });
    worker.addEventListener(
      "message",
      (event: MessageEvent<ReferenceExtraction>) => {
        finish();
        resolve(event.data);
      },
      { once: true },
    );
    worker.addEventListener(
      "error",
      (event) => {
        finish();
        reject(new Error(event.message || "Markdown reference extraction failed"));
      },
      { once: true },
    );
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- This is a dedicated worker channel.
    worker.postMessage(markdown);
  });
}
