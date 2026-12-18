/**
 * @file local-ai-error-code.ts
 * @description
 * 读取本地推理相关错误对象链上的结构化 `code` 字段；只按错误码分支，不做文案字符串匹配。
 * 独立成极小的纯模块，避免首屏只消费错误码的调用方把整套运行时状态模块打进启动包。
 */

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
