/**
 * @file beam-perf.ts
 * @description 仅 DEV 构建启用的单次光晕帧率遥测：记录波峰帧、尾段帧、首帧 drawMs、
 * 首帧结束到下一帧 rAF 入口的 nextRafMs 与折射后端。
 */

/** 当前光束使用的折射后端标识。 */
export type AiBeamRefractionBackend = "gpu-backdrop" | "svg-rgb" | "svg-single" | "none";

/** 单次光晕结束时输出的 DEV 遥测字段。 */
export interface BeamPerfReport {
  readonly label: string;
  readonly totalFrames: number;
  readonly waveFrames: number;
  readonly waveP95Ms: number;
  readonly waveMaxMs: number;
  readonly tailP95Ms: number;
  readonly receiveLagMs: number;
  readonly delayMs: number;
  readonly nextRafMs: number;
  readonly refractionBackend: AiBeamRefractionBackend;
}

/** 首帧实际 render 调用完成后的 DEV 遥测负载。 */
export interface BeamFirstFrameInfo {
  readonly refractionBackend: AiBeamRefractionBackend;
  readonly frameNowMs: number;
  readonly drawMs: number;
}

/** 单次运行期帧采样器。 */
export interface BeamPerfTracker {
  /** 在每次 `rAF` 回调入口调用，用于在第二帧入口精确测得首帧结束到下一帧入口的 `nextRafMs`。 */
  recordFrameEntry(entryNowMs: number): void;
  /**
   * 在实际 `renderer.render(...)` 调用返回之后记录当帧耗时。
   *
   * @param frameNowMs 当前帧时间（与 performance.now 同钟，ms）
   * @param elapsedSec 相对光束起点经过的秒数（>= 0）
   * @param waveDurSec 主波时长（秒）
   * @param drawMs 本帧 `render()` 调用耗时（ms）
   * @param renderEndNowMs `render()` 返回后的单调时钟时间（ms）
   */
  recordFrameRendered(
    frameNowMs: number,
    elapsedSec: number,
    waveDurSec: number,
    drawMs: number,
    renderEndNowMs: number,
  ): void;
  /** 结束本次采样并（DEV + debugLabel 时）输出一行 `[ai-beam-perf]`。 */
  finish(): void;
}

function isDevBuild(): boolean {
  // app-ui 不直接依赖 vite/client 类型；保留 import.meta.env 访问供宿主构建静态裁剪。
  const env = (import.meta as ImportMeta & { readonly env?: { readonly DEV?: boolean } }).env;
  return Boolean(env?.DEV);
}

const noopTracker: BeamPerfTracker = {
  recordFrameEntry: () => {},
  recordFrameRendered: () => {},
  finish: () => {},
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].toSorted((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/**
 * 创建单次光晕性能采样器。
 *
 * 仅在 `import.meta.env.DEV` 且传入 `debugLabel` 时采样与输出；生产构建直接返回空对象，
 * 不产生任何 console 输出或数组分配。
 */
export function createBeamPerfTracker(options: {
  readonly debugLabel?: string;
  readonly receiveLagMs?: number;
  readonly delayMs: number;
  readonly refractionBackend?: AiBeamRefractionBackend;
  readonly onFirstFrame?: (info: BeamFirstFrameInfo) => void;
  readonly onFinish?: (report: BeamPerfReport) => void;
}): BeamPerfTracker {
  if (!isDevBuild() || !options.debugLabel) return noopTracker;
  const label = options.debugLabel;
  const receiveLagMs = Number.isFinite(options.receiveLagMs)
    ? Math.max(0, options.receiveLagMs ?? 0)
    : 0;
  const delayMs = Number.isFinite(options.delayMs) ? Math.max(0, options.delayMs) : 0;
  const refractionBackend = options.refractionBackend ?? "none";

  let previousFrameMs: number | null = null;
  let totalFrames = 0;
  let waveFrames = 0;
  const waveDurations: number[] = [];
  const tailDurations: number[] = [];
  let firstFrameNotified = false;
  let firstFrameRenderEndMs: number | null = null;
  let nextRafMs: number | null = null;
  let finished = false;

  return {
    recordFrameEntry(entryNowMs: number): void {
      if (finished || !Number.isFinite(entryNowMs)) return;
      if (firstFrameRenderEndMs !== null && nextRafMs === null) {
        nextRafMs = round2(Math.max(0, entryNowMs - firstFrameRenderEndMs));
      }
    },
    recordFrameRendered(
      frameNowMs: number,
      elapsedSec: number,
      waveDurSec: number,
      drawMs: number,
      renderEndNowMs: number,
    ): void {
      if (finished || !Number.isFinite(frameNowMs)) return;
      if (!firstFrameNotified) {
        firstFrameNotified = true;
        firstFrameRenderEndMs = Number.isFinite(renderEndNowMs) ? renderEndNowMs : frameNowMs;
        options.onFirstFrame?.({
          refractionBackend,
          frameNowMs,
          drawMs: round2(Math.max(0, drawMs)),
        });
      }
      totalFrames += 1;
      const inWave = elapsedSec < waveDurSec;
      if (inWave) waveFrames += 1;
      if (previousFrameMs !== null) {
        const duration = Math.max(0, frameNowMs - previousFrameMs);
        if (inWave) waveDurations.push(duration);
        else tailDurations.push(duration);
      }
      previousFrameMs = frameNowMs;
    },
    finish(): void {
      if (finished) return;
      finished = true;
      const report: BeamPerfReport = {
        label,
        totalFrames,
        waveFrames,
        waveP95Ms: round2(percentile(waveDurations, 0.95)),
        waveMaxMs: round2(waveDurations.length ? Math.max(...waveDurations) : 0),
        tailP95Ms: round2(percentile(tailDurations, 0.95)),
        receiveLagMs: round2(receiveLagMs),
        delayMs: round2(delayMs),
        nextRafMs: nextRafMs ?? 0,
        refractionBackend,
      };
      console.info("[ai-beam-perf]", report);
      options.onFinish?.(report);
    },
  };
}
