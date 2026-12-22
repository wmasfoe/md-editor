/**
 * @file local-ai-model-status.test.ts
 * @description 全量模型状态读取失败必须向上抛出，不能用仅含默认模型的列表静默兜底。
 */
import { describe, expect, it, vi } from "vitest";
import { STANDARD_LOCAL_MODEL_ID } from "@md-editor/ai";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke }));

import { readAllLocalAiModelsStatus } from "../../../src/app/ai/local-ai-model";

describe("readAllLocalAiModelsStatus", () => {
  it("propagates a full-model refresh failure instead of returning only the default model", async () => {
    invoke.mockReset();
    invoke.mockRejectedValueOnce(new Error("磁盘状态读取失败")).mockResolvedValueOnce({
      modelId: STANDARD_LOCAL_MODEL_ID,
      status: "not-downloaded",
    });
    await expect(readAllLocalAiModelsStatus()).rejects.toThrow("磁盘状态读取失败");
    // 旧兜底路径会再调用 get_local_ai_model_status 返回默认模型；失败后不得回退。
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
