/**
 * @file pr-ci-workflows.test.mjs
 * @description 工作流语法、轻量命令、docs-only gating 与 downstream needs/always 条件回归测试。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as prettier from "prettier";
import test from "node:test";

import { MODE_FULL, MODE_DOCS_ONLY, classifyChangedPaths } from "./classify-pr-changes.mjs";

const BUILD_DESKTOP_PATH = fileURLToPath(
  new URL("../../.github/workflows/build-desktop.yml", import.meta.url),
);
const RELEASE_UTOOLS_PATH = fileURLToPath(
  new URL("../../.github/workflows/release-utools.yml", import.meta.url),
);

const buildDesktop = readFileSync(BUILD_DESKTOP_PATH, "utf8");
const releaseUtools = readFileSync(RELEASE_UTOOLS_PATH, "utf8");

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function extractJob(source, jobId) {
  const lines = source.split(/\r?\n/u);
  const start = lines.indexOf(`  ${jobId}:`);
  assert.notEqual(start, -1, `missing job ${jobId}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

test("两个 workflow YAML 均可被 Prettier 的 YAML 解析器解析", async () => {
  for (const [label, source] of [
    ["build-desktop.yml", buildDesktop],
    ["release-utools.yml", releaseUtools],
  ]) {
    const formatted = await prettier.format(source, { parser: "yaml" });
    assert.match(formatted, /jobs:/u, `${label} should parse as a workflow with jobs`);
  }
});

test("两边 workflow 复用同一个 base 分类器 runner 并只拉取完整历史", () => {
  for (const source of [buildDesktop, releaseUtools]) {
    const classify = extractJob(source, "classify");
    assert.match(classify, /name: Classify PR changes/u);
    assert.match(classify, /if: github\.event_name == 'pull_request'/u);
    assert.match(classify, /fetch-depth: 0/u);
    assert.match(classify, /run: node scripts\/ci\/run-base-pr-classifier\.mjs/u);
    assert.doesNotMatch(classify, /run: node scripts\/ci\/classify-pr-changes\.mjs/u);
    assert.match(classify, /permissions:\n\s+contents: read/u);
    assert.doesNotMatch(classify, /secrets\.|contents: write|pull-requests: write/u);
  }
});

test("build-desktop 保留原有 paths-ignore 与 PR 作业名，docs-only 仅保留轻量校验", () => {
  const beforeJobs = buildDesktop.split("\njobs:\n")[0];
  for (const ignored of [
    '"docs/**"',
    '".vscode/**"',
    '".agents/**"',
    '"README.md"',
    '"CONTRIBUTING.md"',
    '"LICENSE"',
  ]) {
    assert.ok(beforeJobs.includes(ignored), `paths-ignore missing ${ignored}`);
  }
  assert.doesNotMatch(beforeJobs, /\*\*\/\*\.md/u, "must not broadly ignore all markdown");

  const lint = extractJob(buildDesktop, "lint");
  assert.match(lint, /name: Lint & Format/u);
  assert.match(lint, /needs: classify/u);
  assert.match(lint, /pnpm install --frozen-lockfile/u);
  assert.match(lint, /pnpm build:packages/u);
  assert.match(lint, /pnpm test:docs/u);
  assert.match(lint, /pnpm format:prettier:check/u);
  assert.match(lint, /node scripts\/packages\/check-changeset\.mjs --strict/u);
  assert.match(lint, /needs\.classify\.outputs\.docs_only == 'true'/u);
  assert.doesNotMatch(
    lint,
    /^\s+run: pnpm test\s*$/mu,
    "docs-only lint job must not run full pnpm test",
  );

  const expectedJobs = {
    typecheck: "Typecheck",
    "test-unit": "Unit Tests",
    "test-release-scripts": "Release Script Tests (macOS)",
    "test-e2e-desktop": "Browser E2E",
    "test-e2e-desktop-webkit": "Browser E2E WebKit (cross-engine)",
    "test-e2e-web-diagram": "Web Diagram E2E",
    "test-rust": "Rust Validation",
  };
  for (const [jobId, name] of Object.entries(expectedJobs)) {
    const job = extractJob(buildDesktop, jobId);
    assert.match(job, new RegExp(`name: ${escapeRegExp(name)}`, "u"), `${jobId} name changed`);
    assert.match(job, /needs: classify/u, `${jobId} must depend on classify`);
    assert.match(job, /github\.event_name != 'pull_request'/u);
    assert.match(job, /needs\.classify\.result != 'success'/u);
    assert.match(job, /needs\.classify\.outputs\.docs_only != 'true'/u);
    assert.match(job, /!cancelled\(\)/u);
  }

  const testUnit = extractJob(buildDesktop, "test-unit");
  assert.match(testUnit, /run: pnpm test\s*$/mu);
  assert.match(testUnit, /pnpm verify:packages/u);
  assert.match(testUnit, /pnpm build:web/u);

  for (const [jobId, name] of [
    ["build-linux-appimage", "Build Linux AppImage"],
    ["build-windows-arm64", "Build Windows ARM64 NSIS"],
  ]) {
    const job = extractJob(buildDesktop, jobId);
    assert.match(job, new RegExp(`name: ${escapeRegExp(name)}`, "u"));
    assert.match(job, /needs: classify/u);
    assert.match(job, /if: github\.event_name == 'pull_request' && !cancelled\(\)/u);
    assert.match(job, /needs\.classify\.result != 'success'/u);
    assert.match(job, /needs\.classify\.outputs\.docs_only != 'true'/u);
  }
});

function checkoutStepFixture(credentials = "false") {
  return `      - name: Checkout\n        uses: actions/checkout@v4\n        with:\n          persist-credentials: ${credentials}\n`;
}

function hasCheckoutBeforeRepoScript(jobSource, scriptPath) {
  const scriptIndex = jobSource.indexOf(`run: node ${scriptPath}`);
  if (scriptIndex === -1) return false;
  const checkoutIndex = jobSource.indexOf("uses: actions/checkout@v4");
  if (checkoutIndex === -1 || checkoutIndex > scriptIndex) return false;
  const checkoutStepStart = jobSource.lastIndexOf("- name:", checkoutIndex);
  const nextStepIndex = jobSource.indexOf("- name:", scriptIndex);
  const checkoutStep = jobSource.slice(
    checkoutStepStart,
    nextStepIndex === -1 ? scriptIndex : nextStepIndex,
  );
  return /persist-credentials:\s*false/u.test(checkoutStep);
}

test("build-desktop 的 ci-status 先 checkout（不持久化凭据）再执行仓库脚本", () => {
  const ciStatus = extractJob(buildDesktop, "ci-status");
  const scriptPath = "scripts/ci/evaluate-ci-status.mjs";
  const checkoutIndex = ciStatus.indexOf("uses: actions/checkout@v4");
  const scriptIndex = ciStatus.indexOf(`run: node ${scriptPath}`);
  assert.ok(checkoutIndex >= 0, "ci-status must checkout the repo before running its script");
  assert.ok(scriptIndex >= 0, "ci-status must run the status evaluator");
  assert.ok(checkoutIndex < scriptIndex, "checkout must precede the status evaluator step");
  assert.match(
    ciStatus.slice(checkoutIndex, scriptIndex),
    /persist-credentials: false/u,
    "checkout must disable credential persistence",
  );
  assert.equal(hasCheckoutBeforeRepoScript(ciStatus, scriptPath), true);
});

test("仓库脚本 checkout 顺序校验的负例：缺失、顺序颠倒或未关闭凭据持久化都会失败", () => {
  const scriptPath = "scripts/ci/evaluate-ci-status.mjs";
  const scriptStep = `      - name: Evaluate status\n        run: node ${scriptPath}\n`;

  assert.equal(hasCheckoutBeforeRepoScript(scriptStep, scriptPath), false);
  assert.equal(
    hasCheckoutBeforeRepoScript(`    steps:\n${scriptStep}${checkoutStepFixture()}`, scriptPath),
    false,
  );
  assert.equal(
    hasCheckoutBeforeRepoScript(
      `    steps:\n${checkoutStepFixture("true")}${scriptStep}`,
      scriptPath,
    ),
    false,
  );
  assert.equal(
    hasCheckoutBeforeRepoScript(`    steps:\n${checkoutStepFixture()}${scriptStep}`, scriptPath),
    true,
  );
});

test("build-desktop 的 ci-status 使用显式 needs/always 判定并放行 docs-only skipped", () => {
  const ciStatus = extractJob(buildDesktop, "ci-status");
  assert.match(ciStatus, /name: All Checks Passed/u);
  assert.match(ciStatus, /if: always\(\)/u);
  for (const jobId of [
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
  ]) {
    assert.match(ciStatus, new RegExp(`^\\s+- ${jobId}$`, "mu"), `ci-status missing ${jobId}`);
  }
  assert.match(ciStatus, /NEEDS_JSON: \$\{\{ toJSON\(needs\) \}\}/u);
  assert.match(ciStatus, /CLASSIFY_RESULT: \$\{\{ needs\.classify\.result \}\}/u);
  assert.match(ciStatus, /DOCS_ONLY: \$\{\{ needs\.classify\.outputs\.docs_only \}\}/u);
  assert.match(ciStatus, /run: node scripts\/ci\/evaluate-ci-status\.mjs/u);
});

test("release-utools 保留原有触发范围与检查命令，只对成功分类的 docs-only PR 跳过 build", () => {
  const beforeJobs = releaseUtools.split("\njobs:\n")[0];
  for (const pathFilter of [
    '"apps/utools/**"',
    '"packages/core/**"',
    '"packages/app-ui/**"',
    '"packages/file-system/**"',
    '"packages/markdown-fidelity/**"',
    '"packages/editor/**"',
    '"packages/shared/**"',
    '"packages/syntax-plugins/**"',
    '"scripts/release/validate-utools-release*"',
    '".github/workflows/release-utools.yml"',
    '"package.json"',
    '"pnpm-lock.yaml"',
    '"pnpm-workspace.yaml"',
  ]) {
    assert.ok(beforeJobs.includes(pathFilter), `release-utools paths missing ${pathFilter}`);
  }

  const build = extractJob(releaseUtools, "build");
  assert.match(build, /name: Validate and package uTools plugin/u);
  assert.match(build, /needs: classify/u);
  assert.match(build, /github\.event_name != 'pull_request'/u);
  assert.match(build, /needs\.classify\.result != 'success'/u);
  assert.match(build, /needs\.classify\.outputs\.docs_only != 'true'/u);
  assert.match(build, /!cancelled\(\)/u);
  assert.match(build, /pnpm --filter @md-editor\/utools typecheck/u);
  assert.match(build, /pnpm --filter @md-editor\/utools test && pnpm test:release/u);
  assert.match(build, /pnpm build:utools/u);
  assert.match(build, /scripts\/release\/validate-utools-release\.mjs/u);

  const publish = extractJob(releaseUtools, "publish");
  assert.match(publish, /if: startsWith\(github\.ref, 'refs\/tags\/utools-v'\)/u);
  assert.match(publish, /needs: build/u);
  assert.match(publish, /permissions:\n\s+contents: write/u);
});

test("本 PR 修改 workflow/分类脚本本身会按完整 CI 处理，而非 docs-only", () => {
  for (const path of [
    ".github/workflows/build-desktop.yml",
    ".github/workflows/release-utools.yml",
    "scripts/ci/classify-pr-changes.mjs",
    "scripts/ci/run-base-pr-classifier.mjs",
    "package.json",
  ]) {
    const result = classifyChangedPaths([path]);
    assert.equal(result.mode, MODE_FULL, `${path} must run full CI`);
    assert.equal(result.docsOnly, false);
  }
  assert.equal(classifyChangedPaths([".changeset/empty-docs.md"]).mode, MODE_DOCS_ONLY);
});
