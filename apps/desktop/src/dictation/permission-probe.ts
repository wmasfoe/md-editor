/**
 * @fileoverview Permission probe adapter.
 *
 * `dictation_prepare` never starts a recording; this module only normalizes its
 * result and converts rejections into the shared status/error vocabulary, so the
 * controller never branches on raw native payloads.
 */
import {
  isDictationPrepareStatus,
  normalizeDictationErrorCode,
  normalizeDictationPrepareStatus,
} from "./errors.ts";
import type {
  DictationBridge,
  DictationErrorCode,
  DictationFailureCode,
  DictationLocale,
  DictationPermissionStatus,
  DictationPrepareStatus,
} from "./types.ts";

export interface DictationPrepareResult {
  readonly status: DictationPrepareStatus;
  /** Non-null only when the bridge failed in a way outside the shared status set. */
  readonly failureCode: DictationErrorCode | null;
}

export async function probeDictationPermission(
  bridge: DictationBridge,
  input: { readonly locale: DictationLocale; readonly requestAccess: boolean },
): Promise<DictationPrepareResult> {
  let promise: Promise<DictationPrepareStatus>;
  try {
    promise = Promise.resolve(bridge.prepare(input));
  } catch (error) {
    promise = Promise.reject(error);
  }
  try {
    return { status: normalizeDictationPrepareStatus(await promise), failureCode: null };
  } catch (error) {
    const code = normalizeDictationErrorCode(error);
    // A rejection carrying a known status keeps its precise meaning; anything
    // else is reported as unavailable with the original code for diagnostics.
    return isDictationPrepareStatus(code)
      ? { status: code, failureCode: null }
      : { status: "unavailable", failureCode: code };
  }
}

/** UI-facing failure code for a body hold while permission is not ready. */
export function permissionDisplayCode(
  permissionStatus: DictationPermissionStatus,
  permissionErrorCode: DictationErrorCode | null,
): DictationFailureCode {
  if (permissionStatus === "failed") return permissionErrorCode ?? "failed";
  if (isDictationPrepareStatus(permissionStatus) && permissionStatus !== "ready") {
    return permissionStatus;
  }
  return "blocked";
}
