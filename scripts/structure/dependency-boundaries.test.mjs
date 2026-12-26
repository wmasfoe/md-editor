import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runChecks } from "./check.mjs";

function check(files) {
  const root = mkdtempSync(join(tmpdir(), "dependency-boundaries-"));
  try {
    for (const [path, text] of Object.entries({
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: {
          moduleResolution: "Bundler",
          module: "ESNext",
          paths: {
            "~ui/*": ["./packages/app-ui/src/*"],
            "~react": ["./packages/editor/src/react"],
          },
        },
      }),
      "packages/editor/tsconfig.json": '{"extends":"../../tsconfig.base.json"}',
      "packages/app-ui/src/index.ts": "export interface Props {}",
      "packages/editor/src/react/index.ts": "export interface EditorProps {}",
      "packages/editor/src/index.ts": "export const editor = true;",
      "packages/plugin-host/src/index.ts": "export interface Host {}",
      "packages/editor/tests/helper.ts": "export const x = 1;",
      ...files,
    })) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return runChecks({ root, phase: "pr3" }).failures;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [path, source] of [
  ["editor/src/relative.ts", 'export type { Props } from "../../app-ui/src/index.js";'],
  ["editor/src/alias.ts", 'import type { Props } from "~ui/index";'],
  ["editor/src/dynamic.ts", "const load = () => import(/* chunk */ `~ui/index`);"],
  ["editor/src/inline.ts", 'type Props = import("~ui/index").Props;'],
  ["editor/src/view.ts", 'export * from "./react";'],
  ["editor/src/bridge.ts", 'export type * from "~react";'],
  ["editor/src/types.ts", 'import type { ReactNode } from "react";'],
  ["editor/src/host.ts", 'export * from "@md-editor/plugin-host/mdx";'],
  ["editor/src/leak.ts", 'export * from "../tests/helper";'],
  ["editor/src/react/app.ts", 'export * from "~ui/index";'],
  ["core/src/headless.ts", 'export * from "../../editor/src";'],
  ["core/src/view.ts", 'type View = import("@codemirror/view").EditorView;'],
  ["core/src/sdk.ts", 'export type * from "@md-editor/plugin-sdk/syntax";'],
  ["core/src/desktop.ts", 'export * from "../../../apps/desktop/src/controller";'],
  ["core/src/react.ts", 'import "react/jsx-runtime";'],
  ["editor/src/react/native.ts", 'import "@tauri-apps/api/core";'],
  ["editor/src/react/ai.ts", 'import { type Provider } from "@md-editor/ai";'],
  ["editor/src/nested/forward.ts", 'export * as internal from "@md-editor/editor/testing";'],
  ["editor/src/testing.ts", 'import "../tests/helper";'],
  ["shared/src/editor.ts", 'export type * from "@md-editor/editor";'],
  ["plugin-sdk/src/nested/core.ts", 'export * as core from "@md-editor/core";'],
  ["plugin-sdk/src/nested/plugins.ts", 'export * from "@md-editor/syntax-plugins";'],
  ["plugin-sdk/src/host.ts", 'export type { Host } from "../../plugin-host/src";'],
  ["syntax-plugins/src/lazy.ts", 'const load = () => import("../../editor/src/react");'],
]) {
  test(`生产依赖不得越层：${path}`, () => {
    const file = `packages/${path}`;
    const failures = check({ [file]: source });
    assert.ok(
      failures.some((failure) => failure.includes(file)),
      failures.join("\n"),
    );
  });
}

test("测试夹具、React 适配层、合法 SDK 与注释字符串不误报", () => {
  const failures = check({
    "packages/core/src/index.ts": 'export type * from "@md-editor/shared/mdx";',
    "packages/editor/src/testing.ts": "export interface Probe {}",
    "packages/editor/src/react/testing.ts": 'export type { Probe } from "../testing";',
    "packages/editor/src/react/adapter.ts": 'import "react/jsx-runtime"; export * from "../index";',
    "packages/editor/src/ports.ts": 'export type * from "@md-editor/plugin-sdk/syntax";',
    "packages/editor/tests/app.test.ts": 'import "@md-editor/app-ui";',
    "packages/plugin-sdk/src/syntax.ts": 'import type { EditorView } from "@codemirror/view";',
    "packages/syntax-plugins/src/index.ts": 'import "@md-editor/plugin-sdk";',
    "packages/syntax-plugins/tests/editor.test.ts": 'import "@md-editor/editor/react";',
    "packages/editor/src/example.ts": `// import "@md-editor/app-ui";
      const example = 'export * from "@md-editor/i18n"';`,
  });
  assert.deepEqual(
    failures.filter((item) => item.includes("packages/") && item.includes(".ts:")),
    [],
  );
});

test("运行时模块名保留为静态检查边界，同一文件的字面量违规仍被定位", () => {
  const file = "packages/editor/src/runtime-loaders.ts";
  const computed = `
    const name = "@md-editor/app-ui";
    const v = "~ui/index";
    export const load = (leaf: string) => import(\`~ui/\${leaf}\`);
    export const loadLegacy = (leaf: string) => require("~ui/" + leaf);
    export const fromName = () => import(name);
    export const fromVariable = () => require(v);
  `;

  // 最小夹具缺少与依赖无关的结构输入，只核对该生产文件的诊断。
  const findings = (source) =>
    check({ [file]: source }).filter((failure) => failure.includes(`${file}:`));
  assert.deepEqual(findings(computed), []);
  assert.deepEqual(
    findings(
      computed +
        '\nexport const staticImport = () => import("@md-editor/app-ui");' +
        "\nexport const staticRequire = () => require(`~ui/index`);",
    ).map((finding) => finding.replace(/: .* → /u, ": ")),
    [
      `[editorIndependence] ${file}: @md-editor/app-ui`,
      `[editorIndependence] ${file}: ~ui/index (@md-editor/app-ui/index)`,
    ],
  );
});
