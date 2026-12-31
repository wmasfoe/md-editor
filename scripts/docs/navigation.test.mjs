import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkNavigation } from "./navigation.mjs";

function fixture(t, contents) {
  const root = mkdtempSync(join(tmpdir(), "inkpoint-doc-navigation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relative, source] of Object.entries(contents)) {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return root;
}

test("仓库文档相对链接、锚点和目录入口覆盖全部有效", () => {
  const { problems, files, reachable } = checkNavigation();
  assert.deepEqual(problems, [], problems.join("\n"));
  assert.equal(reachable, files);
});

test("验证引用式链接、目录入口、Unicode 重复锚点、HTML 片段、演示和附件", (t) => {
  const root = fixture(t, {
    "docs/index.md": "[组](./review/)；[源文件](../src/example.ts)",
    "docs/review/index.md": "[演示组](./demo/README.md)",
    "docs/review/demo/README.md": [
      "[示例][spec]；[第二个标题](./例子%20A.md#中文标题-1)；[HTML 锚点](./例子%20A.md#custom)",
      "![截图][image]；[复验脚本](./verify.mjs)",
      "",
      '[spec]: <./例子 A.md#中文标题> "示例标题"',
      "[image]: ./capture.png",
      "",
      "~~~md",
      '[虚拟链接](./not-an-asset) <img src="untracked.png">',
      "~~~",
      "",
      "行内代码 `[链接](./also-fake.md)` 和外部链接 <https://example.invalid/path>。",
    ].join("\n"),
    "docs/review/demo/例子 A.md": [
      "# [中文](https://example.invalid)**标题**",
      "# 中文标题",
      '<a name="custom"></a>',
      '<img src="./capture.png">',
      "",
      "连续  空格",
      "-----------",
      "",
      "[当前文档标题](#连续--空格)",
    ].join("\n"),
    "docs/review/demo/capture.png": "attachment",
    "docs/review/demo/verify.mjs": "export {};",
    "src/example.ts": "export {};",
  });
  assert.deepEqual(checkNavigation(root), { problems: [], files: 6, markdown: 4, reachable: 6 });
});

test("报告路径、锚点、索引漏列和遗漏附件，普通文章的链接不能代替目录", (t) => {
  const root = fixture(t, {
    "docs/index.md": "[目录](./guide/index.md)",
    "docs/guide/index.md": "[正文](./entry.md)",
    "docs/guide/entry.md": [
      "[可打开但漏列](./note.md#section)",
      "[错误锚点](./note.md#misspelled)",
      "[越界](../../../../outside.md)",
      "[坏编码](./x%ZZ.md)",
      "![附件目标缺失](./missing.png)",
    ].join("\n\n"),
    "docs/guide/note.md": "# Section",
    "docs/guide/orphan.png": "attachment",
  });
  assert.deepEqual(checkNavigation(root).problems, [
    "docs/guide/entry.md:3 找不到标题或 HTML 锚点 ./note.md#misspelled",
    "docs/guide/entry.md:5 链接超出仓库 ../../../../outside.md",
    "docs/guide/entry.md:7 无法解码链接 ./x%ZZ.md",
    "docs/guide/entry.md:9 找不到链接目标 ./missing.png",
    "docs/guide/index.md:1 索引漏列 docs/guide/note.md",
    "docs/guide/index.md:1 文档入口无法到达附件 docs/guide/orphan.png",
  ]);
});
