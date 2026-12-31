/**
 * @file classify-pr-changes.test.mjs
 * @description PR 改动分类器回归测试：覆盖 #445 原始路径、混改、重命名、删除、
 * 特殊路径、未知路径、分类失败、不完整历史与非 PR 场景。
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MODE_DOCS_ONLY,
  MODE_FULL,
  classifyChangedPaths,
  classifyRepositoryChanges,
  isDocumentationPath,
  parseNameStatusZ,
} from "./classify-pr-changes.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./classify-pr-changes.mjs", import.meta.url));

const PR_445_ENTRIES = [
  { status: "A", path: ".changeset/slick-monkeys-send.md" },
  { status: "M", path: "packages/core/README.md" },
  { status: "M", path: "packages/core/USAGE.md" },
  { status: "M", path: "packages/editor/USAGE.md" },
];

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), "classify-pr-ci-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "ci-test@example.com"]);
  git(repo, ["config", "user.name", "CI Test"]);
  return repo;
}

function writeFiles(repo, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(repo, relative);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
}

function commit(repo, message) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function assertFull(result, expectedPath) {
  assert.equal(result.mode, MODE_FULL);
  assert.equal(result.docsOnly, false);
  if (expectedPath) {
    assert.ok(
      result.disallowedPaths.includes(expectedPath),
      `expected disallowed path ${expectedPath}, got ${JSON.stringify(result.disallowedPaths)}`,
    );
  }
}

test("#445 的原始路径（包文档 + 空 changeset）分类为 docs-only", () => {
  const result = classifyChangedPaths(PR_445_ENTRIES);
  assert.equal(result.mode, MODE_DOCS_ONLY);
  assert.equal(result.docsOnly, true);
  assert.equal(result.reason, "docs-only");
  assert.deepEqual(result.disallowedPaths, []);
});

test("常规说明文档白名单覆盖 docs、根文档、包/应用 README/USAGE 与 changeset Markdown", () => {
  const allowed = [
    "docs/index.md",
    "docs/human/privacy.md",
    "docs/with space.md",
    "docs/中文路径.md",
    "README.md",
    "README_ZH.md",
    "CONTRIBUTING.md",
    "USAGE.md",
    "packages/core/README.md",
    "packages/editor/USAGE.md",
    "packages/shared/README_EN.md",
    "apps/desktop/README.md",
    "apps/utools/USAGE.md",
    ".changeset/README.md",
    ".changeset/empty-docs.md",
  ];
  for (const path of allowed) {
    assert.equal(isDocumentationPath(path), true, `${path} should be documentation`);
  }
});

test("fixtures、运行时资源、配置、源码与非 Markdown 资源都不会被误当作纯文档", () => {
  const rejected = [
    "docs/fixtures/example.md",
    "docs/__fixtures__/example.md",
    "docs/tests/example.md",
    "docs/assets/diagram.png",
    "docs/guide.mdx",
    "docs/.hidden.md",
    "apps/desktop/fixtures/quicklook-sample.md",
    "apps/desktop/e2e/fixtures/demo-00-owner-repro.md",
    "apps/desktop/src-tauri/binaries/README.md",
    "packages/core/tests/fixtures/README.md",
    "packages/editor/src/index.ts",
    "scripts/mermaid-p0/README.md",
    ".changeset/config.json",
    "package.json",
    ".github/workflows/build-desktop.yml",
    "unknown/README.md",
    "README.mdx",
    "docs/../packages/editor/src/index.ts",
    "docs//double-slash.md",
    "/docs/absolute.md",
    "docs/backslash\\name.md",
    "docs/line\nbreak.md",
    "docs/tab\tname.md",
  ];
  for (const path of rejected) {
    assert.equal(isDocumentationPath(path), false, `${path} must not be documentation`);
    assertFull(classifyChangedPaths([path]), path);
  }
});

test("混合改动（文档 + 任意代码/配置/未知路径）必须回退完整检查", () => {
  for (const extra of [
    "packages/core/src/index.ts",
    "package.json",
    ".github/workflows/build-desktop.yml",
    "apps/desktop/fixtures/quicklook-sample.md",
  ]) {
    assertFull(classifyChangedPaths([...PR_445_ENTRIES, { status: "M", path: extra }]), extra);
  }
});

test("重命名同时检查旧路径与新路径，源码改名成文档不能绕过", () => {
  const sourceToDoc = classifyChangedPaths([
    { status: "R100", previousPath: "packages/core/src/index.ts", path: "docs/index.md" },
  ]);
  assertFull(sourceToDoc, "packages/core/src/index.ts");

  const docToSource = classifyChangedPaths([
    { status: "R100", previousPath: "docs/old.md", path: "packages/core/src/index.ts" },
  ]);
  assertFull(docToSource, "packages/core/src/index.ts");

  const docToDoc = classifyChangedPaths([
    { status: "R100", previousPath: "docs/old.md", path: "docs/new.md" },
  ]);
  assert.equal(docToDoc.mode, MODE_DOCS_ONLY);

  const fixtureToDoc = classifyChangedPaths([
    { status: "R100", previousPath: "docs/fixtures/old.md", path: "docs/new.md" },
  ]);
  assertFull(fixtureToDoc, "docs/fixtures/old.md");
});

test("删除源码/未知路径回退完整检查，删除文档保留 docs-only", () => {
  assertFull(
    classifyChangedPaths([{ status: "D", path: "packages/core/src/index.ts" }]),
    "packages/core/src/index.ts",
  );
  const deletedDoc = classifyChangedPaths([{ status: "D", path: "docs/old.md" }]);
  assert.equal(deletedDoc.mode, MODE_DOCS_ONLY);
});

test("parseNameStatusZ 正确处理 -z 下的重命名、删除与含空格/Unicode 路径", () => {
  const output = [
    "A",
    "docs/new file.md",
    "M",
    "docs/中文.md",
    "D",
    "docs/deleted.md",
    "R100",
    "docs/old.md",
    "docs/new.md",
    "C075",
    "packages/core/README.md",
    "docs/copied.md",
    "",
  ].join("\0");
  assert.deepEqual(parseNameStatusZ(output), [
    { status: "A", path: "docs/new file.md" },
    { status: "M", path: "docs/中文.md" },
    { status: "D", path: "docs/deleted.md" },
    { status: "R100", previousPath: "docs/old.md", path: "docs/new.md" },
    {
      status: "C075",
      previousPath: "packages/core/README.md",
      path: "docs/copied.md",
    },
  ]);
  assert.deepEqual(parseNameStatusZ(""), []);
  assert.throws(() => parseNameStatusZ("R100\0only-old\0"), /Truncated rename\/copy entry/u);
  assert.throws(() => parseNameStatusZ("Q\0docs/a.md\0"), /Unsupported git diff status/u);
});

test("真实 git 仓库：merge-base diff 分类、重命名旧路径、删除与文档重命名", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, {
    "packages/core/README.md": "# Core\n",
    "packages/editor/USAGE.md": "# Editor usage\n",
    "docs/index.md": "# Docs\n",
    "packages/core/src/index.ts": "export const value = 1;\n",
    "packages/editor/tests/fixtures/README.md": "# Fixture\n",
  });
  const base = commit(repo, "base");

  writeFiles(repo, {
    "packages/core/README.md": "# Core updated\n",
    "packages/editor/USAGE.md": "# Editor usage updated\n",
    ".changeset/empty-docs.md": "---\n---\n",
  });
  const docsHead = commit(repo, "docs only");
  const docsResult = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: docsHead,
  });
  assert.equal(docsResult.mode, MODE_DOCS_ONLY);

  git(repo, ["mv", "packages/core/src/index.ts", "docs/renamed-from-source.md"]);
  const renameToDocHead = commit(repo, "rename source to doc");
  assertFull(
    classifyRepositoryChanges({
      root: repo,
      eventName: "pull_request",
      baseSha: docsHead,
      headSha: renameToDocHead,
    }),
    "packages/core/src/index.ts",
  );

  git(repo, ["mv", "docs/index.md", "docs/moved.md"]);
  const docRenameHead = commit(repo, "rename doc");
  const docRenameResult = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: renameToDocHead,
    headSha: docRenameHead,
  });
  assert.equal(docRenameResult.mode, MODE_DOCS_ONLY);

  writeFiles(repo, { "packages/core/src/index.ts": "export const value = 2;\n" });
  const addSourceHead = commit(repo, "add source again");
  git(repo, ["rm", "-q", "packages/core/src/index.ts"]);
  const deleteSourceHead = commit(repo, "delete source");
  assertFull(
    classifyRepositoryChanges({
      root: repo,
      eventName: "pull_request",
      baseSha: addSourceHead,
      headSha: deleteSourceHead,
    }),
    "packages/core/src/index.ts",
  );
});

test("非 PR 场景一律回退完整检查", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, { "packages/core/README.md": "# Core\n" });
  const base = commit(repo, "base");
  writeFiles(repo, { "packages/core/README.md": "# Core updated\n" });
  const head = commit(repo, "docs only");

  for (const eventName of ["workflow_dispatch", "push", "", undefined]) {
    const result = classifyRepositoryChanges({
      root: repo,
      eventName,
      baseSha: base,
      headSha: head,
    });
    assert.equal(result.mode, MODE_FULL);
    assert.equal(result.reason, "not-pull-request");
  }
});

test("不完整历史、缺失 SHA/commit、git 失败与 malformed diff 都回退完整检查", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, { "packages/core/README.md": "# Core\n" });
  const base = commit(repo, "base");
  writeFiles(repo, { "packages/core/README.md": "# Core updated\n" });
  const head = commit(repo, "docs only");

  const shallowResult = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    gitRunner: (_cwd, args) => {
      if (args[0] === "rev-parse" && args[1] === "--is-shallow-repository") return "true\n";
      return git(repo, args);
    },
  });
  assert.equal(shallowResult.mode, MODE_FULL);
  assert.equal(shallowResult.reason, "incomplete-history");

  const errorResult = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    gitRunner: () => {
      throw new Error("git unavailable");
    },
  });
  assert.equal(errorResult.mode, MODE_FULL);
  assert.equal(errorResult.reason, "classifier-error");

  const missingBase = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: "0".repeat(40),
    headSha: head,
  });
  assert.equal(missingBase.mode, MODE_FULL);
  assert.equal(missingBase.reason, "missing-base-or-head");

  const malformedDiff = classifyRepositoryChanges({
    root: repo,
    eventName: "pull_request",
    baseSha: base,
    headSha: head,
    gitRunner: (_cwd, args) => {
      if (args[0] === "rev-parse") return "false\n";
      if (args[0] === "cat-file") return "";
      if (args[0] === "merge-base") return `${base}\n`;
      if (args[0] === "diff") return "R100\0truncated\0";
      throw new Error(`unexpected git args: ${args.join(" ")}`);
    },
  });
  assert.equal(malformedDiff.mode, MODE_FULL);
  assert.equal(malformedDiff.reason, "classifier-error");

  assert.equal(classifyChangedPaths([]).mode, MODE_FULL);
  assert.equal(classifyChangedPaths([{ status: "Q", path: "docs/a.md" }]).mode, MODE_FULL);
});

test("CLI 输出 GitHub outputs，并在分类失败时 exit 0 输出 full 兜底", (t) => {
  const repo = createRepo(t);
  writeFiles(repo, { "packages/core/README.md": "# Core\n" });
  const base = commit(repo, "base");
  writeFiles(repo, { "packages/core/README.md": "# Core updated\n" });
  const head = commit(repo, "docs only");

  const outputFile = join(repo, "github-output.txt");
  const okRun = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      "--event-name",
      "pull_request",
      "--base",
      base,
      "--head",
      head,
      "--root",
      repo,
      "--github-output",
      outputFile,
    ],
    { encoding: "utf8" },
  );
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(
    readFileSync(outputFile, "utf8"),
    /docs_only=true\nmode=docs-only\nreason=docs-only\n/u,
  );

  const failureOutput = join(repo, "github-output-failure.txt");
  appendFileSync(failureOutput, "");
  const failedRun = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      "--event-name",
      "pull_request",
      "--base",
      "0".repeat(40),
      "--head",
      head,
      "--root",
      repo,
      "--github-output",
      failureOutput,
    ],
    { encoding: "utf8" },
  );
  assert.equal(failedRun.status, 0, failedRun.stderr);
  assert.match(
    readFileSync(failureOutput, "utf8"),
    /docs_only=false\nmode=full\nreason=missing-base-or-head\n/u,
  );

  const nonPrOutput = join(repo, "github-output-non-pr.txt");
  const nonPrRun = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      "--event-name",
      "workflow_dispatch",
      "--base",
      base,
      "--head",
      head,
      "--root",
      repo,
      "--github-output",
      nonPrOutput,
    ],
    { encoding: "utf8" },
  );
  assert.equal(nonPrRun.status, 0, nonPrRun.stderr);
  assert.match(
    readFileSync(nonPrOutput, "utf8"),
    /docs_only=false\nmode=full\nreason=not-pull-request\n/u,
  );
});
