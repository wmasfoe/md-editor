/**
 * @fileoverview Validation / normalization for native event and error payloads.
 * Native values cross an IPC boundary and must not be trusted blindly, but we
 * also keep unknown error strings as a generic failure instead of surfacing raw
 * implementation text to the interface.
 */
import type {
  DictationErrorCode,
  DictationEvent,
  DictationPause,
  DictationPrepareStatus,
  DictationResourceProgress,
} from "./types.ts";

const PREPARE_STATUSES: readonly DictationPrepareStatus[] = [
  "ready",
  "permissionRequired",
  "microphoneDenied",
  "speechDenied",
  "unsupported",
  "unavailable",
  "localeUnsupported",
  "resourcesRequired",
  "backendUnavailable",
  "noAudioDevice",
  "transientFailure",
];

const ERROR_CODES: readonly DictationErrorCode[] = [
  ...PREPARE_STATUSES,
  "busy",
  "noSpeech",
  "timeout",
  "failed",
  "cancelled",
  "resourceDownloadFailed",
];

export function isDictationPrepareStatus(value: unknown): value is DictationPrepareStatus {
  return typeof value === "string" && (PREPARE_STATUSES as readonly string[]).includes(value);
}

export function normalizeDictationPrepareStatus(value: unknown): DictationPrepareStatus {
  return isDictationPrepareStatus(value) ? value : "unavailable";
}

/** Native commands may reject with a bare code string or an `Error` carrying it. */
export function normalizeDictationErrorCode(raw: unknown): DictationErrorCode {
  let candidate = raw;
  if (candidate instanceof Error) {
    candidate = candidate.message;
  } else if (candidate && typeof candidate === "object" && "message" in candidate) {
    candidate = (candidate as { readonly message?: unknown }).message;
  }
  if (typeof candidate === "string") {
    const code = candidate.trim();
    if ((ERROR_CODES as readonly string[]).includes(code)) {
      return code as DictationErrorCode;
    }
  }
  return "failed";
}

function normalizePauses(raw: unknown): readonly DictationPause[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pauses: DictationPause[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { offset, ms } = item as { readonly offset?: unknown; readonly ms?: unknown };
    if (
      typeof offset !== "number" ||
      typeof ms !== "number" ||
      !Number.isFinite(offset) ||
      !Number.isFinite(ms) ||
      offset < 0 ||
      ms <= 0
    ) {
      continue;
    }
    pauses.push({ offset, ms });
  }
  return pauses.length > 0 ? pauses : undefined;
}

/** Returns a narrow, immutable event or null for malformed/unknown payloads. */
export function normalizeDictationEvent(raw: unknown): DictationEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  switch (record.type) {
    case "listening":
      return { type: "listening" };
    case "level": {
      if (typeof record.level !== "number" || !Number.isFinite(record.level)) return null;
      return { type: "level", level: Math.min(1, Math.max(0, record.level)) };
    }
    case "partial":
      return typeof record.text === "string" ? { type: "partial", text: record.text } : null;
    case "final": {
      if (typeof record.text !== "string") return null;
      const pauses = normalizePauses(record.pauses);
      return pauses
        ? { type: "final", text: record.text, pauses }
        : { type: "final", text: record.text };
    }
    case "error":
      return { type: "error", code: normalizeDictationErrorCode(record.code) };
    case "stopped":
      return typeof record.sessionId === "string" && record.sessionId.length > 0
        ? { type: "stopped", sessionId: record.sessionId }
        : null;
    default:
      return null;
  }
}

/** Normalizes a native resource progress payload into a trustworthy fraction or waiting null. */
export function normalizeDictationResourceProgress(raw: unknown): DictationResourceProgress | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.type !== "progress") return null;
  const fraction = record.fraction;
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) {
    return { fraction: null };
  }
  return { fraction: Math.min(1, Math.max(0, fraction)) };
}
