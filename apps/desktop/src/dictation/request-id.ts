/**
 * @fileoverview Opaque request IDs for explicit native dictation resource
 * downloads. IDs must stay unique across settings unmount/remount and full
 * WebView reloads so a delayed cancel can never collide with a newer request.
 */

const RANDOM_PREFIX_MASK = 0x1fffff; // 21 bits
const FALLBACK_COUNTER_MASK = 0x1fffff;
let fallbackCounter = 0;

/** Returns a non-zero, safe-integer request ID usable as Rust `u64` in JSON. */
export function createDictationRequestId(): number {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const words = new Uint32Array(2);
    cryptoApi.getRandomValues(words);
    const id = (words[0] & RANDOM_PREFIX_MASK) * 0x100000000 + words[1];
    if (id > 0 && Number.isSafeInteger(id)) {
      return id;
    }
  }
  fallbackCounter = (fallbackCounter % FALLBACK_COUNTER_MASK) + 1;
  const timestampPart = Date.now() % 0x40000000;
  const id = timestampPart * 0x200000 + fallbackCounter;
  return id > 0 ? id : fallbackCounter;
}
