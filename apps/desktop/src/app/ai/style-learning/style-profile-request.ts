/**
 * @file style-profile-request.ts
 * @description
 * 为写作请求提供当前工作区的合并写作偏好，并处理云端使用写作偏好的授权。
 *
 * 画像是否真正进入 prompt 由 `AiWritingService` 内的闸门决定（开关、Lite、云端授权）；
 * 这里只负责取到画像，以及在用户手动续写时询问云端授权。自动幽灵续写从不弹窗。
 */
import { resolveTaskRoute, type AiSettings } from "@md-editor/ai";
import {
  mergeStyleProfile,
  renderStylePrefix,
  styleCloudScope,
  type MergedStyleProfile,
  type StyleProfileDocument,
} from "@md-editor/ai/style";
import { t } from "@md-editor/i18n";
import { saveAppSettings, type AppSettings } from "../../settings/app-settings";
import { useConfirmationStore } from "../../stores/confirmation-store";
import { useFileTreeStore } from "../../stores/file-tree-store";
import { findLinkedWorkspaceProfile, useStyleLearningStore } from "./style-learning-store";

/**
 * 计算某个工作区写作请求使用的合并画像（尚未经过闸门）。
 * 工作区失去关联或尚未学习时，只使用全局画像与自定义规则。
 */
export function resolveMergedStyleProfile(
  profile: StyleProfileDocument | null,
  rootPath: string | null | undefined,
  verifiedRoot: string | null,
): MergedStyleProfile | undefined {
  if (!profile) return undefined;
  // 本次会话尚未通过身份校验的工作区，只使用全局画像与自定义规则。
  const verified = Boolean(rootPath) && rootPath === verifiedRoot;
  const merged = mergeStyleProfile({
    global: profile.global.rules,
    workspace: verified ? findLinkedWorkspaceProfile(profile, rootPath)?.rules : undefined,
    custom: profile.custom,
  });
  return merged.rules.length > 0 ? merged : undefined;
}

/** 当前工作区的合并写作偏好（未经过闸门）；本地模型或风格学习关闭时返回 undefined */
export function getStyleProfileForRequest(settings: AiSettings): MergedStyleProfile | undefined {
  if (!settings.localModel.enabled || !settings.styleLearning.enabled) return undefined;
  const { profile, verifiedRoot } = useStyleLearningStore.getState();
  const rootPath = useFileTreeStore.getState().folder?.rootPath;
  return resolveMergedStyleProfile(profile, rootPath, verifiedRoot);
}

/** 当前设置下，云端请求是否需要先取得写作偏好授权 */
export function needsStyleCloudConsent(
  settings: AiSettings,
  profile: MergedStyleProfile | undefined,
): boolean {
  if (!settings.localModel.enabled || !settings.styleLearning.enabled) return false;
  if (!profile || profile.rules.length === 0) return false;
  const route = resolveTaskRoute(settings, {
    task: "unified-edit",
    trigger: "manual",
    allowLocal: true,
  });
  if (!route.ok || route.target !== "cloud") return false;
  const scope = styleCloudScope(settings);
  const consent = settings.styleLearning.cloudConsent;
  return !(consent && consent.provider === scope.provider && consent.origin === scope.origin);
}

/**
 * 手动续写前调用：需要授权时弹出确认框，列出将发送的规则文字。
 * 用户同意后保存授权并返回更新后的设置；拒绝时返回原设置（请求不会附带写作偏好）。
 */
export async function ensureStyleCloudConsent(
  appSettings: AppSettings,
  profile: MergedStyleProfile | undefined,
  canSave?: (next: AppSettings) => boolean,
): Promise<AppSettings> {
  if (!needsStyleCloudConsent(appSettings.ai, profile)) return appSettings;
  const scope = styleCloudScope(appSettings.ai);
  const choice = await useConfirmationStore.getState().requestConfirmation({
    title: t("styleLearning.consentTitle"),
    description: t("styleLearning.consentDesc", {
      origin: scope.origin,
      rules: renderStylePrefix(profile),
    }),
    confirmLabel: t("styleLearning.consentAllow"),
  });
  if (choice !== "confirm") return appSettings;
  const next: AppSettings = {
    ...appSettings,
    ai: {
      ...appSettings.ai,
      styleLearning: {
        ...appSettings.ai.styleLearning,
        cloudConsent: { ...scope, grantedAt: new Date().toISOString() },
      },
    },
  };
  return !canSave || canSave(next) ? saveAppSettings(next) : appSettings;
}
