/**
 * @file local-ai-runtime-state.ts
 * @description
 * 本地推理运行时按需组件的纯状态契约：状态归一化、结构化错误码解析与错误状态投影。
 * 错误识别只读取 `code` 字段，不对错误文案做字符串匹配。
 */

export const LOCAL_AI_RUNTIME_PROGRESS_EVENT = "local-ai-runtime-progress";

export type LocalAiRuntimeStatusKind =
  "not-installed" | "downloading" | "installed" | "update-available" | "incompatible" | "error";

export interface LocalAiRuntimeStatus {
  readonly platform: string;
  readonly status: LocalAiRuntimeStatusKind;
  readonly installedVersion: string | null;
  readonly latestVersion: string | null;
  readonly hasUpdate: boolean;
  readonly archiveSizeBytes: number;
  readonly downloadedBytes: number;
  readonly installedSizeBytes: number;
  readonly cliContractVersion: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

/** 表示运行时本身不可用、需要用户前往设置页安装/修复的错误码。 */
export const LOCAL_AI_RUNTIME_UNAVAILABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  "local-ai-runtime-missing",
  "local-ai-runtime-incompatible",
  "local-ai-runtime-corrupt",
  "local-ai-runtime-unsupported-platform",
]);

const STATUS_KINDS: ReadonlySet<string> = new Set([
  "not-installed",
  "downloading",
  "installed",
  "update-available",
  "incompatible",
  "error",
]);

export function createDefaultLocalAiRuntimeStatus(): LocalAiRuntimeStatus {
  return {
    platform: "unknown",
    status: "not-installed",
    installedVersion: null,
    latestVersion: null,
    hasUpdate: false,
    archiveSizeBytes: 0,
    downloadedBytes: 0,
    installedSizeBytes: 0,
    cliContractVersion: null,
    errorCode: null,
    errorMessage: null,
  };
}

export function toLocalAiRuntimeStatus(
  input: Partial<LocalAiRuntimeStatus> | null | undefined,
): LocalAiRuntimeStatus {
  const defaults = createDefaultLocalAiRuntimeStatus();
  const status =
    typeof input?.status === "string" && STATUS_KINDS.has(input.status)
      ? (input.status as LocalAiRuntimeStatusKind)
      : defaults.status;
  return {
    platform: normalizeString(input?.platform, defaults.platform),
    status,
    installedVersion: normalizeNullableString(input?.installedVersion),
    latestVersion: normalizeNullableString(input?.latestVersion),
    hasUpdate: Boolean(input?.hasUpdate),
    archiveSizeBytes: normalizeNonNegativeInteger(input?.archiveSizeBytes),
    downloadedBytes: normalizeNonNegativeInteger(input?.downloadedBytes),
    installedSizeBytes: normalizeNonNegativeInteger(input?.installedSizeBytes),
    cliContractVersion:
      typeof input?.cliContractVersion === "number" && Number.isFinite(input.cliContractVersion)
        ? input.cliContractVersion
        : null,
    errorCode: normalizeNullableString(input?.errorCode),
    errorMessage: normalizeNullableString(input?.errorMessage),
  };
}

export function isLocalAiRuntimeReady(status: LocalAiRuntimeStatus | null | undefined): boolean {
  return status?.status === "installed" || status?.status === "update-available";
}

export function getLocalAiErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && code.trim()) {
    return code.trim();
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && cause !== error) {
    return getLocalAiErrorCode(cause);
  }
  return null;
}

export function isLocalAiRuntimeUnavailableCode(code: string | null | undefined): boolean {
  return typeof code === "string" && LOCAL_AI_RUNTIME_UNAVAILABLE_ERROR_CODES.has(code);
}

export function isLocalAiRuntimeUnavailableError(error: unknown): boolean {
  return isLocalAiRuntimeUnavailableCode(getLocalAiErrorCode(error));
}

/** 结构化运行时错误码对应的 i18n 文案键；未知错误码返回 null，由调用方回退到后端文案。 */
export function localAiRuntimeErrorTranslationKey(code: string | null | undefined): string | null {
  switch (code) {
    case "local-ai-runtime-missing":
      return "settings.ai.localRuntime.errorMissing";
    case "local-ai-runtime-incompatible":
    case "local-ai-runtime-unsupported-platform":
      return "settings.ai.localRuntime.errorIncompatible";
    case "local-ai-runtime-corrupt":
      return "settings.ai.localRuntime.errorCorrupt";
    default:
      return null;
  }
}

export function formatLocalAiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }
  return fallback;
}

/** 把命令失败投影为卡片的错误/不兼容状态，保留已安装版本信息。 */
export function buildLocalAiRuntimeErrorStatus(
  previous: LocalAiRuntimeStatus | null,
  error: unknown,
): LocalAiRuntimeStatus {
  const base = previous ?? createDefaultLocalAiRuntimeStatus();
  const code = getLocalAiErrorCode(error);
  const status: LocalAiRuntimeStatusKind =
    code === "local-ai-runtime-incompatible" || code === "local-ai-runtime-unsupported-platform"
      ? "incompatible"
      : "error";
  return {
    ...base,
    status,
    downloadedBytes: 0,
    errorCode: code,
    errorMessage: formatLocalAiErrorMessage(error, base.errorMessage ?? "本地推理运行时操作失败。"),
  };
}

/**
 * 把未知本地推理请求错误投影为用户可读提示与可选结构化错误码。
 * 风格学习在共享包内按同一组 error.code 静默跳过。
 */
export function localAiRuntimeErrorNotice(
  error: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
  fallback: string,
): { readonly message: string; readonly runtimeUnavailable: boolean } {
  const code = getLocalAiErrorCode(error);
  const key = localAiRuntimeErrorTranslationKey(code);
  if (key) {
    return { message: t(key), runtimeUnavailable: true };
  }
  return { message: formatLocalAiErrorMessage(error, fallback), runtimeUnavailable: false };
}

function normalizeString(input: unknown, fallback: string): string {
  const value = typeof input === "string" ? input.trim() : "";
  return value || fallback;
}

function normalizeNullableString(input: unknown): string | null {
  const value = typeof input === "string" ? input.trim() : "";
  return value || null;
}

function normalizeNonNegativeInteger(input: unknown): number {
  return typeof input === "number" && Number.isFinite(input) && input > 0 ? Math.floor(input) : 0;
}
