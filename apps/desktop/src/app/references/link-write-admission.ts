import type { LinkUpdateDocumentPorts } from "./link-update-native-port";
import { writePathKey } from "../runtime/window-operation-coordinator";

type AdmissionPorts = Pick<
  LinkUpdateDocumentPorts,
  "getWriteSignal" | "captureWrite" | "getPathEpoch" | "pathChangedSince"
>;

/** A retry owns the same selected source tickets from the click through the last write. */
export function createLinkWriteAdmission(ports: AdmissionPorts, sources: readonly string[]) {
  const epoch = ports.getPathEpoch?.();
  const tickets = new Map<string, ReturnType<NonNullable<AdmissionPorts["captureWrite"]>>>();
  const signals = new Map<string, AbortSignal | undefined>();

  function capture(path: string): AbortSignal | undefined {
    const key = writePathKey(path);
    if (signals.has(key)) return signals.get(key);
    const ticket = ports.captureWrite?.(path);
    if (ticket) tickets.set(key, ticket);
    const signal = ticket?.signal ?? ports.getWriteSignal?.(path);
    signals.set(key, signal);
    return signal;
  }

  for (const path of sources) capture(path);
  return {
    forSource(path: string) {
      return signals.get(writePathKey(path));
    },
    resolve(path: string, canonical: string) {
      if (writePathKey(path) === writePathKey(canonical))
        return { signal: signals.get(writePathKey(path)), changed: false };
      const signal = capture(canonical);
      return {
        signal,
        changed: epoch !== undefined && ports.pathChangedSince?.(canonical, epoch) === true,
      };
    },
    release() {
      for (const ticket of tickets.values()) ticket.release();
      tickets.clear();
    },
  };
}
