// @vitest-environment jsdom
/**
 * @file use-settings-local-data.test.ts
 * @description 关闭态「清理本地 AI 数据」摘要与顺序清理流程测试。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  STANDARD_LOCAL_MODEL_ID,
  type AiLocalModelSettings,
} from "@md-editor/ai";
import { buildLocalAiDataSummary } from "../../../src/app/ai/local-ai-data-summary";
import { toLocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";
import type { LocalAiModelCommandStatus } from "../../../src/app/ai/local-ai-model";

const calls = vi.hoisted(() => [] as string[]);

const deleteModel = vi.hoisted(() =>
  vi.fn(async (modelId: string) => ({
    modelId,
    displayName: modelId,
    description: "",
    tier: "standard",
    isRecommended: true,
    isAvailableTier: true,
    version: null,
    latestVersion: null,
    hasUpdate: false,
    status: "not-downloaded",
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
    path: null,
    enabled: false,
  })),
);
const loadStyleProfile = vi.hoisted(() =>
  vi.fn(async () => {
    calls.push("loadProfile");
    return {
      version: 1,
      workspaces: [],
      global: { rules: [], roundCount: 0 },
      custom: [],
      aiSegments: {},
    };
  }),
);
const clearStyleProfile = vi.hoisted(() =>
  vi.fn(async () => {
    calls.push("clearProfile");
  }),
);
const clearPendingEditFeedback = vi.hoisted(() =>
  vi.fn(() => {
    calls.push("clearFeedback");
  }),
);
const setProfile = vi.hoisted(() =>
  vi.fn((profile: unknown) => {
    calls.push(`setProfile:${profile === null ? "null" : "value"}`);
  }),
);

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../../src/app/ai/local-ai-model", () => ({
  deleteLocalAiModel: deleteModel,
}));
vi.mock("../../../src/app/ai/style-learning/style-learning-host", () => ({
  loadStyleProfile,
  clearStyleProfile,
}));
vi.mock("../../../src/app/ai/style-learning/edit-feedback-buffer", () => ({
  clearPendingEditFeedback,
}));
vi.mock("../../../src/app/ai/style-learning/style-learning-store", () => ({
  useStyleLearningStore: { getState: () => ({ setProfile }) },
}));

import { useSettingsLocalData } from "../../../src/app/controller/useSettingsLocalData";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const modelStatus = (
  modelId: string,
  status: "available" | "not-downloaded",
): LocalAiModelCommandStatus => ({
  modelId,
  displayName: modelId,
  description: "",
  tier: "standard",
  isRecommended: false,
  isAvailableTier: true,
  version: status === "available" ? "v1.0.0" : null,
  latestVersion: null,
  hasUpdate: false,
  status,
  downloadedBytes: status === "available" ? 2048 : 0,
  totalBytes: status === "available" ? 2048 : 0,
  error: null,
  path: status === "available" ? `/tmp/${modelId}.gguf` : null,
  enabled: false,
});

const disabledDraft: AiLocalModelSettings = {
  ...DEFAULT_AI_SETTINGS.localModel,
  enabled: false,
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  calls.length = 0;
  deleteModel.mockClear();
  clearStyleProfile.mockClear();
  clearPendingEditFeedback.mockClear();
  setProfile.mockClear();
  loadStyleProfile.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("buildLocalAiDataSummary", () => {
  it("computes installed runtime + downloaded model bytes and profile-only flags", () => {
    const summary = buildLocalAiDataSummary({
      runtimeStatus: toLocalAiRuntimeStatus({
        status: "installed",
        installedVersion: "r1",
        installedSizeBytes: 1000,
      }),
      modelStatuses: {
        [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
      },
      draftLocalModel: disabledDraft,
      hasProfile: true,
    });
    expect(summary).toMatchObject({
      hasData: true,
      hasKnownSize: true,
      sizeBytes: 3048,
      runtimeInstalled: true,
      downloadedModelIds: [STANDARD_LOCAL_MODEL_ID],
      hasProfile: true,
    });

    const profileOnly = buildLocalAiDataSummary({
      runtimeStatus: null,
      modelStatuses: {},
      draftLocalModel: disabledDraft,
      hasProfile: true,
    });
    expect(profileOnly).toMatchObject({
      hasData: true,
      hasKnownSize: false,
      sizeBytes: 0,
      hasProfile: true,
    });
  });
});

describe("useSettingsLocalData", () => {
  it("clears runtime, downloaded models, pending feedback and profile sequentially", async () => {
    const deleteRuntimeSilent = vi.fn(async () => {
      calls.push("deleteRuntime");
    });
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: toLocalAiRuntimeStatus({
          status: "installed",
          installedVersion: "r1",
          installedSizeBytes: 1000,
        }),
        allModelStatuses: {
          [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
        },
        draftLocalModel: disabledDraft,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.summary).toMatchObject({ hasData: true, sizeBytes: 3048 });

    await act(async () => {
      await latest.clearLocalData();
    });
    expect(calls.slice(0, 4)).toEqual([
      "loadProfile",
      "deleteRuntime",
      "clearFeedback",
      "clearProfile",
    ]);
    expect(deleteModel).toHaveBeenCalledWith(STANDARD_LOCAL_MODEL_ID);
    expect(applyLocalModelStatus).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: STANDARD_LOCAL_MODEL_ID, status: "not-downloaded" }),
    );
    expect(setProfile).toHaveBeenCalledWith(null);
    expect(latest.summary.hasProfile).toBe(false);
    expect(showToast).toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenCalledWith(null);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
