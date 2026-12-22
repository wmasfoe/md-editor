/**
 * @file ai-beam-trace.ts
 * @description 仅 DEV 构建启用的跨窗光晕毫秒时序探针（转发到 Rust stdout `eprintln!`）。
 *
 * 严格约束：
 * - 生产构建（`!import.meta.env.DEV`）完全短路裁剪，零 IPC 与零日志；
 * - 绝不传递任何像素字节或文档内容，只记录阶段名、耗时毫秒与尺寸/后端标签。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

export interface AiBeamDevTracePayload {
  readonly stage:
    | "settings_click"
    | "settings_snapshot_done"
    | "settings_first_frame"
    | "main_event_received"
    | "main_snapshot_done"
    | "main_first_frame"
    | "backdrop_upload_done"
    | "webgl_context_lost"
    | "beam_done";
  readonly eventId?: string;
  readonly sinceClickMs?: number;
  readonly elapsedMs?: number;
  readonly drawMs?: number;
  readonly nextRafMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly backend?: string;
  readonly receiveLagMs?: number;
  readonly delayMs?: number;
  readonly totalFrames?: number;
  readonly waveFrames?: number;
  readonly waveP95Ms?: number;
  readonly waveMaxMs?: number;
  readonly tailP95Ms?: number;
}

const emittedAtByEventId = new Map<string, number>();

export function recordBeamEmittedAtDev(eventId: string, emittedAt: number): void {
  if (!import.meta.env.DEV) return;
  if (emittedAtByEventId.size > 32) {
    const oldest = emittedAtByEventId.keys().next().value;
    if (oldest) emittedAtByEventId.delete(oldest);
  }
  emittedAtByEventId.set(eventId, emittedAt);
}

export function readBeamSinceClickMsDev(eventId: string): number | undefined {
  if (!import.meta.env.DEV) return undefined;
  const emittedAt = emittedAtByEventId.get(eventId);
  if (emittedAt === undefined) return undefined;
  return Math.max(0, Date.now() - emittedAt);
}

export function clearBeamEmittedAtDev(eventId: string): void {
  if (!import.meta.env.DEV) return;
  emittedAtByEventId.delete(eventId);
}

function roundMs(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.round(value * 100) / 100;
}

export function traceAiBeamDev(payload: AiBeamDevTracePayload): void {
  if (!import.meta.env.DEV) return;
  if (!isTauri()) return;
  try {
    void invoke("ai_beam_dev_trace", {
      stage: payload.stage,
      eventId: payload.eventId,
      sinceClickMs: roundMs(payload.sinceClickMs),
      elapsedMs: roundMs(payload.elapsedMs),
      drawMs: roundMs(payload.drawMs),
      nextRafMs: roundMs(payload.nextRafMs),
      width: payload.width,
      height: payload.height,
      backend: payload.backend,
      receiveLagMs: roundMs(payload.receiveLagMs),
      delayMs: roundMs(payload.delayMs),
      totalFrames: payload.totalFrames,
      waveFrames: payload.waveFrames,
      waveP95Ms: roundMs(payload.waveP95Ms),
      waveMaxMs: roundMs(payload.waveMaxMs),
      tailP95Ms: roundMs(payload.tailP95Ms),
    }).catch(() => {
      // 探针失败绝不影响动效或主线程。
    });
  } catch {
    // 非 Tauri 环境静默忽略。
  }
}
