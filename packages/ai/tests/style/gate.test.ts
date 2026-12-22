import { describe, expect, it } from "vitest";

import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_STYLE_LEARNING_SETTINGS,
  LITE_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  normalizeAiSettings,
  normalizeStyleLearningSettings,
  type AiSettings,
  type AiStyleLearningSettings,
} from "../../src/index.ts";
import {
  evaluateStyleGate,
  gateStyleProfile,
  mergeStyleProfile,
  styleCloudScope,
} from "../../src/style/index.ts";
import { activeRule } from "./fixtures.ts";

const profile = mergeStyleProfile({ workspace: [activeRule("termScript", "keep-english")] });
const enabled: AiStyleLearningSettings = { ...DEFAULT_STYLE_LEARNING_SETTINGS, enabled: true };

function local(modelId: string): AiSettings {
  return {
    ...DEFAULT_AI_SETTINGS,
    cloudEnabled: false,
    provider: "openai",
    localModel: {
      ...DEFAULT_AI_SETTINGS.localModel,
      enabled: true,
      modelId,
      status: "available",
    },
  };
}

/** 仅云端写作，但本地模型已开启（画像学习的必要前提） */
const cloud: AiSettings = {
  ...DEFAULT_AI_SETTINGS,
  cloudEnabled: true,
  provider: "openai",
  endpoints: {
    ...DEFAULT_AI_SETTINGS.endpoints,
    openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "k" },
  },
  localModel: {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: true,
    status: "available",
  },
};

describe("style profile gate", () => {
  it("U-GT-1: disabled style learning never attaches a profile", () => {
    expect(
      evaluateStyleGate(local(STANDARD_LOCAL_MODEL_ID), DEFAULT_STYLE_LEARNING_SETTINGS, profile),
    ).toEqual({
      allowed: false,
      reason: "disabled",
    });
    expect(evaluateStyleGate(local(STANDARD_LOCAL_MODEL_ID), enabled, { rules: [] })).toMatchObject(
      {
        reason: "empty",
      },
    );
  });

  it("U-GT-2: Lite never uses the profile; Standard does", () => {
    expect(gateStyleProfile(local(LITE_LOCAL_MODEL_ID), enabled, profile)).toBeUndefined();
    expect(evaluateStyleGate(local(LITE_LOCAL_MODEL_ID), enabled, profile)).toMatchObject({
      reason: "lite-model",
    });
    expect(gateStyleProfile(local(STANDARD_LOCAL_MODEL_ID), enabled, profile)).toBe(profile);
  });

  it("U-GT-3: cloud requires consent bound to provider and origin; revoking removes it", () => {
    expect(evaluateStyleGate(cloud, enabled, profile)).toMatchObject({
      reason: "cloud-consent-required",
    });
    const scope = styleCloudScope(cloud);
    expect(scope).toEqual({ provider: "openai", origin: "https://api.openai.com" });
    const consented = { ...enabled, cloudConsent: { ...scope, grantedAt: "2026-11-09T00:00:00Z" } };
    expect(gateStyleProfile(cloud, consented, profile)).toBe(profile);

    const otherEndpoint: AiSettings = {
      ...cloud,
      endpoints: {
        ...cloud.endpoints,
        openai: { ...cloud.endpoints.openai, baseUrl: "https://api.deepseek.com" },
      },
    };
    expect(gateStyleProfile(otherEndpoint, consented, profile)).toBeUndefined();
    expect(
      gateStyleProfile({ ...cloud, provider: "anthropic" }, consented, profile),
    ).toBeUndefined();
    expect(gateStyleProfile(cloud, { ...consented, cloudConsent: null }, profile)).toBeUndefined();
  });

  it("画像强依赖本地开启：纯云端即使残留旧 cloudConsent 也一律禁止附带", () => {
    const scope = styleCloudScope(cloud);
    const consented = { ...enabled, cloudConsent: { ...scope, grantedAt: "t" } };
    const cloudOnly: AiSettings = {
      ...cloud,
      localModel: { ...cloud.localModel, enabled: false },
    };
    expect(evaluateStyleGate(cloudOnly, consented, profile)).toEqual({
      allowed: false,
      reason: "disabled",
    });
    expect(gateStyleProfile(cloudOnly, consented, profile, "cloud")).toBeUndefined();
  });

  it("显式 target 参数按执行端分别校验授权与能力矩阵", () => {
    const scope = styleCloudScope(cloud);
    const consented = { ...enabled, cloudConsent: { ...scope, grantedAt: "t" } };
    // 双开设置：本地 Standard 支持 style-analysis，云端需要授权
    const dual: AiSettings = { ...cloud, localModel: { ...cloud.localModel, enabled: true } };
    expect(gateStyleProfile(dual, enabled, profile, "local")).toBe(profile);
    expect(gateStyleProfile(dual, enabled, profile, "cloud")).toBeUndefined();
    expect(gateStyleProfile(dual, consented, profile, "cloud")).toBe(profile);

    const dualLite: AiSettings = {
      ...dual,
      localModel: { ...dual.localModel, modelId: LITE_LOCAL_MODEL_ID },
    };
    expect(evaluateStyleGate(dualLite, enabled, profile, "local")).toEqual({
      allowed: false,
      reason: "lite-model",
    });
    // Lite 仍可通过已授权云端携带画像（本地模型已开启）
    expect(gateStyleProfile(dualLite, consented, profile, "cloud")).toBe(profile);
  });

  it("U-SET-1: normalizes missing or malformed settings to off", () => {
    expect(normalizeAiSettings({}).styleLearning).toEqual(DEFAULT_STYLE_LEARNING_SETTINGS);
    expect(normalizeAiSettings({ provider: "openai" }).styleLearning.enabled).toBe(false);
    expect(normalizeStyleLearningSettings(undefined)).toEqual(DEFAULT_STYLE_LEARNING_SETTINGS);
    expect(
      normalizeStyleLearningSettings({
        enabled: "yes",
        autoRelink: 1,
        cloudConsent: { provider: "openai" },
      }),
    ).toEqual(DEFAULT_STYLE_LEARNING_SETTINGS);
    expect(
      normalizeStyleLearningSettings({
        enabled: true,
        autoRelink: true,
        cloudConsent: { provider: "openai", origin: "https://api.openai.com", grantedAt: "t" },
      }),
    ).toEqual({
      enabled: true,
      autoRelink: true,
      cloudConsent: { provider: "openai", origin: "https://api.openai.com", grantedAt: "t" },
    });
  });
});
