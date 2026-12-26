import type { SaveDestination } from "./types/save.ts";

/**
 * Read only the active branch, once per field. Host accessors may live on the
 * prototype or be non-enumerable, and reading them can run application code.
 */
export function freezeSaveDestination(destination: SaveDestination): SaveDestination {
  const kind = destination?.kind;
  if (kind === "current-path") {
    const { path, expectedVersion } = destination;
    if (typeof path !== "string" || !path) {
      throw new TypeError("A current-path save requires a non-empty path.");
    }
    if (expectedVersion !== undefined && typeof expectedVersion !== "string") {
      throw new TypeError("The expected save version must be a string.");
    }
    return Object.freeze(
      expectedVersion === undefined ? { kind, path } : { kind, path, expectedVersion },
    );
  }
  if (kind === "prompt") {
    const { suggestedPath } = destination;
    if (suggestedPath !== undefined && typeof suggestedPath !== "string") {
      throw new TypeError("The suggested save path must be a string.");
    }
    return Object.freeze(suggestedPath === undefined ? { kind } : { kind, suggestedPath });
  }
  throw new TypeError("A prompt or current-path save destination is required.");
}
