/**
 * @fileoverview Immutable view state for the dictation controller.
 *
 * The controller owns the session lifecycle; this module only describes what the
 * UI may observe and how a patch is merged without producing redundant renders.
 */
import type {
  DictationErrorCode,
  DictationFailureCode,
  DictationLocale,
  DictationPermissionStatus,
  DictationPhase,
  SelectionClientRect,
} from "./types.ts";

export interface DictationViewState {
  readonly phase: DictationPhase;
  readonly permissionStatus: DictationPermissionStatus;
  readonly permissionErrorCode: DictationErrorCode | null;
  /** Transient feedback after an explicit successful authorization/enable. */
  readonly permissionNotice: "ready" | null;
  /**
   * True once this session asked the system for access. Denied/required states
   * before that point are informational, not a retry prompt.
   */
  readonly permissionRequested: boolean;
  readonly locale: DictationLocale;
  readonly localePreference: DictationLocale | null;
  readonly enabled: boolean;
  /** An explicit enable request is waiting for the system permission result. */
  readonly enablePending: boolean;
  readonly hintDismissed: boolean;
  readonly partial: string;
  readonly level: number;
  readonly errorCode: DictationFailureCode | null;
  readonly caretRect: SelectionClientRect | null;
}

export interface InitialDictationStateInput {
  readonly locale: DictationLocale;
  readonly localePreference: DictationLocale | null;
  readonly enabled: boolean;
  readonly hintDismissed: boolean;
}

export function createInitialDictationState(input: InitialDictationStateInput): DictationViewState {
  return Object.freeze({
    phase: "idle",
    permissionStatus: "unknown",
    permissionErrorCode: null,
    permissionNotice: null,
    permissionRequested: false,
    locale: input.locale,
    localePreference: input.localePreference,
    enabled: input.enabled,
    enablePending: false,
    hintDismissed: input.hintDismissed,
    partial: "",
    level: 0,
    errorCode: null,
    caretRect: null,
  });
}

/**
 * Merge a patch and report whether anything observable changed.
 *
 * Level updates arrive many times per second; skipping identical states keeps
 * React subscribers (title bar, preview) from re-rendering on no-op patches.
 */
export function mergeDictationState(
  previous: DictationViewState,
  patch: Partial<DictationViewState>,
): { readonly state: DictationViewState; readonly changed: boolean } {
  const next = Object.freeze({ ...previous, ...patch });
  const changed =
    next.phase !== previous.phase ||
    next.permissionStatus !== previous.permissionStatus ||
    next.permissionErrorCode !== previous.permissionErrorCode ||
    next.permissionNotice !== previous.permissionNotice ||
    next.permissionRequested !== previous.permissionRequested ||
    next.locale !== previous.locale ||
    next.localePreference !== previous.localePreference ||
    next.enabled !== previous.enabled ||
    next.enablePending !== previous.enablePending ||
    next.hintDismissed !== previous.hintDismissed ||
    next.partial !== previous.partial ||
    next.level !== previous.level ||
    next.errorCode !== previous.errorCode ||
    next.caretRect !== previous.caretRect;
  return { state: next, changed };
}

/** Only these fields affect the permission block; used by selector equality. */
export type DictationPermissionSlice = Pick<
  DictationViewState,
  | "permissionStatus"
  | "permissionErrorCode"
  | "enabled"
  | "enablePending"
  | "permissionNotice"
  | "permissionRequested"
>;

export function isSamePermissionSlice(
  a: DictationPermissionSlice,
  b: DictationPermissionSlice,
): boolean {
  return (
    a.permissionStatus === b.permissionStatus &&
    a.permissionErrorCode === b.permissionErrorCode &&
    a.enabled === b.enabled &&
    a.enablePending === b.enablePending &&
    a.permissionNotice === b.permissionNotice &&
    a.permissionRequested === b.permissionRequested
  );
}
