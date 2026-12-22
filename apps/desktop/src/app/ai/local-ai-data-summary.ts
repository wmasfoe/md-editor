/**
 * @file local-ai-data-summary.ts
 * @description 本地 AI 数据占用摘要（纯函数，供关闭态「清理本地数据」条与测试复用）。
 */

import type { AiLocalModelSettings } from "@md-editor/ai";
import type { LocalAiModelCommandStatus } from "./local-ai-model-state";
import type { LocalAiRuntimeStatus } from "./local-ai-runtime-state";

export interface LocalAiDataSummary {
  /** 磁盘上是否存在任何可清理的本地 AI 数据。 */
  readonly hasData: boolean;
  /** 是否已知大致体积（仅运行时/模型体积已知时为 true；仅画像或未知时 false）。 */
  readonly hasKnownSize: boolean;
  /** 已知的运行时 + 模型占用字节数。 */
  readonly sizeBytes: number;
  readonly runtimeInstalled: boolean;
  readonly downloadedModelIds: readonly string[];
  readonly hasProfile: boolean;
}

export const EMPTY_LOCAL_AI_DATA_SUMMARY: LocalAiDataSummary = {
  hasData: false,
  hasKnownSize: false,
  sizeBytes: 0,
  runtimeInstalled: false,
  downloadedModelIds: [],
  hasProfile: false,
};

export function isLocalModelDownloadedOnDisk(
  status: LocalAiModelCommandStatus | null | undefined,
): boolean {
  if (!status?.modelId) return false;
  return status.status === "available" || (status.downloadedBytes > 0 && Boolean(status.path));
}

export function collectDownloadedLocalModelIds(
  statuses: Readonly<Record<string, LocalAiModelCommandStatus>>,
): readonly string[] {
  const downloaded = new Set<string>();
  for (const status of Object.values(statuses)) {
    if (isLocalModelDownloadedOnDisk(status)) downloaded.add(status.modelId);
  }
  return [...downloaded];
}

export function isRuntimeInstalledOnDisk(status: LocalAiRuntimeStatus | null | undefined): boolean {
  if (!status) return false;
  return (
    status.status === "installed" ||
    status.status === "update-available" ||
    Boolean(status.installedVersion) ||
    status.installedSizeBytes > 0
  );
}

export function buildLocalAiDataSummary(input: {
  readonly runtimeStatus: LocalAiRuntimeStatus | null | undefined;
  readonly modelStatuses: Readonly<Record<string, LocalAiModelCommandStatus>>;
  readonly draftLocalModel: AiLocalModelSettings;
  readonly hasProfile: boolean;
}): LocalAiDataSummary {
  const { runtimeStatus, modelStatuses, draftLocalModel, hasProfile } = input;
  const runtimeInstalled = isRuntimeInstalledOnDisk(runtimeStatus);
  const runtimeBytes = runtimeInstalled ? Math.max(0, runtimeStatus?.installedSizeBytes ?? 0) : 0;

  const downloadedIds = new Set<string>();
  let modelBytes = 0;

  for (const status of Object.values(modelStatuses)) {
    if (!isLocalModelDownloadedOnDisk(status)) continue;
    downloadedIds.add(status.modelId);
    modelBytes += Math.max(0, status.totalBytes || status.downloadedBytes);
  }

  if (draftLocalModel.status === "available") {
    downloadedIds.add(draftLocalModel.modelId);
    if (!modelStatuses[draftLocalModel.modelId]) {
      modelBytes += Math.max(0, draftLocalModel.totalBytes || draftLocalModel.downloadedBytes);
    }
  }

  const sizeBytes = runtimeBytes + modelBytes;
  return {
    hasData: runtimeInstalled || downloadedIds.size > 0 || hasProfile,
    hasKnownSize: sizeBytes > 0,
    sizeBytes,
    runtimeInstalled,
    downloadedModelIds: [...downloadedIds],
    hasProfile,
  };
}
