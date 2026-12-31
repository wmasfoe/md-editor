/**
 * @file report.mjs
 * @description 机器可读结果对比：提取数值指标并计算 current - baseline 差值。
 *
 * 对比只统计标量数值（数组样本不逐项求差），因此不会把 `samplesMs` 之类的
 * 采样数组误当成指标；每个差值同时给出绝对值与百分比，百分比在基线为 0 时为 null。
 */

import { round } from "./stats.mjs";

const SKIPPED_TOP_LEVEL_KEYS = new Set(["schemaVersion"]);

/** 深度收集对象内的标量数值（跳过数组与非数值）。 */
export function collectNumericMetrics(value, prefix = "", output = {}, depth = 0) {
  if (value === null || value === undefined) return output;
  if (typeof value === "number") {
    if (Number.isFinite(value)) output[prefix] = value;
    return output;
  }
  if (typeof value !== "object" || Array.isArray(value)) return output;
  if (depth > 12) return output;
  for (const [key, child] of Object.entries(value)) {
    if (depth === 0 && SKIPPED_TOP_LEVEL_KEYS.has(key)) continue;
    const childPrefix = prefix ? `${prefix}.${key}` : key;
    collectNumericMetrics(child, childPrefix, output, depth + 1);
  }
  return output;
}

/** 提取用于判断“是否同一工具链”的签名。 */
export function extractToolchainSignature(report) {
  const toolchain = report?.toolchain ?? {};
  const environment = report?.environment ?? {};
  return {
    platform: environment.platform ?? toolchain.platform ?? null,
    arch: environment.arch ?? toolchain.arch ?? null,
    node: toolchain.node ?? null,
    pnpm: toolchain.pnpm ?? null,
    playwright: toolchain.playwright ?? null,
    chromium: toolchain.chromium ?? null,
    vite: toolchain.vite ?? null,
    typescript: toolchain.typescript ?? null,
    lockfileSha256: toolchain.lockfileSha256 ?? null,
  };
}

/** 比较两个报告的标量指标，输出每条指标 current/baseline/delta/percent。 */
export function compareReports(currentReport, baselineReport) {
  const currentMetrics = collectNumericMetrics(currentReport);
  const baselineMetrics = collectNumericMetrics(baselineReport);
  const allKeys = [
    ...new Set([...Object.keys(currentMetrics), ...Object.keys(baselineMetrics)]),
  ].toSorted();
  const deltas = {};
  for (const key of allKeys) {
    const current = Object.hasOwn(currentMetrics, key) ? currentMetrics[key] : null;
    const baseline = Object.hasOwn(baselineMetrics, key) ? baselineMetrics[key] : null;
    const hasBoth = typeof current === "number" && typeof baseline === "number";
    const delta = hasBoth ? round(current - baseline, 3) : null;
    const percent =
      hasBoth && baseline !== 0
        ? round(((current - baseline) / Math.abs(baseline)) * 100, 2)
        : null;
    deltas[key] = {
      current,
      baseline,
      delta,
      percent,
      status: hasBoth
        ? delta === 0
          ? "unchanged"
          : "changed"
        : current === null
          ? "removed"
          : "new",
    };
  }

  const currentSignature = extractToolchainSignature(currentReport);
  const baselineSignature = extractToolchainSignature(baselineReport);
  const toolchainMismatches = [];
  for (const key of Object.keys(currentSignature)) {
    if (currentSignature[key] !== baselineSignature[key]) {
      toolchainMismatches.push({
        key,
        current: currentSignature[key],
        baseline: baselineSignature[key],
      });
    }
  }

  return {
    currentLabel: currentReport?.label ?? null,
    baselineLabel: baselineReport?.label ?? null,
    currentCommit: currentReport?.target?.git?.commit ?? null,
    baselineCommit: baselineReport?.target?.git?.commit ?? null,
    sameToolchain: toolchainMismatches.length === 0,
    toolchainMismatches,
    deltas,
  };
}

