/**
 * `settings.ai` 域文案（en）。
 *
 * 四语言 locale 文件已接近体量硬阈值（单文件 >1200 行即 `lint:structure` 失败），
 * 因此 AI 设置这一整域文案拆到独立模块，由 `locales/en.ts` 以 spread 合回
 * `settings.ai`。键集合、字面量类型与 `TranslationSchema` 推断完全不变，
 * 新增文案请直接改本文件。
 */
export const settingsAiEn = {
  title: "AI Settings",
  desc: "Configure AI services and features. API keys are saved in local settings.",
  enable: "Enable AI Assistant",
  provider: "Provider",
  protocol: "Protocol",
  protocolOpenAi: "OpenAI Protocol (ChatGPT / Compatible)",
  protocolAnthropic: "Anthropic Protocol (Claude)",
  protocolGoogle: "Google Protocol (Gemini)",
  protocolLocal: "Local Model (Offline)",
  presets: "Quick Presets",
  testConnection: "Test Connection",
  testingConnection: "Testing...",
  customBaseUrlHint:
    "Supports custom Base URL to connect DeepSeek, Ollama, proxy gateways, or local services",
  providerOpenAi: "OpenAI-compatible",
  providerDeepSeek: "DeepSeek",
  providerLocal: "Local Model",
  baseUrl: "Endpoint",
  model: "Model",
  apiKey: "API Key",
  apiKeyPlaceholder: "sk-...",
  featureEditing: "Grammar & Punctuation Fix",
  featureContinuation: "AI Continuation",
  featureBackgroundProcessing: "Background AI suggestions and document context",
  backgroundProcessingDesc:
    "When enabled, suggestions and document context are generated automatically. A remote service may receive some or all of the current document. Turning this off does not affect manual grammar fixes or continuation.",
  localModelTitle: "Local Model Management",
  localModelDesc: "Run models directly on your machine without internet or API keys.",
  downloadModel: "Download Model",
  deleteModel: "Delete Model",
  modelDownloaded: "Downloaded & Ready",
  modelNotDownloaded: "Not Downloaded",
  modelDownloading: "Downloading {{progress}}%",
  hardwareSpecs: "Optimized for your hardware specifications",
  recommendedBadge: "★Recommended",
  recommendedTier: "⚡️ Recommended: {{tier}}",
  comingSoon: "Coming Soon",
  hasUpdate: "Update Available",
  newVersion: "New version {{version}}",
  enabled: "On",
  disabled: "Off",
  modelActive: "✓ Active",
  modelReady: "Ready",
  memoryRequirement: "{{gb}}GB+ RAM",
  privacyNotice:
    "Local models run entirely on your device. Your notes are never uploaded to the cloud. Works completely offline once downloaded.",
  retryDownload: "Retry Download",
  updateModel: "Update Model",
  updatingModel: "Updating model...",
  cancelUpdate: "Cancel Update",
  cancelDownload: "Cancel Download",
  verifying: "Verifying...",
  verifyingUpdate: "Verifying update...",
  checkingUpdates: "Checking...",
  checkUpdates: "Check Updates",
  enginesTitle: "AI Engines",
  enginesDesc:
    "Enable cloud or local engines as needed; writing and offline analysis are routed automatically.",
  cloudTitle: "Cloud AI",
  cloudDesc:
    "Inline continuation, grammar, and phrasing fixes across custom or standard endpoints.",
  localTitle: "Local AI",
  localDesc:
    "Offline writing profile and document distillation; also handles writing assistance when used alone.",
  localFirstInstallHint:
    "Enabling for the first time downloads the local inference runtime automatically",
  capabilitiesTitle: "Writing Capabilities",
  hybridModeNotice:
    "Hybrid mode: cloud handles continuation and grammar; local handles writing profile and distillation.",
  localPrivacyNotice:
    "Local inference and document distillation run completely offline on this device.",
  modelSelectHeader: "Select Model",
  modelInUse: "Active",
  modelSwitch: "Switch",
  runtimeReadyInline: "Local runtime {{version}} · Ready",
  runtimeAutoDownloading: "Downloading local inference runtime…",
  runtimeManage: "Manage",
  localDataSaved: "Local runtime or model data stored on disk ({{size}})",
  localDataSavedUnknownSize: "Local runtime, model, or writing profile data stored on disk",
  clearLocalData: "Clear Local Data",
  clearLocalDataConfirmTitle: "Clear local AI data?",
  clearLocalDataConfirmDesc:
    "This removes downloaded local runtime binaries, model files, and your local writing profile ({{size}}). You can download them again anytime.",
  clearLocalDataConfirmDescUnknown:
    "This removes downloaded local runtime binaries, model files, and your local writing profile. You can download them again anytime.",
  clearLocalDataConfirmAction: "Clear Data",
  clearLocalDataDone: "Local AI data cleared",
  styleEntryTitle: "Writing Style",
  styleSummary: "Learned from {{samples}} docs · {{rules}} active preferences",
  manageStyle: "Manage",
  featureAutoSuggest: "Auto Suggestions on Pause",
  autoSuggestHybridDesc:
    "Automatically request cloud suggestions on typing pause (local distillation runs automatically).",
  autoSuggestCloudDesc:
    "Automatically request cloud suggestions and document context distillation on typing pause.",
  autoSuggestLocalDesc:
    "Automatically generate suggestions locally on typing pause, completely offline.",
  destinationChangeTitle: "Send background requests to cloud?",
  destinationChangeDesc:
    "After saving, automatic suggestions or document distillation will be sent to {{origin}}. You can pause background suggestions if you prefer manual triggers only.",
  destinationChangeAllow: "Allow & Save",
  destinationChangePause: "Pause Auto & Save",
} as const;
