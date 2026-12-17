import { afterEach, describe, expect, it, vi } from "vitest";
import { getLocalAiErrorCode } from "../../../src/app/ai/local-ai-error-code";
import { isLocalAiRuntimeReady } from "../../../src/app/ai/local-ai-runtime-ready";
import {
  buildLocalAiRuntimeErrorStatus,
  createDefaultLocalAiRuntimeStatus,
  isLocalAiRuntimeUnavailableCode,
  isLocalAiRuntimeUnavailableError,
  localAiRuntimeErrorNotice,
  localAiRuntimeErrorTranslationKey,
  toLocalAiRuntimeStatus,
} from "../../../src/app/ai/local-ai-runtime-state";

const translateKey = (key: string) => `translated:${key}`;
const invoke = vi.hoisted(() => vi.fn());
const isTauri = vi.hoisted(() => vi.fn(() => true));
const listen = vi.hoisted(() => vi.fn(async () => () => {}));

vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

import {
  LOCAL_AI_RUNTIME_PROGRESS_EVENT,
  cancelLocalAiRuntimeDownload,
  checkLocalAiRuntimeUpdate,
  deleteLocalAiRuntime,
  downloadLocalAiRuntime,
  listenToLocalAiRuntimeProgress,
  readLocalAiRuntimeStatus,
} from "../../../src/app/ai/local-ai-runtime";

afterEach(() => {
  invoke.mockReset();
  isTauri.mockReturnValue(true);
  listen.mockClear();
});

describe("local AI runtime state contract", () => {
  it("normalizes status payloads and fills safe defaults", () => {
    const parsed = toLocalAiRuntimeStatus({
      platform: "macos-aarch64",
      status: "update-available",
      installedVersion: "llama-b9789-r1",
      latestVersion: "llama-b9789-r2",
      hasUpdate: true,
      archiveSizeBytes: 4096.9,
      downloadedBytes: -5,
      installedSizeBytes: 1024,
      cliContractVersion: 1,
      errorCode: "local-ai-runtime-missing",
      errorMessage: "缺少运行时",
    });
    expect(parsed).toEqual({
      platform: "macos-aarch64",
      status: "update-available",
      installedVersion: "llama-b9789-r1",
      latestVersion: "llama-b9789-r2",
      hasUpdate: true,
      archiveSizeBytes: 4096,
      downloadedBytes: 0,
      installedSizeBytes: 1024,
      cliContractVersion: 1,
      errorCode: "local-ai-runtime-missing",
      errorMessage: "缺少运行时",
    });
    expect(isLocalAiRuntimeReady(parsed)).toBe(true);
    expect(isLocalAiRuntimeReady(toLocalAiRuntimeStatus({ status: "not-installed" }))).toBe(false);
  });

  it("extracts structured error codes without matching message text", () => {
    const error = Object.assign(new Error("缺少本地推理运行时"), {
      code: "local-ai-runtime-missing",
    });
    expect(getLocalAiErrorCode(error)).toBe("local-ai-runtime-missing");
    expect(getLocalAiErrorCode({ code: "local-ai-runtime-corrupt", message: "x" })).toBe(
      "local-ai-runtime-corrupt",
    );
    expect(getLocalAiErrorCode(new Error("local-ai-runtime-missing"))).toBeNull();
    expect(isLocalAiRuntimeUnavailableError(error)).toBe(true);
    expect(isLocalAiRuntimeUnavailableCode("local-ai-runtime-network-error")).toBe(false);

    const status = buildLocalAiRuntimeErrorStatus(createDefaultLocalAiRuntimeStatus(), error);
    expect(status.status).toBe("error");
    expect(status.errorCode).toBe("local-ai-runtime-missing");
    expect(status.errorMessage).toContain("缺少");

    const incompatible = buildLocalAiRuntimeErrorStatus(status, {
      code: "local-ai-runtime-incompatible",
      message: "contract mismatch",
    });
    expect(incompatible.status).toBe("incompatible");
    expect(incompatible.errorCode).toBe("local-ai-runtime-incompatible");
  });

  it("maps unavailable runtime codes to localized notice keys", () => {
    expect(localAiRuntimeErrorTranslationKey("local-ai-runtime-missing")).toBe(
      "settings.ai.localRuntime.errorMissing",
    );
    expect(localAiRuntimeErrorTranslationKey("local-ai-runtime-incompatible")).toBe(
      "settings.ai.localRuntime.errorIncompatible",
    );
    expect(localAiRuntimeErrorTranslationKey("local-ai-runtime-corrupt")).toBe(
      "settings.ai.localRuntime.errorCorrupt",
    );
    expect(localAiRuntimeErrorTranslationKey("local-ai-runtime-network-error")).toBeNull();

    const notice = localAiRuntimeErrorNotice(
      Object.assign(new Error("raw"), { code: "local-ai-runtime-corrupt" }),
      translateKey,
      "fallback",
    );
    expect(notice.runtimeUnavailable).toBe(true);
    expect(notice.message).toBe("translated:settings.ai.localRuntime.errorCorrupt");
  });
});

describe("local AI runtime Tauri bridge", () => {
  it("invokes the frozen command names and normalizes responses", async () => {
    invoke.mockResolvedValueOnce({ platform: "linux-x86_64", status: "installed" });
    expect((await readLocalAiRuntimeStatus()).status).toBe("installed");
    expect(invoke).toHaveBeenLastCalledWith("get_local_ai_runtime_status");

    invoke.mockResolvedValueOnce({ status: "update-available", latestVersion: "r2" });
    expect((await checkLocalAiRuntimeUpdate()).status).toBe("update-available");
    expect(invoke).toHaveBeenLastCalledWith("check_local_ai_runtime_update");

    invoke.mockResolvedValueOnce({ status: "installed" });
    await downloadLocalAiRuntime();
    expect(invoke).toHaveBeenLastCalledWith("download_local_ai_runtime");

    invoke.mockResolvedValueOnce({ status: "not-installed" });
    await cancelLocalAiRuntimeDownload();
    expect(invoke).toHaveBeenLastCalledWith("cancel_local_ai_runtime_download");

    invoke.mockResolvedValueOnce({ status: "not-installed" });
    await deleteLocalAiRuntime();
    expect(invoke).toHaveBeenLastCalledWith("delete_local_ai_runtime");
  });

  it("listens to local-ai-runtime-progress with normalized statuses", async () => {
    const handler = vi.fn();
    const dispose = listenToLocalAiRuntimeProgress(handler);
    await Promise.resolve();
    expect(listen).toHaveBeenCalledWith(LOCAL_AI_RUNTIME_PROGRESS_EVENT, expect.any(Function));
    const listener = vi.mocked(listen).mock.calls.at(-1)?.[1] as (event: {
      payload: unknown;
    }) => void;
    listener({ payload: { status: "downloading", downloadedBytes: 10, archiveSizeBytes: 100 } });
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ status: "downloading", downloadedBytes: 10 }),
    );
    dispose?.();
  });

  it("rejects desktop-only actions in browser preview", async () => {
    isTauri.mockReturnValue(false);
    await expect(downloadLocalAiRuntime()).rejects.toThrow("Web 预览不支持下载本地推理运行时");
    await expect(cancelLocalAiRuntimeDownload()).rejects.toThrow(
      "Web 预览不支持取消本地推理运行时下载",
    );
    await expect(deleteLocalAiRuntime()).rejects.toThrow("Web 预览不支持删除本地推理运行时");
  });
});
