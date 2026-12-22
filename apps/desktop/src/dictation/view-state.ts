/**
 * @fileoverview 听写浮条与预览的不可变视图状态。
 *
 * 会话生命周期归控制器所有；这里只描述界面可以观察到什么，以及补丁如何合并而
 * 不产生多余渲染。权限相关的状态刻意保持极简：权限由「设置 → 编辑器」持有，
 * 控制器只关心「当前能否启动」这一个判断。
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
  readonly locale: DictationLocale;
  /** 设置里是否已开启语音输入；关闭时正文按压完全不被拦截。 */
  readonly enabled: boolean;
  readonly partial: string;
  readonly level: number;
  readonly errorCode: DictationFailureCode | null;
  readonly caretRect: SelectionClientRect | null;
}

export interface InitialDictationStateInput {
  readonly locale: DictationLocale;
  readonly enabled: boolean;
}

export function createInitialDictationState(input: InitialDictationStateInput): DictationViewState {
  return Object.freeze({
    phase: "idle",
    permissionStatus: "unknown",
    permissionErrorCode: null,
    locale: input.locale,
    enabled: input.enabled,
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
 * React subscribers (preview) from re-rendering on no-op patches.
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
    next.locale !== previous.locale ||
    next.enabled !== previous.enabled ||
    next.partial !== previous.partial ||
    next.level !== previous.level ||
    next.errorCode !== previous.errorCode ||
    next.caretRect !== previous.caretRect;
  return { state: next, changed };
}
