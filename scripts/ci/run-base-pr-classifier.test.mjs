/**
 * @file run-base-pr-classifier.test.mjs
 * @description base 分类器 runner 回归测试：验证从 PR base SHA 提取执行、#445 场景、
 * base 缺失、提取/执行失败、输出无效、非 PR 与 CLI 输出均按约定回退完整检查。
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASE_CLASSIFIER_PATH,
  BASE_CLASSIFIER_REASONS,
  classifyWithBaseClassifier,
  parseClassifierOutputs,
} from "./run-base-pr-classifier.mjs";

const RUNNER_PATH = fileURLToPath(new URL("./run-base-pr-classifier.mjs", import.meta.url));
const CLASSIFIER_SOURCE = readFileSync(
  new URL("./classify-pr-changes.mjs", import.meta.url),
  "utf8",
);

const CLEAN_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: CLEAN_ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), "base-pr-classifier-test-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "ci-test@example.com"]);
  git(repo, ["config", "user.name", "CI Test"]);
  return repo;
}

function writeFiles(repo, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(repo, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function commit(repo, message) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function assertFull(result, reason) {
  assert.equal(result.docsOnly, false);
  assert.equal(result.mode, "full");
  if (reason) assert.equal(result.reason, reason);
}

test("parseClassifierOutputs 严格校验 keys、取值与 docs_only/mode 一致性", () => {
  assert.deepEqual(parseClassifierOutputs("docs_only=true\nmode=docs-only\nreason=docs-only\n"), {
    docsOnly: true,
    mode: "docs-only",
    reason: "docs-only",
  });
  assert.deepEqual(
    parseClassifierOutputs("docs_only=false\r\nmode=full\r\nreason=non-documentation-path\r\n"),
    { docsOnly: false, mode: "full", reason: "non-documentation-path" },
  );

  for (const invalid of [
    "",
    "docs_only=true\nmode=docs-only\n",
    "docs_only=maybe\nmode=docs-only\nreason=docs-only\n",
    "docs_only=true\nmode=full\nreason=docs-only\n",
    "docs_only=false\nmode=docs-only\nreason=docs-only\n",
    "docs_only=true\nmode=docs-only\nreason=bad reason\n",
    "docs_only=true\nmode=docs-only\nreason=docs-only\nextra=1\n",
    "docs_only=true\ndocs_only=true\nmode=docs-only\nreason=docs-only\n",
    "reason=docs-only\n",
    "not-an-assignment\n",
  ]) {
    assert.equal(parseClassifierOutputs(invalid), null, JSON.stringify(invalid));
  }
});

test("使用 base SHA 的分类器分类 #445 原始路径为 docs-only", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, {
    [BASE_CLASSIFIER_PATH]: CLASSIFIER_SOURCE,
    "packages/core/README.md": "# Core\n",
    "packages/core/USAGE.md": "# Core usage\n",
    "packages/editor/USAGE.md": "# Editor usage\n",
  });
  const base = commit(repo, "base with classifier");

  writeFiles(repo, {
    "packages/core/README.md": "# Core updated\n",
    "packages/core/USAGE.md": "# Core usage updated\n",
    "packages/editor/USAGE.md": "# Editor usage updated\n",
    ".changeset/slick-monkeys-send.md": "---\n---\n",
  });
  const head = commit(repo, "docs + empty changeset");

  const result = classifyWithBaseClassifier({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
  });
  assert.equal(result.docsOnly, true);
  assert.equal(result.mode, "docs-only");
  assert.equal(result.reason, "docs-only");
});

test("base 尚无分类脚本时回退完整检查，即使 head 新增了脚本", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, { "packages/core/README.md": "# Core\n" });
  const base = commit(repo, "base without classifier");

  writeFiles(repo, {
    "packages/core/README.md": "# Core updated\n",
    [BASE_CLASSIFIER_PATH]: CLASSIFIER_SOURCE,
  });
  const head = commit(repo, "docs and new classifier");

  assertFull(
    classifyWithBaseClassifier({
      root: repo,
      eventName: "pull_request",
      baseSha: base,
      headSha: head,
    }),
    BASE_CLASSIFIER_REASONS.missing,
  );
});

test("只执行 base 版本分类器，拒绝 head 中篡改后的分类脚本", (t) => {
  const repo = createRepo(t);
  const baseFixture = [
    'import { appendFileSync } from "node:fs";',
    'appendFileSync(process.env.GITHUB_OUTPUT, "docs_only=true\\nmode=docs-only\\nreason=base-marker\\n");',
    "",
  ].join("\n");
  const headFixture = [
    'import { appendFileSync } from "node:fs";',
    'appendFileSync(process.env.GITHUB_OUTPUT, "docs_only=false\\nmode=full\\nreason=head-marker\\n");',
    "",
  ].join("\n");

  writeFiles(repo, {
    [BASE_CLASSIFIER_PATH]: baseFixture,
    "docs/index.md": "# Docs\n",
  });
  const base = commit(repo, "base classifier marker");

  writeFiles(repo, {
    [BASE_CLASSIFIER_PATH]: headFixture,
    "docs/index.md": "# Docs updated\n",
  });
  const head = commit(repo, "head tampered classifier");

  const result = classifyWithBaseClassifier({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
  });
  assert.equal(result.docsOnly, true);
  assert.equal(result.reason, "base-marker");
});

test("提取失败、执行失败与输出无效均回退完整检查", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, {
    [BASE_CLASSIFIER_PATH]: CLASSIFIER_SOURCE,
    "packages/core/README.md": "# Core\n",
  });
  const base = commit(repo, "base");
  writeFiles(repo, { "packages/core/README.md": "# Core updated\n" });
  const head = commit(repo, "docs");

  const extractFailed = classifyWithBaseClassifier({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    gitRunner: (cwd, args) => {
      if (args[0] === "cat-file" && args[1] === "-t") return "blob\n";
      if (args[0] === "show") throw new Error("show failed");
      return git(cwd, args);
    },
  });
  assertFull(extractFailed, BASE_CLASSIFIER_REASONS.extractFailed);

  const execNonZero = classifyWithBaseClassifier({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    runNode: (_script, { env }) => {
      writeFileSync(env.GITHUB_OUTPUT, "docs_only=true\nmode=docs-only\nreason=docs-only\n");
      return { status: 2 };
    },
  });
  assertFull(execNonZero, BASE_CLASSIFIER_REASONS.execFailed);

  const execThrew = classifyWithBaseClassifier({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    runNode: () => {
      throw new Error("node failed");
    },
  });
  assertFull(execThrew, BASE_CLASSIFIER_REASONS.execFailed);

  for (const output of [
    "",
    "docs_only=true\nmode=docs-only\n",
    "docs_only=true\nmode=full\nreason=docs-only\n",
    "docs_only=true\nmode=docs-only\nreason=bad reason\n",
    "not-an-assignment\n",
  ]) {
    const invalidOutput = classifyWithBaseClassifier({
      root: repo,
      eventName: "pull_request",
      baseSha: base,
      headSha: head,
      runNode: (_script, { env }) => {
        writeFileSync(env.GITHUB_OUTPUT, output);
        return { status: 0 };
      },
    });
    assertFull(invalidOutput, BASE_CLASSIFIER_REASONS.invalidOutput);
  }
});

test("非 PR 与无效 SHA 直接回退完整检查", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, { [BASE_CLASSIFIER_PATH]: CLASSIFIER_SOURCE });
  const base = commit(repo, "base");

  assertFull(
    classifyWithBaseClassifier({
      root: repo,
      eventName: "workflow_dispatch",
      baseSha: base,
      headSha: base,
    }),
    "not-pull-request",
  );
  assertFull(
    classifyWithBaseClassifier({
      root: repo,
      eventName: "pull_request",
      baseSha: "not-a-sha",
      headSha: base,
    }),
    "missing-pr-shas",
  );
});

test("CLI 从 base SHA 执行分类器并写出 outputs，base 缺失时输出 full", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, {
    [BASE_CLASSIFIER_PATH]: CLASSIFIER_SOURCE,
    "packages/core/README.md": "# Core\n",
  });
  const base = commit(repo, "base");
  writeFiles(repo, {
    "packages/core/README.md": "# Core updated\n",
    ".changeset/docs-only.md": "---\n---\n",
  });
  const head = commit(repo, "docs");

  const outputPath = join(repo, "output-ok.txt");
  const okRun = spawnSync(
    process.execPath,
    [
      RUNNER_PATH,
      "--event-name",
      "pull_request",
      "--base",
      base,
      "--head",
      head,
      "--root",
      repo,
      "--github-output",
      outputPath,
    ],
    { encoding: "utf8", env: CLEAN_ENV },
  );
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.equal(
    readFileSync(outputPath, "utf8"),
    "docs_only=true\nmode=docs-only\nreason=docs-only\n",
  );

  const repoMissingBase = createRepo(t);
  writeFiles(repoMissingBase, { "docs/index.md": "# Docs\n" });
  const missingBase = commit(repoMissingBase, "base without script");
  writeFiles(repoMissingBase, { "docs/index.md": "# Docs updated\n" });
  const missingHead = commit(repoMissingBase, "docs");
  const missingOutput = join(repoMissingBase, "output-missing.txt");
  const missingRun = spawnSync(
    process.execPath,
    [
      RUNNER_PATH,
      "--event-name",
      "pull_request",
      "--base",
      missingBase,
      "--head",
      missingHead,
      "--root",
      repoMissingBase,
      "--github-output",
      missingOutput,
    ],
    { encoding: "utf8", env: CLEAN_ENV },
  );
  assert.equal(missingRun.status, 0, missingRun.stderr);
  assert.equal(
    readFileSync(missingOutput, "utf8"),
    "docs_only=false\nmode=full\nreason=base-classifier-missing\n",
  );
});
