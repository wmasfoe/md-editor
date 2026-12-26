import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONTRACT_PATH, contractDifference } from "./public-contracts.mjs";
import { REPO_ROOT, collectPublicSurface } from "./public-surface.mjs";

const model = `
  export type Block = { kind: "table"; headers?: readonly string[] } | { kind: "markdown" };
  export interface Receipt { readonly ok: boolean; next?: Receipt }
  export interface Unrelated { secret: number }
`;
const api = `
  import type { Block, Receipt as Result } from "./model";
  export interface Ports { insert(block: Block): Result }
  export function apply(block: Block) { return typeof block === "object"; }
  export class Tool { private state = 0; run(): number { return this.state; } }
`;

// 每次都在不同临时目录构造同名入口，确保路径、私有实现和未引用的声明不会污染快照。
function fixture(types = model, source = api, { second, subpaths = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "public-contract-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(
      join(root, "tsconfig.base.json"),
      JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          types: [],
          lib: ["ES2022"],
        },
      }),
    );
    const file = join(root, "src", "index.ts");
    writeFileSync(file, 'export * from "./barrel";');
    writeFileSync(
      join(root, "src", "barrel.ts"),
      'export { type Ports as PublicPorts, apply, Tool } from "./api";',
    );
    writeFileSync(join(root, "src", "api.ts"), source);
    writeFileSync(join(root, "src", "model.ts"), types);
    if (second) writeFileSync(join(root, "src", "second.ts"), second);
    const entries = [{ id: "fixture", file }];
    for (const [subpath, content] of Object.entries(subpaths)) {
      const subpathFile = join(root, "src", `${subpath}.ts`);
      writeFileSync(subpathFile, content);
      entries.push({ id: `fixture/${subpath}`, file: subpathFile });
    }
    const { surface, contracts, contractOrigins, problems } = collectPublicSurface({
      root,
      entries,
      includeContracts: true,
    });
    assert.deepEqual(problems, []);
    return { surface, contracts, contractOrigins };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const baseline = fixture();
for (const [label, types, source] of [
  ["删除被引用联合中的 table 分支", model.replace(/\{ kind: "table".*?\} \| /u, "")],
  ["可选成员改为必填", model.replace("headers?", "headers")],
  ["重导出引用的递归类型成员变化", model.replace("ok: boolean", "ok: string")],
  ["参数变化", model, api.replace("insert(block: Block)", "insert(block: string)")],
  ["返回值变化", model, api.replace("): Result", "): void")],
  ["推断返回值变化", model, api.replace('typeof block === "object"', "block.kind")],
  ["类公开成员变化", model, api.replace("run()", "stop()")],
]) {
  test(`同名同种导出的契约变化必须进入快照：${label}`, () => {
    const changed = fixture(types, source);
    assert.deepEqual(changed.surface, baseline.surface);
    assert.ok(contractDifference(baseline.contracts, changed.contracts, changed.contractOrigins));
  });
}

test("格式、注释、私有字段与函数体、无关类型、绝对目录不影响公开契约", () => {
  const changed = fixture(
    model.replace("secret: number", "secret: string").replaceAll('"', "'").replaceAll("; ", ";\n"),
    api
      .replace("insert(", "/* comment */ insert(   ")
      .replaceAll("state", "cache")
      .replace("this.cache", "123"),
  );
  assert.match(baseline.contracts, /kind: "table"/u);
  assert.match(baseline.contracts, /headers\?: readonly string\[\]/u);
  assert.deepEqual(changed.contracts, baseline.contracts);
  assert.doesNotMatch(
    JSON.stringify(changed),
    /public-contract-|node_modules|Unrelated|secret|cache/u,
  );
});

test("/internals 和 /testing 的独有声明由导出面跟踪，变动不影响正式签名", () => {
  const excluded = fixture(model, api, {
    subpaths: {
      internals: "export interface InternalProbe { state: string }",
      testing: "export interface TestProbe { state: string }",
    },
  });
  const changed = fixture(model, api, {
    subpaths: {
      internals: "export interface InternalProbe { state: number }",
      testing: "export interface NewTestProbe { state: number }",
    },
  });
  assert.deepEqual(excluded.surface, {
    ...baseline.surface,
    "fixture/internals": [{ name: "InternalProbe", kind: "type" }],
    "fixture/testing": [{ name: "TestProbe", kind: "type" }],
  });
  assert.deepEqual(changed.surface, {
    ...excluded.surface,
    "fixture/testing": [{ name: "NewTestProbe", kind: "type" }],
  });
  assert.equal(excluded.contracts, baseline.contracts);
  assert.equal(changed.contracts, excluded.contracts);
});

test("重导出的继承、typeof 与 import() 类型引用继续追踪实际成员", () => {
  for (const signature of [
    "export interface Ports extends Result {}",
    "export interface Ports { value: typeof witness } declare const witness: Result;",
    'export interface Ports { value: import("./model").Receipt }',
  ]) {
    const source = api.replace(
      "export interface Ports { insert(block: Block): Result }",
      signature,
    );
    assert.notEqual(
      fixture(model, source).contracts,
      fixture(model.replace("ok: boolean", "ok: string"), source).contracts,
      signature,
    );
  }
});

