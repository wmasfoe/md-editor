/**
 * @file stats.mjs
 * @description 性能采样统计：分位数、均值、帧间隔与慢帧汇总。
 *
 * 口径说明（供结果对比与文档引用）：
 * - 分位数采用 nearest-rank（与现有 `codemirror-s6-benchmark.spec.ts` 一致）：
 *   排序后取 `ceil(n * p) - 1` 位置，样本数很少时不会插值出虚假的平滑值。
 * - 慢帧定义为相邻 `requestAnimationFrame` 回调间隔 > 50ms（超过 60fps
 *   预算 3 帧）。这里只统计数量与分位，不设置任何硬阈值或失败条件。
 */

/** 慢帧阈值（毫秒）：仅用于统计标记，不是门禁阈值。 */
export const SLOW_FRAME_THRESHOLD_MS = 50;

/** 保留指定小数位；非有限值返回 null，避免 JSON 里出现 NaN/Infinity。 */
export function round(value, digits = 2) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** nearest-rank 分位数；空数组或全非有限值返回 null。 */
export function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (!Number.isFinite(p) || p <= 0) return sorted[0];
  if (p >= 1) return sorted.at(-1);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[rank];
}

/** 中位数（奇数取中项，偶数取中间两项均值）。 */
export function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/** 汇总一组耗时样本（毫秒）。 */
export function summarizeDurations(samples, digits = 2) {
  const values = samples.filter((value) => Number.isFinite(value));
  if (values.length === 0) {
    return { count: 0, minMs: null, p50Ms: null, p95Ms: null, maxMs: null, meanMs: null };
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: values.length,
    minMs: round(Math.min(...values), digits),
    p50Ms: round(percentile(values, 0.5), digits),
    p95Ms: round(percentile(values, 0.95), digits),
    maxMs: round(Math.max(...values), digits),
    meanMs: round(total / values.length, digits),
  };
}

/** 汇总相邻帧回调时间戳为帧间隔统计与慢帧数量。 */
export function summarizeFrameTimestamps(
  frameTimestamps,
  { slowFrameThresholdMs = SLOW_FRAME_THRESHOLD_MS, digits = 2 } = {},
) {
  const intervals = [];
  for (let index = 1; index < frameTimestamps.length; index += 1) {
    const interval = frameTimestamps[index] - frameTimestamps[index - 1];
    if (Number.isFinite(interval) && interval >= 0) intervals.push(interval);
  }
  return summarizeFrameIntervals(intervals, { slowFrameThresholdMs, digits });
}

/** 汇总帧间隔（毫秒）统计与慢帧数量。 */
export function summarizeFrameIntervals(
  intervals,
  { slowFrameThresholdMs = SLOW_FRAME_THRESHOLD_MS, digits = 2 } = {},
) {
  const valid = intervals.filter((value) => Number.isFinite(value) && value >= 0);
  const summary = summarizeDurations(valid, digits);
  return {
    count: summary.count,
    p50Ms: summary.p50Ms,
    p95Ms: summary.p95Ms,
    maxMs: summary.maxMs,
    meanMs: summary.meanMs,
    slowFrameThresholdMs,
    slowFrameCount: valid.filter((value) => value > slowFrameThresholdMs).length,
  };
}
