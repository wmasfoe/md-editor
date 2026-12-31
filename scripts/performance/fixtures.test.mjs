import assert from "node:assert/strict";
import test from "node:test";

import {
  INPUT_CHARACTERS,
  buildFixtures,
  createMixedDocument,
  selectFixtures,
} from "./fixtures.mjs";

test("夹具包含短文、3k 与更长混合文档三档", () => {
  const fixtures = buildFixtures();
  assert.deepEqual(
    fixtures.map((fixture) => fixture.id),
    ["short", "mixed-3k", "mixed-long"],
  );
  const short = fixtures[0];
  const mixed3k = fixtures[1];
  const mixedLong = fixtures[2];
  assert.ok(short.lines < 20, "短文应保持短小");
  assert.ok(mixed3k.lines > 3_000, `3k 文档行数不足：${mixed3k.lines}`);
  assert.ok(mixed3k.characters > 30_000);
  assert.ok(
    mixedLong.lines > mixed3k.lines * 1.5,
    `更长文档应明显长于 3k：${mixedLong.lines} vs ${mixed3k.lines}`,
  );
});

test("混合文档确定性且覆盖中英日文、代码块、表格与列表", () => {
  const first = createMixedDocument(60);
  const second = createMixedDocument(60);
  assert.equal(first, second);
  assert.match(first, /中文内容/u);
  assert.match(first, /日本語のテキスト/u);
  assert.match(first, /English paragraph/u);
  assert.match(first, /```ts/u);
  assert.match(first, /\| :--- \| :---: \| ---: \|/u);
  assert.match(first, /- list item/u);
});

test("输入字符样本覆盖 ASCII、中文、日文与 emoji", () => {
  const joined = INPUT_CHARACTERS.join("");
  assert.match(joined, /[a-z]/u);
  assert.match(joined, /中/u);
  assert.match(joined, /日/u);
  assert.match(joined, /🙂/u);
});

test("selectFixtures 按 id 选择并拒绝未知 id", () => {
  const selected = selectFixtures(["short"]);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, "short");
  assert.throws(() => selectFixtures(["unknown"]), /未知测量文档夹具/u);
});
