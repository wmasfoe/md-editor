import assert from "node:assert/strict";
import test from "node:test";

import { collectNumericMetrics, compareReports, formatSummary } from "./report.mjs";

const baseReport = {
  schemaVersion: 1,
  label: "current",
  target: { git: { commit: "abc" } },
  toolchain: { node: "v24.15.0", pnpm: "11.6.0", chromium: "158" },
  environment: { platform: "linux", arch: "x64" },
  static: {
    web: { categories: { js: { bytes: 100, gzipBytes: 40 } }, files: [{ bytes: 999 }] },
  },
  browser: {
    startup: { conditions: { cold: { summary: { editableAtMs: { p50Ms: 120 } } } } },
  },
};

test("collectNumericMetrics 跳过数组，保留嵌套标量数值", () => {
  const metrics = collectNumericMetrics(baseReport);
  assert.equal(metrics["static.web.categories.js.bytes"], 100);
  assert.equal(metrics["browser.startup.conditions.cold.summary.editableAtMs.p50Ms"], 120);
  assert.ok(!Object.keys(metrics).some((key) => key.includes("files.0")));
  assert.ok(!Object.hasOwn(metrics, "schemaVersion"));
});

test("compareReports 输出差值、百分比与工具链一致性", () => {
  const current = structuredClone(baseReport);
  current.static.web.categories.js.bytes = 110;
  current.static.web.categories.js.gzipBytes = 40;
  current.toolchain.chromium = "159";
  const baseline = structuredClone(baseReport);
  const comparison = compareReports(current, baseline);
  assert.equal(comparison.sameToolchain, false);
  assert.deepEqual(comparison.toolchainMismatches, [
    { key: "chromium", current: "159", baseline: "158" },
  ]);
  assert.deepEqual(comparison.deltas["static.web.categories.js.bytes"], {
    current: 110,
    baseline: 100,
    delta: 10,
    percent: 10,
    status: "changed",
  });
  assert.equal(comparison.deltas["static.web.categories.js.gzipBytes"].status, "unchanged");
});

test("compareReports 处理新增指标与基线为 0 的百分比", () => {
  const current = { label: "c", toolchain: {}, static: { added: 5, zero: 3 } };
  const baseline = { label: "b", toolchain: {}, static: { zero: 0 } };
  const comparison = compareReports(current, baseline);
  assert.equal(comparison.sameToolchain, true);
  assert.deepEqual(comparison.deltas["static.added"], {
    current: 5,
    baseline: null,
    delta: null,
    percent: null,
    status: "new",
  });
  assert.equal(comparison.deltas["static.zero"].percent, null);
  assert.equal(comparison.deltas["static.zero"].delta, 3);
});

test("formatSummary 输出关键指标与对比摘要", () => {
  const report = structuredClone(baseReport);
  report.comparison = compareReports(report, baseReport);
  const summary = formatSummary(report);
  assert.match(summary, /label=current commit=abc/u);
  assert.match(summary, /toolchain node=v24\.15\.0/u);
  assert.match(summary, /comparison vs current/u);
});