/** 输出终端可读的精简摘要（完整结果仍以 JSON 为准）。 */
export function formatSummary(report) {
  const lines = [];
  lines.push(
    `label=${report.label ?? "unknown"} commit=${report.target?.git?.commit ?? "unknown"}`,
  );
  const git = report.target?.git;
  if (git?.upstreamCommit) {
    lines.push(`upstream=${git.upstreamRef ?? "origin/main"}@${git.upstreamCommit}`);
  }
  if (report.toolchain) {
    const tc = report.toolchain;
    lines.push(
      `toolchain node=${tc.node} pnpm=${tc.pnpm} playwright=${tc.playwright} chromium=${tc.chromium ?? "n/a"}`,
    );
  }
  const web = report.static?.web;
  if (web) {
    const categories = web.categories ?? {};
    const startup = web.startupJs ?? {};
    lines.push(
      `web static: startupJs ${startup.gzipBytes ?? "n/a"}B gzip (${startup.files?.length ?? "n/a"} files), all JS ${categories.js?.gzipBytes ?? "n/a"}B gzip, CSS ${categories.css?.gzipBytes ?? "n/a"}B gzip, fonts ${categories.fonts?.bytes ?? "n/a"}B raw (${categories.fonts?.files ?? "n/a"} files)`,
    );
  }
  const desktop = report.static?.desktop;
  if (desktop) {
    const probe = desktop.bundleProbe?.report;
    if (probe) {
      lines.push(
        `desktop bundle probe: bootJavaScriptGzipBytes=${probe.bootJavaScriptGzipBytes}, totalJavaScriptGzipBytes=${probe.totalJavaScriptGzipBytes}, chunkCount=${probe.chunkCount}, exit=${desktop.bundleProbe.exitCode}`,
      );
    }
    const categories = desktop.dist?.categories ?? {};
    lines.push(
      `desktop dist: all JS ${categories.js?.gzipBytes ?? "n/a"}B gzip, CSS ${categories.css?.gzipBytes ?? "n/a"}B gzip, fonts ${categories.fonts?.bytes ?? "n/a"}B raw`,
    );
  }
  const browser = report.browser;
  if (browser?.startup?.conditions) {
    for (const [name, condition] of Object.entries(browser.startup.conditions)) {
      const summary = condition.summary ?? {};
      lines.push(
        `startup ${name}: editable p50=${summary.editableAtMs?.p50Ms ?? "n/a"}ms, requests total/unique=${summary.totalRequests?.median ?? "n/a"}/${summary.uniqueRequests?.median ?? "n/a"}, transfer(unique) median=${summary.uniqueTransferBytes?.median ?? "n/a"}B`,
      );
    }
  }
  if (browser?.interaction?.fixtures) {
    for (const [fixtureId, fixture] of Object.entries(browser.interaction.fixtures)) {
      for (const [conditionName, condition] of Object.entries(fixture.conditions)) {
        if (condition.positions) {
          const parts = Object.entries(condition.positions).map(
            ([position, result]) =>
              `${position} p50/p95=${result.eventToFrameMs.p50Ms}/${result.eventToFrameMs.p95Ms}ms slow=${result.frames.slowFrameCount}`,
          );
          lines.push(`input ${fixtureId} [${conditionName}]: ${parts.join("; ")}`);
        } else if (condition.coldFirstInput) {
          const result = condition.coldFirstInput;
          lines.push(
            `input ${fixtureId} [${conditionName}]: cold-first p50/p95=${result.eventToFrameMs.p50Ms}/${result.eventToFrameMs.p95Ms}ms slow=${result.frames.slowFrameCount}`,
          );
        }
      }
    }
  }
  const native = report.native;
  if (native) {
    lines.push(
      `native: ${native.results
        .map((item) => {
          const installer = item.installers.find((entry) => entry.status === "measured");
          const dir = item.installDirs.find((entry) => entry.status === "measured");
          return `${item.target}=${item.status}${installer ? ` installer ${installer.bytes}B` : ""}${dir ? ` installDir ${dir.bytes}B` : ""}`;
        })
        .join("; ")}`,
    );
  }
  if (report.comparison) {
    const changed = Object.entries(report.comparison.deltas)
      .filter(([, value]) => value.status === "changed")
      .slice(0, 20);
    lines.push(
      `comparison vs ${report.comparison.baselineLabel ?? "baseline"} (sameToolchain=${report.comparison.sameToolchain}): ${changed.length} changed scalar metrics (first ${changed.length} shown in JSON)`,
    );
    for (const [key, value] of changed.slice(0, 12)) {
      lines.push(
        `  ${key}: ${value.current} (${value.delta >= 0 ? "+" : ""}${value.delta}, ${value.percent ?? "n/a"}%)`,
      );
    }
  }
  return lines.join("\n");
}
