/**
 * @file evaluate-ci-status.test.mjs
 * @description 下游 `All Checks Passed` 的 needs/always 条件回归测试。
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DOCS_ONLY_SKIPPED_JOBS, evaluateCiStatus } from "./evaluate-ci-status.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./evaluate-ci-status.mjs", import.meta.url));

const ALL_JOBS = [
  "classify",
  "lint",
  "typecheck",
  "test-unit",
  "test-release-scripts",
  "test-e2e-desktop",
  "test-e2e-desktop-webkit",
  "test-e2e-web-diagram",
  "test-rust",
  "build-linux-appimage",
  "build-windows-arm64",
];

function resultsWith(overrides) {
  return Object.fromEntries(ALL_JOBS.map((job) => [job, { result: overrides[job] ?? "success" }]));
}

test("完整 PR 全部成功才通过；任一重型 job 失败或意外 skipped 都失败", () => {
  const ok = evaluateCiStatus({
    results: resultsWith({}),
    eventName: "pull_request",
    docsOnly: false,
    classifyResult: "success",
  });
  assert.equal(ok.ok, true);

  const failed = evaluateCiStatus({
    results: resultsWith({ "test-unit": "failure" }),
    eventName: "pull_request",
    docsOnly: false,
    classifyResult: "success",
  });
  assert.equal(failed.ok, false);

  const unexpectedSkip = evaluateCiStatus({
    results: resultsWith({ "test-unit": "skipped" }),
    eventName: "pull_request",
    docsOnly: false,
    classifyResult: "success",
  });
  assert.equal(unexpectedSkip.ok, false);
});

test("docs-only PR 允许跳过白名单重型 job，但 lint/classify 等轻量门禁不能跳过", () => {
  const skipped = Object.fromEntries([...DOCS_ONLY_SKIPPED_JOBS].map((job) => [job, "skipped"]));
  const ok = evaluateCiStatus({
    results: resultsWith(skipped),
    eventName: "pull_request",
    docsOnly: true,
    classifyResult: "success",
  });
  assert.equal(ok.ok, true);

  for (const requiredJob of ["classify", "lint"]) {
    const result = evaluateCiStatus({
      results: resultsWith({ ...skipped, [requiredJob]: "skipped" }),
      eventName: "pull_request",
      docsOnly: true,
      classifyResult: "success",
    });
    assert.equal(result.ok, false, `${requiredJob} skipped must fail docs-only status`);
  }

  const extraSkip = evaluateCiStatus({
    results: { ...resultsWith(skipped), "some-new-job": { result: "skipped" } },
    eventName: "pull_request",
    docsOnly: true,
    classifyResult: "success",
  });
  assert.equal(extraSkip.ok, false, "unknown skipped job must not be silently tolerated");
});

test("分类失败或非 PR 时不能把 skipped 的重型 job 误放行", () => {
  const skippedHeavy = Object.fromEntries(
    [...DOCS_ONLY_SKIPPED_JOBS].map((job) => [job, "skipped"]),
  );
  const classifyFailed = evaluateCiStatus({
    results: resultsWith({ ...skippedHeavy, classify: "failure" }),
    eventName: "pull_request",
    docsOnly: true,
    classifyResult: "failure",
  });
  assert.equal(classifyFailed.ok, false);

  const nonPrWithPrSkip = evaluateCiStatus({
    results: resultsWith({ ...skippedHeavy }),
    eventName: "workflow_dispatch",
    docsOnly: false,
    classifyResult: "skipped",
  });
  assert.equal(nonPrWithPrSkip.ok, false);
});

test("workflow_dispatch 允许原有 classify / 原生打包 job skipped，其他 job 仍必须成功", () => {
  const ok = evaluateCiStatus({
    results: resultsWith({
      classify: "skipped",
      "build-linux-appimage": "skipped",
      "build-windows-arm64": "skipped",
    }),
    eventName: "workflow_dispatch",
    docsOnly: false,
    classifyResult: "skipped",
  });
  assert.equal(ok.ok, true);

  const failed = evaluateCiStatus({
    results: resultsWith({
      classify: "skipped",
      lint: "skipped",
      "build-linux-appimage": "skipped",
      "build-windows-arm64": "skipped",
    }),
    eventName: "workflow_dispatch",
    docsOnly: false,
    classifyResult: "skipped",
  });
  assert.equal(failed.ok, false);
});

test("CLI 根据 env 读取 needs 并提供正确退出码", () => {
  const ok = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: "utf8",
    env: {
      ...process.env,
      NEEDS_JSON: JSON.stringify(resultsWith({})),
      EVENT_NAME: "pull_request",
      CLASSIFY_RESULT: "success",
      DOCS_ONLY: "false",
    },
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /All CI jobs succeeded/u);

  const failed = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: "utf8",
    env: {
      ...process.env,
      NEEDS_JSON: JSON.stringify(resultsWith({ "test-unit": "failure" })),
      EVENT_NAME: "pull_request",
      CLASSIFY_RESULT: "success",
      DOCS_ONLY: "false",
    },
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /One or more CI jobs did not succeed/u);
});
