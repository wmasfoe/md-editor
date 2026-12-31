/**
 * @file removed-api-scan.test.mjs
 * @description 已删 API 扫描门禁的自证测试。
 *
 * 用不同路径和标记的测试内容验证归档范围，同时检查当前仓库。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  REMOVED_API,
  findRemovedApiReferences,
  findRemovedApiReferencesInFile,
  scanTargets,
} from "./removed-api-scan.mjs";

test("当前仓库没有已删 API 的残留引用", () => {
  const violations = findRemovedApiReferences();
  assert.deepEqual(
    violations,
    [],
    `以下位置仍在教已删除的 API：\n${violations
      .map((v) => `${v.file}:${v.line} → ${v.id}（应改为 ${v.replacement}）`)
      .join("\n")}`,
  );
});

test("登记表覆盖本轮与上轮删掉的对外标识符", () => {
  const ids = REMOVED_API.map((entry) => entry.id);
  for (const expected of ["renderer.use", "renderer.setPlugins", "plugin-sdk/mdx"]) {
    assert.ok(ids.includes(expected), `登记表缺少 ${expected}，该删除项会重新变成盲区`);
  }
});

test("扫描范围包含根 README 与 docs（此前的盲区）", () => {
  const targets = scanTargets();
  assert.ok(targets.includes("README.md"), "根 README 必须纳入扫描");
  assert.ok(targets.includes("README_ZH.md"), "中文根 README 必须纳入扫描");
  assert.ok(
    targets.some((file) => file.startsWith("docs/agent/")),
    "docs 目录必须纳入扫描",
  );
  assert.ok(
    targets.some((file) => file.startsWith("packages/editor/src/")),
    "公开包的 src 注释必须纳入扫描",
  );
});

test("每条登记项都有替代写法（不允许只说“删了”而不给出路）", () => {
  for (const entry of REMOVED_API) {
    assert.ok(entry.replacement?.length > 0, `${entry.id} 缺少 replacement 指引`);
  }
});

test("归档标记仅豁免明确标记的历史 Markdown，不影响现行文档与归档源码", () => {
  const marker = "<!-- docs-archive: historical -->";
  const content = "`renderer.use(example)`";
  const archived = "docs/agent/archive/specs/old.md";

  assert.deepEqual(findRemovedApiReferencesInFile(archived, `${marker}\n\n${content}`), []);
  for (const [file, source] of [
    [archived, content],
    [archived, `# 标题\n${marker}\n${content}`],
    ["docs/agent/archive/specs/index.md", `${marker}\n${content}`],
    ["docs/agent/archive/specs/example.ts", `${marker}\n${content}`],
    ["docs/agent/specs/current.md", `${marker}\n${content}`],
    ["docs/agent/archive-other/old.md", `${marker}\n${content}`],
    ["docs/agent/status/snapshot.md", `历史快照\n${content}`],
  ]) {
    const violations = findRemovedApiReferencesInFile(file, source);
    assert.equal(violations.length, 1, file);
    assert.equal(violations[0].id, "renderer.use");
  }
});
