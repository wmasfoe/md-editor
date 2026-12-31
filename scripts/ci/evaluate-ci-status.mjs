/**
 * @file evaluate-ci-status.mjs
 * @description `All Checks Passed` 汇总判定器。
 *
 * 单独抽成脚本便于对 docs-only 跳过、非 PR 跳过与完整 CI 场景做可复现回归测试，
 * 避免把关键门禁逻辑埋在 workflow 的内联 heredoc 里无法单测。
 */

import process from "node:process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 非 PR（workflow_dispatch）下原本就允许 skipped 的 job：原生打包检查只在 PR 运行，
 * classify 也只在 PR 运行。
 */
const MAY_SKIP_OUTSIDE_PULL_REQUEST = new Set([
  "classify",
  "build-linux-appimage",
  "build-windows-arm64",
]);

/**
 * 仅在 classify 成功确认“纯文档 PR”时允许 skipped 的重型 job。
 * 必须与 build-desktop.yml 中被 gating 的 job id 保持一致。
 */
export const DOCS_ONLY_SKIPPED_JOBS = new Set([
  "typecheck",
  "test-unit",
  "test-release-scripts",
  "test-e2e-desktop",
  "test-e2e-desktop-webkit",
  "test-e2e-web-diagram",
  "test-rust",
  "build-linux-appimage",
  "build-windows-arm64",
]);

export function evaluateCiStatus({ results, eventName, docsOnly = false, classifyResult = "" }) {
  if (!results || typeof results !== "object") {
    return {
      ok: false,
      lines: ["❌ Missing needs results for All Checks Passed"],
    };
  }

  const effectiveDocsOnly =
    eventName === "pull_request" && classifyResult === "success" && docsOnly === true;

  let failed = false;
  const lines = [];
  for (const [job, details] of Object.entries(results)) {
    const result = details?.result;
    const toleratedSkip =
      result === "skipped" &&
      ((eventName !== "pull_request" && MAY_SKIP_OUTSIDE_PULL_REQUEST.has(job)) ||
        (effectiveDocsOnly && DOCS_ONLY_SKIPPED_JOBS.has(job)));
    const ok = result === "success" || toleratedSkip;
    lines.push(`${ok ? "✅" : "❌"} ${job}: ${result ?? "unknown"}`);
    if (!ok) failed = true;
  }
  return { ok: !failed, lines };
}

function main() {
  let results;
  try {
    results = JSON.parse(process.env.NEEDS_JSON ?? "null");
  } catch (error) {
    console.error(`❌ Failed to parse NEEDS_JSON: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const evaluated = evaluateCiStatus({
    results,
    eventName: process.env.EVENT_NAME ?? "",
    docsOnly: process.env.DOCS_ONLY === "true",
    classifyResult: process.env.CLASSIFY_RESULT ?? "",
  });
  for (const line of evaluated.lines) console.log(line);
  if (!evaluated.ok) {
    console.error("❌ One or more CI jobs did not succeed.");
    process.exitCode = 1;
    return;
  }
  console.log("✅ All CI jobs succeeded!");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
