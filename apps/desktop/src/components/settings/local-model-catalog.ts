/**
 * @file local-model-catalog.ts
 * @description 本地模型档位目录展示元数据（动态 catalog 优先，内置目录兜底）。
 */

import { BUILTIN_LOCAL_MODELS, type LocalAiModelCommandStatus } from "../../app/ai/local-ai-model";

export interface LocalModelCatalogCard {
  readonly id: string;
  readonly tier: "lite" | "standard" | "pro";
  readonly displayName: string;
  readonly description: string;
  readonly isAvailable: boolean;
  readonly isRecommended: boolean;
  readonly downloadSizeBytes: number;
  readonly recommendedMemoryGb: number;
}

const TIER_ORDER: Record<string, number> = { lite: 0, standard: 1, pro: 2 };

/** 以后端（远程 manifest）返回的状态为主构建动态卡片；后端元数据缺失时用内置目录补齐展示字段。 */
export function buildModelCatalogCards(
  allModelStatuses: Record<string, LocalAiModelCommandStatus>,
): LocalModelCatalogCard[] {
  return Object.values(allModelStatuses)
    .filter((status) => status && status.modelId)
    .map((status) => {
      const builtin = BUILTIN_LOCAL_MODELS.find((model) => model.id === status.modelId);
      const rawDescription = status.description?.trim();
      const isCorruptedDesc =
        !rawDescription ||
        rawDescription.includes("任务专用 LoRA") ||
        rawDescription.includes("LoRA Adapter");
      return {
        id: status.modelId,
        tier: status.tier,
        displayName: status.displayName || builtin?.displayName || status.modelId,
        description: isCorruptedDesc
          ? builtin?.description || status.displayName || ""
          : rawDescription,
        isAvailable: status.isAvailableTier !== false,
        isRecommended: status.isRecommended,
        downloadSizeBytes: status.totalBytes || builtin?.downloadSizeBytes || 0,
        recommendedMemoryGb: builtin?.recommendedMemoryGb ?? 0,
      };
    })
    .toSorted((a, b) => (TIER_ORDER[a.tier] ?? 99) - (TIER_ORDER[b.tier] ?? 99));
}

/** 后端 catalog 尚未返回时，用内置目录渲染兜底（离线/加载中）。 */
export function builtinFallbackCards(
  allModelStatuses: Record<string, LocalAiModelCommandStatus>,
): LocalModelCatalogCard[] {
  return BUILTIN_LOCAL_MODELS.map((model) => {
    const status = allModelStatuses[model.id];
    const rawDescription = status?.description?.trim();
    const isCorruptedDesc =
      !rawDescription ||
      rawDescription.includes("任务专用 LoRA") ||
      rawDescription.includes("LoRA Adapter");
    return {
      id: model.id,
      tier: model.tier,
      displayName: status?.displayName || model.displayName,
      description: isCorruptedDesc ? model.description : rawDescription,
      isAvailable: model.isAvailable && status?.isAvailableTier !== false,
      isRecommended: status?.isRecommended ?? false,
      downloadSizeBytes: status?.totalBytes || model.downloadSizeBytes,
      recommendedMemoryGb: model.recommendedMemoryGb,
    };
  });
}

export function formatModelVersionTag(version: string | null | undefined): string | null {
  if (!version) return null;
  const clean = version.trim();
  if (!clean) return null;
  return clean.startsWith("v") || clean.startsWith("V") ? clean : `v${clean}`;
}
