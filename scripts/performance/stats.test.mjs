import assert from "node:assert/strict";
import test from "node:test";

import {
  median,
  percentile,
  round,
  summarizeDurations,
  summarizeFrameIntervals,
} from "./stats.mjs";

test("nearest-rank 分位数与既有 S6 口径一致", () => {
  const values = [5, 1, 4, 2, 3];
  assert.equal(percentile(values, 0.5), 3);
  assert.equal(percentile(values, 0.95), 5);
  assert.equal(percentile([10], 0.5), 10);
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([Number.NaN], 0.5), null);
});

test("median 处理奇偶样本并忽略非有限值", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([Number.NaN, 8]), 8);
  assert.equal(median([]), null);
});

test("summarizeDurations 输出计数、p50/p95、极值与均值", () => {
  const summary = summarizeDurations([1, 2, 3, 4, 100, Number.NaN], 2);
  assert.deepEqual(summary, {
    count: 5,
    minMs: 1,
    p50Ms: 3,
    p95Ms: 100,
    maxMs: 100,
    meanMs: 22,
  });
  assert.deepEqual(summarizeDurations([]), {
    count: 0,
    minMs: null,
    p50Ms: null,
    p95Ms: null,
    maxMs: null,
    meanMs: null,
  });
});

test("summarizeFrameIntervals 统计超过 50ms 的慢帧数量", () => {
  const summary = summarizeFrameIntervals([16, 17, 51, 16, 80, 16]);
  assert.equal(summary.count, 6);
  assert.equal(summary.slowFrameCount, 2);
  assert.equal(summary.slowFrameThresholdMs, 50);
  assert.equal(summary.maxMs, 80);
  assert.equal(summary.p50Ms, 16);
});

test("round 不输出 NaN/Infinity", () => {
  assert.equal(round(1.2345, 2), 1.23);
  assert.equal(round(Number.NaN), null);
  assert.equal(round(Number.POSITIVE_INFINITY), null);
  assert.equal(round(1.2, 0), 1);
});
