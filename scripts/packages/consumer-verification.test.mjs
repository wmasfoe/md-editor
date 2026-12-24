/**
 * @file consumer-verification.test.mjs
 * @description verify.mjs 辅助函数回归：阶段入口选择、用例适用性、消费者源码与运行时导出推导。
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  caseApplies,
  createTypedConsumerSource,
  expectedRuntimeExports,
  selectPhaseEntries,
} from "./consumer-verification.mjs";

const entries = [
  { id: "@md-editor/core" },
  { id: "@md-editor/editor" },
  { id: "@md-editor/editor/react" },
  { id: "@md-editor/editor/react/testing" },
];

test("无 React 阶段包含 editor 根入口，只排除 React 适配层", () => {
  assert.deepEqual(
    selectPhaseEntries(entries, "non-react").map((entry) => entry.id),
    ["@md-editor/core", "@md-editor/editor"],
  );
  assert.deepEqual(
    selectPhaseEntries(entries, "react").map((entry) => entry.id),
    entries.map((entry) => entry.id),
  );
});

test("用例按 phase 与 requires 筛选", () => {
  const nonReactEntries = selectPhaseEntries(entries, "non-react");
  assert.equal(
    caseApplies(
      { phase: "non-react", requires: ["@md-editor/editor"] },
      "non-react",
      nonReactEntries,
    ),
    true,
  );
  assert.equal(
    caseApplies(
      { phase: "non-react", requires: ["@md-editor/editor/react"] },
      "non-react",
      nonReactEntries,
    ),
    false,
  );
  assert.equal(
    caseApplies({ phase: "react", requires: ["@md-editor/editor/react"] }, "react", entries),
    true,
  );
  assert.equal(caseApplies({ phase: "react", requires: [] }, "non-react", nonReactEntries), false);
});

test("生成消费者对值/双重符号做实际使用，对纯类型只用 import type", () => {
  const source = createTypedConsumerSource([
    {
      id: "@md-editor/editor/react",
      exports: [
        { name: "CodeMirrorEditor", kind: "value" },
        { name: "CodeMirrorEditorProps", kind: "type" },
        { name: "Widget", kind: "both" },
      ],
    },
  ]);
  assert.match(source, /import \* as api0 from "@md-editor\/editor\/react";/u);
  assert.match(source, /void api0\["CodeMirrorEditor"\];/u);
  assert.match(source, /void api0\["Widget"\];/u);
  assert.match(
    source,
    /import type \{ CodeMirrorEditorProps as __type0_CodeMirrorEditorProps \} from "@md-editor\/editor\/react";/u,
  );
  assert.doesNotMatch(source, /void api0\["CodeMirrorEditorProps"\];/u);
});

test("运行时导出只包含 value/both，排除纯 type", () => {
  assert.deepEqual(
    expectedRuntimeExports([
      { name: "Zed", kind: "value" },
      { name: "Props", kind: "type" },
      { name: "Widget", kind: "both" },
    ]),
    ["Widget", "Zed"],
  );
});
