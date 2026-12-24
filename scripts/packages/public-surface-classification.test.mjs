/**
 * @file public-surface-classification.test.mjs
 * @description 导出种类分类回归：显式 type-only 的重导出/别名链必须按 type 计，
 * 普通类/枚举仍为 both，值与类型合并声明保持 both，JSX/TSX 模块必须能正常解析。
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectPublicSurface } from "./public-surface.mjs";

function writeFixture(root, files) {
  for (const [name, contents] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, contents);
  }
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "inkpoint-public-surface-"));
  writeFixture(root, {
    "tsconfig.base.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        lib: ["ES2022", "DOM"],
        module: "ESNext",
        moduleResolution: "Bundler",
        allowImportingTsExtensions: true,
        strict: true,
        skipLibCheck: true,
      },
    }),
    "source.ts": `export interface Props { readonly label: string }
export type Alias = string;
export class Widget {}
export enum Mode { On, Off }
export const value = 1;
export function helper(): number { return value; }
export const dual = 1;
export type dual = { readonly marker: true };
`,
    "mixed.ts": `export {
  Props,
  type Props as ExplicitProps,
  type Widget as TypeWidget,
  type Mode as TypeMode,
  Widget,
  Mode,
  value as renamedValue,
  helper,
  type Alias as RenamedAlias,
  type value as TypeValue,
} from "./source.ts";
`,
    "component.tsx": `export interface ComponentProps { readonly title: string }
export function Component(): null { return null; }
`,
    "react-entry.ts": `export { Component, type ComponentProps } from "./component";
`,
    "chain.ts": `export type { Widget as ChainedWidget } from "./mixed.ts";
export { ExplicitProps, TypeWidget, TypeMode, RenamedAlias, TypeValue } from "./mixed.ts";
`,
    "imported.ts": `import type { Widget as ImportedWidget, Props as ImportedProps } from "./source.ts";
export type { ImportedWidget };
export { ImportedProps };
`,
    "star.ts": `export type * from "./source.ts";
`,
    "normal-star.ts": `export * from "./source.ts";
`,
    "star-of-star.ts": `export * from "./star.ts";
`,
    "both-star.ts": `export type * from "./source.ts";
export * from "./source.ts";
`,
    "type-star-explicit.ts": `export type * from "./source.ts";
export { Widget } from "./source.ts";
`,
  });
  const entries = [
    ["fixture/source", "source.ts"],
    ["fixture/mixed", "mixed.ts"],
    ["fixture/react-entry", "react-entry.ts"],
    ["fixture/chain", "chain.ts"],
    ["fixture/imported", "imported.ts"],
    ["fixture/star", "star.ts"],
    ["fixture/normal-star", "normal-star.ts"],
    ["fixture/star-of-star", "star-of-star.ts"],
    ["fixture/both-star", "both-star.ts"],
    ["fixture/type-star-explicit", "type-star-explicit.ts"],
  ].map(([id, file]) => ({ id, file: join(root, file), root }));
  return { root, entries };
}

test("分类：显式 type-only 重导出、别名链与 TSX 模块都不再误算为运行时值", () => {
  const fixture = createFixture();
  try {
    const { surface, problems } = collectPublicSurface({
      root: fixture.root,
      entries: fixture.entries,
    });
    assert.deepEqual(problems, []);
    const kinds = (entryId) =>
      Object.fromEntries(surface[entryId].map((item) => [item.name, item.kind]));

    assert.deepEqual(kinds("fixture/source"), {
      Alias: "type",
      Mode: "both",
      Props: "type",
      Widget: "both",
      dual: "both",
      helper: "value",
      value: "value",
    });
    assert.deepEqual(kinds("fixture/mixed"), {
      ExplicitProps: "type",
      Mode: "both",
      Props: "type",
      RenamedAlias: "type",
      TypeMode: "type",
      TypeValue: "type",
      TypeWidget: "type",
      Widget: "both",
      helper: "value",
      renamedValue: "value",
    });
    assert.deepEqual(kinds("fixture/react-entry"), {
      Component: "value",
      ComponentProps: "type",
    });
    assert.deepEqual(kinds("fixture/chain"), {
      ChainedWidget: "type",
      ExplicitProps: "type",
      RenamedAlias: "type",
      TypeMode: "type",
      TypeValue: "type",
      TypeWidget: "type",
    });
    assert.deepEqual(kinds("fixture/imported"), {
      ImportedProps: "type",
      ImportedWidget: "type",
    });
    const sourceKinds = kinds("fixture/source");
    for (const entryId of ["fixture/star", "fixture/star-of-star"]) {
      const starKinds = kinds(entryId);
      assert.deepEqual(Object.keys(starKinds).toSorted(), Object.keys(sourceKinds).toSorted());
      assert.deepEqual(
        Object.values(starKinds),
        Object.keys(starKinds).map(() => "type"),
      );
    }
    // 反例：普通 export * 不能被误降级为纯类型，类/枚举仍保持 both。
    assert.deepEqual(kinds("fixture/normal-star"), sourceKinds);
    // 同名同时有 type * 与普通 export * 时，运行时路径优先。
    assert.deepEqual(kinds("fixture/both-star"), sourceKinds);
    assert.deepEqual(kinds("fixture/type-star-explicit"), {
      Alias: "type",
      Mode: "type",
      Props: "type",
      Widget: "both",
      dual: "type",
      helper: "type",
      value: "type",
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