test("生成与比较都按稳定键处理具名属性，兼容原顺序的快照", () => {
  const nested = '{ readonly z: string; "a"?: { y: number; x: boolean } }';
  const reordered = '{ "a"?: { x: boolean; y: number }; readonly z: string }';
  const source = api.replace(
    "insert(block: Block): Result",
    `z: Block; insert(): Result; a: ${nested}`,
  );
  const updated = source.replace(
    `z: Block; insert(): Result; a: ${nested}`,
    `insert(): Result; a: ${reordered}; z: Block`,
  );
  const original = fixture(model, source);
  const changed = fixture(model, updated);
  assert.equal(changed.contracts, original.contracts);
  const legacy = original.contracts.replace(
    /export interface Ports \{[\s\S]+?^\}/mu,
    `export interface Ports {
    z: Block;
    insert(): Receipt;
    a: {
        readonly z: string;
        "a"?: {
            y: number;
            x: boolean;
        };
    };
}`,
  );
  assert.notEqual(legacy, original.contracts);
  assert.equal(contractDifference(legacy, changed.contracts, changed.contractOrigins), undefined);
});

test("同名引用按规范属性顺序消歧", () => {
  const source = api.replace(
    "insert(block: Block): Result",
    'z: import("./model").Receipt; a: import("./second").Receipt',
  );
  const second = "export interface Receipt { number: number }";
  const reversed = source.replace(
    'z: import("./model").Receipt; a: import("./second").Receipt',
    'a: import("./second").Receipt; z: import("./model").Receipt',
  );
  assert.equal(
    fixture(model, source, { second }).contracts,
    fixture(model, reversed, { second }).contracts,
  );
});

test("比较保留参数、重载、元组、联合、交叉和索引签名的顺序", () => {
  const signature = `export interface Ports {
    insert(id: string, count: number): Result;
    lookup(key: string): string;
    lookup(key: "literal"): number;
    tuple: [string, number];
    union: "plain" | "mixed";
    intersection: { (key: string): string } & { (key: "literal"): number };
    [key: string]: unknown;
    [key: number]: unknown;
  }`;
  const source = api.replace("export interface Ports { insert(block: Block): Result }", signature);
  const expected = fixture(model, source).contracts;
  for (const [before, after] of [
    ["id: string, count: number", "count: number, id: string"],
    [
      'lookup(key: string): string;\n    lookup(key: "literal"): number;',
      'lookup(key: "literal"): number;\n    lookup(key: string): string;',
    ],
    ["[string, number]", "[number, string]"],
    ['"plain" | "mixed"', '"mixed" | "plain"'],
    [
      '{ (key: string): string } & { (key: "literal"): number }',
      '{ (key: "literal"): number } & { (key: string): string }',
    ],
    [
      "[key: string]: unknown;\n    [key: number]: unknown;",
      "[key: number]: unknown;\n    [key: string]: unknown;",
    ],
  ]) {
    const changed = fixture(model, source.replace(before, after));
    assert.match(
      contractDifference(expected, changed.contracts, changed.contractOrigins),
      /public-contracts\.snap:\d+ fixture · PublicPorts \(Ports\)/u,
      before,
    );
  }
});

test("不能确认键独立时保留成员顺序", () => {
  for (const [before, after] of [
    ['lookup: string; "lookup": number;', '"lookup": number; lookup: string;'],
    ['1: string; "1": number;', '"1": number; 1: string;'],
    ["z: string; [key]: number; a: boolean;", "a: boolean; [key]: number; z: string;"],
  ]) {
    const source = api.replace(
      "export interface Ports { insert(block: Block): Result }",
      `declare const key: unique symbol; export interface Ports { ${before} }`,
    );
    const expected = fixture(model, source).contracts;
    const changed = fixture(model, source.replace(before, after));
    assert.ok(contractDifference(expected, changed.contracts, changed.contractOrigins), before);
  }
});

test("比较指出可达声明所属的入口、公开别名、变更成员和原快照行", () => {
  const expected = baseline.contracts;
  const line = expected.split("\n").findIndex((text) => text.includes("readonly ok: boolean")) + 1;
  const changed = fixture(model.replace("readonly ok: boolean", "ok?: boolean"));
  const difference = contractDifference(expected, changed.contracts, changed.contractOrigins);
  assert.ok(difference.startsWith(`${CONTRACT_PATH}:${line} fixture · PublicPorts (Receipt)`));
  assert.match(difference, /-     readonly ok: boolean;\n\+     ok\?: boolean;/u);
});

test("可达声明被同名标准库类型替换时仍定位到公开导出", () => {
  const localTypes = model.replace(
    "export interface Receipt { readonly ok: boolean; next?: Receipt }",
    "export interface Date { readonly ok: boolean }",
  );
  const localSource = api.replace("Receipt as Result", "Date as Result");
  const expected = fixture(localTypes, localSource).contracts;
  const changed = fixture(
    model,
    localSource.replace(", Date as Result", "").replace("): Result", "): Date"),
  );
  assert.match(
    contractDifference(expected, changed.contracts, changed.contractOrigins),
    /public-contracts\.snap:\d+ fixture · PublicPorts \(Date\)/u,
  );
});

test("正式入口快照保留声明，排除 /testing、/internals 和机器路径", () => {
  const { contracts, contractOrigins, problems } = collectPublicSurface({ includeContracts: true });
  assert.deepEqual(problems, []);
  assert.doesNotMatch(
    contracts,
    /node_modules|\/Users\/|\/home\/|[A-Z]:[\\/]|^\/\/ @[^\n]+\/(?:internals|testing)$/mu,
  );
  const expected = readFileSync(join(REPO_ROOT, CONTRACT_PATH), "utf8");
  const difference = contractDifference(expected, contracts, contractOrigins);
  if (difference) {
    assert.fail(`${difference}\n请运行 node scripts/packages/public-surface.mjs 并审查快照差异。`);
  }
});
