/**
 * @file consumer-cases.test.mjs
 * @description 消费用例入口回归：内置用例结构、集成扩展目录加载、重复/畸形用例报错。
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConsumerCases } from "./consumer-cases.mjs";
import { negativeCases as removed } from "./consumer-cases/removed-exports.mjs";
import { caseApplies } from "./consumer-verification.mjs";

test("旧导出按名称逐一检查，即使整个子入口丢失也不得跳过或接受模块缺失诊断", async () => {
  const { negativeCases } = await loadConsumerCases();
  const roots = [{ id: "@md-editor/core" }, { id: "@md-editor/editor" }];
  const counts = new Map();
  for (const item of removed) {
    assert.ok(negativeCases.includes(item), item.id);
    const namedImport = item.source.match(
      /^import\s+(type\s+)?\{\s*(\w+)\s*\}\s*from\s*"([^"]+)";\s*$/u,
    );
    assert.ok(namedImport, item.id);
    const [, typeOnly, name, entry] = namedImport;
    const phase = entry === "@md-editor/editor/react/testing" ? "react" : "non-react";
    assert.ok(caseApplies(item, phase, roots), item.id);
    assert.deepEqual(item.expectedDiagnosticCodes, [2305, 2724]);
    assert.equal(item.expectedMessageIncludes, name);
    if (!typeOnly) {
      assert.deepEqual(item.runtimeImport, { entry, exportName: name });
    }
    counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(counts), {
    "@md-editor/core": 8,
    "@md-editor/editor": 10,
    "@md-editor/editor/internals": 8,
    "@md-editor/editor/react/testing": 2,
  });
  assert.equal(removed.filter((item) => item.runtimeImport).length, 5);
});

test("内置消费用例同时覆盖无 React 与 React 阶段的正负消费", async () => {
  const { positiveCases, negativeCases } = await loadConsumerCases();
  assert.ok(positiveCases.some((item) => item.phase === "non-react"));
  assert.ok(positiveCases.some((item) => item.phase === "react"));
  assert.ok(
    positiveCases.some(
      (item) =>
        item.phase === "non-react" &&
        item.requires?.includes("@md-editor/editor") &&
        item.source.includes("@md-editor/editor"),
    ),
  );
  assert.ok(
    positiveCases.some(
      (item) =>
        item.phase === "react" &&
        item.source.includes("CodeMirrorEditorProps") &&
        item.source.includes("<CodeMirrorEditor"),
    ),
  );
  const reactPropsNegative = negativeCases.find(
    (item) => item.phase === "react" && item.runtimeImport?.exportName === "CodeMirrorEditorProps",
  );
  assert.ok(reactPropsNegative, "React 负向用例缺失");
  assert.deepEqual(reactPropsNegative.expectedDiagnosticCodes, [2693]);
  assert.equal(reactPropsNegative.runtimeImport.entry, "@md-editor/editor/react");
});

test("扩展目录中的新 API 正负用例无需改 verify.mjs 即可加载", async () => {
  const directory = mkdtempSync(join(tmpdir(), "inkpoint-consumer-cases-"));
  try {
    writeFileSync(
      join(directory, "extra.mjs"),
      `export default {
  positiveCases: [{
    id: "extra-positive",
    phase: "react",
    requires: ["@md-editor/editor/react"],
    source: "export const value = 1;",
  }],
  negativeCases: [{
    id: "extra-negative",
    phase: "non-react",
    source: "import type { X } from \\"@md-editor/core\\"; void X;",
    expectedDiagnosticCodes: 2693,
  }],
};
`,
    );
    const { positiveCases, negativeCases } = await loadConsumerCases({ directory });
    assert.deepEqual(
      positiveCases.map((item) => item.id),
      ["extra-positive"],
    );
    assert.deepEqual(
      negativeCases.map((item) => item.id),
      ["extra-negative"],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("重复 id 或畸形用例会直接失败，不得静默跳过", async () => {
  const duplicateDirectory = mkdtempSync(join(tmpdir(), "inkpoint-consumer-cases-dup-"));
  const invalidDirectory = mkdtempSync(join(tmpdir(), "inkpoint-consumer-cases-invalid-"));
  try {
    writeFileSync(
      join(duplicateDirectory, "duplicate.mjs"),
      `export default {
  positiveCases: [
    { id: "same", phase: "non-react", source: "export {};" },
    { id: "same", phase: "react", source: "export {};" },
  ],
};
`,
    );
    await assert.rejects(
      () => loadConsumerCases({ directory: duplicateDirectory }),
      /duplicate consumer case id: same/u,
    );
    writeFileSync(
      join(invalidDirectory, "invalid.mjs"),
      `export default { positiveCases: [{ id: "bad", phase: "browser", source: "x" }] };`,
    );
    await assert.rejects(
      () => loadConsumerCases({ directory: invalidDirectory }),
      /phase must be one of/u,
    );
  } finally {
    rmSync(duplicateDirectory, { recursive: true, force: true });
    rmSync(invalidDirectory, { recursive: true, force: true });
  }
});
