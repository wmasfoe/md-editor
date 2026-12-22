import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GOOGLE_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  STANDARD_LOCAL_MODEL_ID,
  updateAiFeature,
  updateCloudAiEnabled,
  updateLocalAiEnabled,
  type AiSettings,
} from "@md-editor/ai";
import { resolveBackgroundDestinationChange } from "../../../src/app/settings/ai-destination-change";

function baseAi(patch: Partial<AiSettings> = {}): AiSettings {
  return {
    ...DEFAULT_AI_SETTINGS,
    cloudEnabled: false,
    features: { ...DEFAULT_AI_SETTINGS.features, backgroundProcessing: true },
    endpoints: {
      openai: {
        baseUrl: DEFAULT_OPENAI_BASE_URL,
        model: "gpt-4.1-mini",
        apiKey: "sk-test",
      },
      anthropic: {
        baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
        model: "claude-sonnet-4-5",
        apiKey: "sk-ant",
      },
      google: {
        baseUrl: DEFAULT_GOOGLE_BASE_URL,
        model: "gemini-2.5-flash",
        apiKey: "AIza",
      },
    },
    localModel: {
      ...DEFAULT_AI_SETTINGS.localModel,
      enabled: true,
      modelId: STANDARD_LOCAL_MODEL_ID,
      status: "available",
    },
    ...patch,
  };
}

describe("background destination change guard", () => {
  it("flags local-only → hybrid because pause auto suggestions move to cloud", () => {
    const previous = baseAi({ cloudEnabled: false });
    const next = updateCloudAiEnabled(previous, true);
    expect(resolveBackgroundDestinationChange(previous, next)).toEqual({
      origin: "https://api.openai.com",
    });
  });

  it("flags hybrid → cloud-only because document distillation moves to cloud", () => {
    const previous = baseAi({
      cloudEnabled: true,
      localModel: { ...baseAi().localModel, enabled: true },
    });
    const next = updateLocalAiEnabled(previous, false);
    expect(resolveBackgroundDestinationChange(previous, next)).toEqual({
      origin: "https://api.openai.com",
    });
  });

  it("flags local-only → cloud-only with the configured endpoint origin", () => {
    const previous = baseAi({ cloudEnabled: false });
    const next = {
      ...updateLocalAiEnabled(previous, false),
      cloudEnabled: true,
      provider: "anthropic" as const,
    };
    expect(resolveBackgroundDestinationChange(previous, next)?.origin).toBe(
      "https://api.anthropic.com",
    );
  });

  it("does not flag when cloud already handled automatic work", () => {
    const previous = baseAi({
      cloudEnabled: true,
      localModel: { ...baseAi().localModel, enabled: false },
    });
    const next = updateLocalAiEnabled(previous, true);
    expect(resolveBackgroundDestinationChange(previous, next)).toBeNull();
  });

  it("does not flag when saved background processing was off or next turns it off", () => {
    const off = baseAi({
      cloudEnabled: false,
      features: { ...DEFAULT_AI_SETTINGS.features, backgroundProcessing: false },
    });
    expect(resolveBackgroundDestinationChange(off, updateCloudAiEnabled(off, true))).toBeNull();
    const previous = baseAi();
    const next = updateAiFeature(
      updateCloudAiEnabled(previous, true),
      "backgroundProcessing",
      false,
    );
    expect(resolveBackgroundDestinationChange(previous, next)).toBeNull();
  });

  it("does not flag when the cloud endpoint is not configured", () => {
    const previous = baseAi({ cloudEnabled: false });
    const next: AiSettings = {
      ...updateCloudAiEnabled(previous, true),
      endpoints: {
        ...previous.endpoints,
        openai: { ...previous.endpoints.openai, apiKey: "" },
      },
    };
    expect(resolveBackgroundDestinationChange(previous, next)).toBeNull();
  });
});
