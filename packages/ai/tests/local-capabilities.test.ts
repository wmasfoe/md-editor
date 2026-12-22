import { describe, expect, it } from "vitest";
import {
  defaultLocalModelCapabilityResolver,
  LITE_LOCAL_MODEL_ID,
  PRO_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  localModelSupportsTask,
  resolveLocalModelCapabilities,
  type AiLocalModelDescriptor,
} from "../src/index.ts";

describe("local-capabilities: 本地模型能力矩阵解析", () => {
  it("内置三档模型声明规范能力集合", () => {
    expect(resolveLocalModelCapabilities(LITE_LOCAL_MODEL_ID)).toEqual([
      "editing",
      "continuation",
      "unified-edit",
    ]);
    const full = ["editing", "continuation", "unified-edit", "distill", "style-analysis"];
    expect(resolveLocalModelCapabilities(STANDARD_LOCAL_MODEL_ID)).toEqual(full);
    expect(resolveLocalModelCapabilities(PRO_LOCAL_MODEL_ID)).toEqual(full);
  });

  it("Lite 不支持 distill 与 style-analysis，并兼容 gec/completion 别名查询", () => {
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "editing")).toBe(true);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "gec")).toBe(true);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "continuation")).toBe(true);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "completion")).toBe(true);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "unified-edit")).toBe(true);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "distill")).toBe(false);
    expect(localModelSupportsTask(LITE_LOCAL_MODEL_ID, "style-analysis")).toBe(false);

    expect(localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "distill")).toBe(true);
    expect(localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "style-analysis")).toBe(true);
    expect(localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "gec")).toBe(true);
  });

  it("未知新基座默认支持完整任务集，但轻量命名模型按 Lite 能力集处理", () => {
    expect(resolveLocalModelCapabilities("future-base-v9")).toEqual([
      "editing",
      "continuation",
      "unified-edit",
      "distill",
      "style-analysis",
    ]);
    expect(localModelSupportsTask("future-base-v9", "distill")).toBe(true);
    expect(localModelSupportsTask("future-base-v9", "style-analysis")).toBe(true);

    expect(resolveLocalModelCapabilities("md-editor-writer-lite-next")).toEqual([
      "editing",
      "continuation",
      "unified-edit",
    ]);
    expect(localModelSupportsTask("md-editor-writer-lite-next", "distill")).toBe(false);
  });

  it("显式 catalog 声明优先于内置目录，未声明 capabilities 时回退内置判定", () => {
    const catalog: readonly AiLocalModelDescriptor[] = [
      {
        id: "custom-future-base",
        tier: "standard",
        displayName: "Custom Future Base",
        parameterSize: "4B",
        downloadSizeBytes: 1,
        recommendedMemoryGb: 8,
        description: "测试目录",
        isAvailable: true,
        capabilities: ["editing"],
      },
      {
        id: STANDARD_LOCAL_MODEL_ID,
        tier: "standard",
        displayName: "Restricted Standard",
        parameterSize: "E2B",
        downloadSizeBytes: 1,
        recommendedMemoryGb: 8,
        description: "测试覆盖",
        isAvailable: true,
        capabilities: ["editing", "continuation"],
      },
      {
        id: "catalog-without-capabilities",
        tier: "lite",
        displayName: "No caps",
        parameterSize: "1B",
        downloadSizeBytes: 1,
        recommendedMemoryGb: 4,
        description: "回退测试",
        isAvailable: true,
      },
    ];

    expect(resolveLocalModelCapabilities("custom-future-base", catalog)).toEqual(["editing"]);
    expect(localModelSupportsTask("custom-future-base", "distill", catalog)).toBe(false);
    expect(localModelSupportsTask("custom-future-base", "gec", catalog)).toBe(true);

    // catalog 覆盖内置模型能力（按更严格的能力集限制）
    expect(localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "distill", catalog)).toBe(false);
    expect(localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "editing", catalog)).toBe(true);

    // catalog 命中但未声明 capabilities -> 回退内置目录（standard 完整能力）
    expect(
      localModelSupportsTask(STANDARD_LOCAL_MODEL_ID, "distill", [
        { ...catalog[1]!, id: STANDARD_LOCAL_MODEL_ID, capabilities: undefined },
      ]),
    ).toBe(true);
    // 未知且 catalog 未声明 -> 默认完整能力
    expect(
      localModelSupportsTask("unknown-catalog-model", "distill", [
        {
          ...catalog[2]!,
          id: "unknown-catalog-model",
        },
      ]),
    ).toBe(true);
  });

  it("默认解析器单例与独立函数行为一致", () => {
    expect(
      defaultLocalModelCapabilityResolver.resolveLocalModelCapabilities(LITE_LOCAL_MODEL_ID),
    ).toEqual(["editing", "continuation", "unified-edit"]);
    expect(
      defaultLocalModelCapabilityResolver.localModelSupportsTask(LITE_LOCAL_MODEL_ID, "distill"),
    ).toBe(false);
    expect(
      defaultLocalModelCapabilityResolver.localModelSupportsTask(
        STANDARD_LOCAL_MODEL_ID,
        "style-analysis",
      ),
    ).toBe(true);
  });
});
