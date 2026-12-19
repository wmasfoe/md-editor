/**
 * @fileoverview Session identity for dictation.
 *
 * The id only needs to be unique per window/session and must not leak document
 * or audio information, so it is a random opaque token.
 */
export function createDictationSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `dictation-${crypto.randomUUID()}`;
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return `dictation-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  return `dictation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
