import type { AppSettings } from "../settings/app-settings";

export function loadDesktopAiService() {
  return import("./desktop-ai-service");
}

export function loadAutomaticAiModules() {
  // The editor keeps only resolved modules, so a rejected load cannot poison the next attempt.
  return Promise.all([
    loadDesktopAiService(),
    import("@md-editor/ai"),
    import("./style-learning/style-profile-request"),
  ]);
}

export function aiRequestConfigKey(ai: AppSettings["ai"] | undefined) {
  if (!ai) return "";
  const { enabled, modelId, status, version } = ai.localModel;
  return JSON.stringify([
    ai.cloudEnabled,
    ai.provider,
    ai.endpoints,
    ai.features,
    enabled,
    modelId,
    status,
    version,
    ai.styleLearning.enabled,
    ai.styleLearning.autoRelink,
  ]);
}

export function aiConsentKey(ai: AppSettings["ai"] | undefined) {
  const consent = ai?.styleLearning.cloudConsent ?? null;
  return consent && JSON.stringify([consent.provider, consent.origin, consent.grantedAt]);
}
