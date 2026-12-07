import { extractReferenceSource } from "./reference-extraction";

self.addEventListener("message", (event: MessageEvent<string>) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- This reply goes to the parent of a dedicated worker.
  self.postMessage(extractReferenceSource(event.data));
});
