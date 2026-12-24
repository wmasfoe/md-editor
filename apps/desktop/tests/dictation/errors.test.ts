import { describe, expect, it } from "vitest";
import {
  normalizeDictationErrorCode,
  normalizeDictationEvent,
  normalizeDictationPrepareStatus,
  normalizeDictationResourceProgress,
} from "../../src/dictation/errors";

describe("dictation payload normalization", () => {
  it("accepts known prepare statuses and degrades unknown values to unavailable", () => {
    expect(normalizeDictationPrepareStatus("ready")).toBe("ready");
    expect(normalizeDictationPrepareStatus("speechDenied")).toBe("speechDenied");
    for (const status of [
      "localeUnsupported",
      "resourcesRequired",
      "backendUnavailable",
      "noAudioDevice",
      "transientFailure",
    ]) {
      expect(normalizeDictationPrepareStatus(status)).toBe(status);
    }
    expect(normalizeDictationPrepareStatus("banana")).toBe("unavailable");
    expect(normalizeDictationPrepareStatus(null)).toBe("unavailable");
  });

  it("normalizes native error strings, Error messages and unknown errors", () => {
    expect(normalizeDictationErrorCode("busy")).toBe("busy");
    expect(normalizeDictationErrorCode(" noSpeech ")).toBe("noSpeech");
    expect(normalizeDictationErrorCode(new Error("timeout"))).toBe("timeout");
    expect(normalizeDictationErrorCode({ message: "microphoneDenied" })).toBe("microphoneDenied");
    expect(normalizeDictationErrorCode("resourceDownloadFailed")).toBe("resourceDownloadFailed");
    expect(normalizeDictationErrorCode("internal failure detail")).toBe("failed");
    expect(normalizeDictationErrorCode(undefined)).toBe("failed");
  });

  it("normalizes determinate progress and treats missing/NaN fractions as indeterminate", () => {
    expect(normalizeDictationResourceProgress({ type: "progress", fraction: 0.42 })).toEqual({
      fraction: 0.42,
    });
    expect(normalizeDictationResourceProgress({ type: "progress", fraction: 1.5 })).toEqual({
      fraction: 1,
    });
    expect(normalizeDictationResourceProgress({ type: "progress", fraction: -0.2 })).toEqual({
      fraction: 0,
    });
    expect(normalizeDictationResourceProgress({ type: "progress" })).toEqual({ fraction: null });
    expect(normalizeDictationResourceProgress({ type: "progress", fraction: Number.NaN })).toEqual({
      fraction: null,
    });
    expect(normalizeDictationResourceProgress({ type: "other" })).toBeNull();
    expect(normalizeDictationResourceProgress(null)).toBeNull();
  });

  it("narrows events and clamps levels", () => {
    expect(normalizeDictationEvent({ type: "listening" })).toEqual({ type: "listening" });
    expect(normalizeDictationEvent({ type: "level", level: 2 })).toEqual({
      type: "level",
      level: 1,
    });
    expect(normalizeDictationEvent({ type: "level", level: -1 })).toEqual({
      type: "level",
      level: 0,
    });
    expect(normalizeDictationEvent({ type: "level", level: "loud" })).toBeNull();
    expect(normalizeDictationEvent({ type: "partial", text: "你好" })).toEqual({
      type: "partial",
      text: "你好",
    });
    expect(normalizeDictationEvent({ type: "partial", text: 1 })).toBeNull();
    expect(normalizeDictationEvent({ type: "other" })).toBeNull();
    expect(normalizeDictationEvent(null)).toBeNull();
  });

  it("keeps only finite positive pauses and maps unknown error codes to failed", () => {
    expect(
      normalizeDictationEvent({
        type: "final",
        text: "hello",
        pauses: [
          { offset: 2, ms: 400 },
          { offset: -1, ms: 400 },
          { offset: 3, ms: 0 },
          { offset: "x", ms: 200 },
          null,
        ],
      }),
    ).toEqual({ type: "final", text: "hello", pauses: [{ offset: 2, ms: 400 }] });
    expect(normalizeDictationEvent({ type: "final", text: "" })).toEqual({
      type: "final",
      text: "",
    });
    expect(normalizeDictationEvent({ type: "final", text: 42 })).toBeNull();
    expect(normalizeDictationEvent({ type: "error", code: "secret detail" })).toEqual({
      type: "error",
      code: "failed",
    });
    expect(normalizeDictationEvent({ type: "stopped", sessionId: "session-1" })).toEqual({
      type: "stopped",
      sessionId: "session-1",
    });
    expect(normalizeDictationEvent({ type: "stopped", sessionId: "" })).toBeNull();
    expect(normalizeDictationEvent({ type: "stopped" })).toBeNull();
  });
});
