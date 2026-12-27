import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { collectModuleExports } from "./module-exports.mjs";
import { CONTRACT_PATH, contractDifference, describeContracts } from "./public-contracts.mjs";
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
function fixture(
  types = model,
  source = api,
  { second, subpaths = {}, entry, files = {}, consumer, collect = collectPublicSurface } = {},
) {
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
    writeFileSync(file, entry ?? 'export * from "./barrel";');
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
    for (const [path, text] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    const { surface, contracts, contractOrigins, problems, program } = collect({
      root,
      entries,
      includeContracts: true,
    });
    assert.deepEqual(problems, []);
    if (consumer !== undefined) {
      const snapshot = join(root, "snapshot.d.ts");
      const usage = join(root, "consumer.ts");
      writeFileSync(snapshot, contracts);
      writeFileSync(usage, consumer);
      const rebound = ts.createProgram([snapshot, usage], {
        ...program.getCompilerOptions(),
        noEmit: true,
        skipLibCheck: false,
      });
      assert.deepEqual(
        ts
          .getPreEmitDiagnostics(rebound)
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
        [],
        contracts,
      );
    }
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
    /public-contracts\.snap:\d+ fixture · PublicPorts \(Ports\)[\s\S]+- .*Date_2[\s\S]+\+ .*Date;/u,
  );
});

const externalModules = {
  "node_modules/ext-a/index.d.ts": `
    export interface Thing<T = string> { a: T }
    export { AClass as Renamed };
    declare class AClass { readonly a: true }
    export namespace Nested { export interface Deep { a: true } }
  `,
  "node_modules/ext-b/index.d.ts": `
    export interface Thing<T = string> { b: T }
    export { BClass as Renamed };
    declare class BClass { readonly b: true }
    export namespace Nested { export interface Deep { b: true } }
  `,
};

function signatureFixture(entry, { files = {}, consumer = "" } = {}) {
  return fixture(model, api, { entry, files: { ...externalModules, ...files }, consumer });
}

test("接口、类型字面量和类可重排独立方法及属性，静态与实例的同名成员独立", () => {
  for (const [left, right] of [
    [
      "export interface Shape { z(): void; a: string; b(): void }",
      "export interface Shape { b(): void; a: string; z(): void }",
    ],
    [
      "export type Shape = { z(): void; a: string; b(): void }",
      "export type Shape = { b(): void; a: string; z(): void }",
    ],
    [
      "export declare class Shape { static z(): void; a: string; z(): void; static a: number }",
      "export declare class Shape { z(): void; static a: number; static z(): void; a: string }",
    ],
  ]) {
    assert.equal(signatureFixture(left).contracts, signatureFixture(right).contracts);
  }
});

test("具名重载组之间可以重排，组内重载和构造签名换序仍被拒绝", () => {
  const left = signatureFixture(`export declare class Shape {
    constructor(arg: string);
    constructor(arg: number);
    z(arg: string): string;
    z(arg: number): number;
    a(): void;
  }`);
  const reordered = signatureFixture(`export declare class Shape {
    a(): void;
    constructor(arg: string);
    z(arg: string): string;
    z(arg: number): number;
    constructor(arg: number);
  }`);
  assert.equal(reordered.contracts, left.contracts);
  for (const overloads of [
    "constructor(arg: number); constructor(arg: string); z(arg: string): string; z(arg: number): number;",
    "constructor(arg: string); constructor(arg: number); z(arg: number): number; z(arg: string): string;",
  ]) {
    const changed = signatureFixture(`export declare class Shape { ${overloads} a(): void }`);
    assert.match(
      contractDifference(left.contracts, changed.contracts, changed.contractOrigins),
      /fixture · Shape/u,
    );
  }
});

test("外部限定类型跨本地 barrel 保留包、导出路径及 typeof", () => {
  const entry = `import { Kit } from "./external";
    export interface Shape { direct: Kit.Thing<number>; deep: Kit.Nested.Deep; value: typeof Kit.Renamed }`;
  const get = (pkg) =>
    signatureFixture(entry, {
      files: { "src/external.ts": `export * as Kit from "${pkg}";` },
    });
  const left = get("ext-a");
  const right = get("ext-b");
  assert.match(left.contracts, /import\("ext-a"\)\.Nested\.Deep/u);
  assert.match(left.contracts, /typeof import\("ext-a"\)\.Renamed/u);
  assert.match(left.contracts, /import\("ext-a"\)\.Thing<number>/u);
  assert.doesNotMatch(left.contracts, /AClass|node_modules|\.\/external/u);
  assert.match(
    contractDifference(left.contracts, right.contracts, right.contractOrigins),
    /fixture · Shape/u,
  );
});

test("同一份声明内同时引用本地和标准库 Date，交换其中之一仍会被识别", () => {
  const entry = `import type { Date as LocalDate } from "./external";
    export interface Shape { a: Date; z: LocalDate }`;
  const files = { "src/external.ts": "export interface Date { local: true }" };
  const left = signatureFixture(entry, { files });
  const right = signatureFixture(entry.replace("a: Date", "a: LocalDate"), { files });
  assert.match(left.contracts, /a: Date;[\s\S]+z: Date_2;/u);
  assert.match(
    contractDifference(left.contracts, right.contracts, right.contractOrigins),
    /fixture · Shape[\s\S]+- .*a: Date;[\s\S]+\+ .*a: Date_2;/u,
  );
});

test("外部直接与经本地 barrel 的转导出按真实导出名生成合法声明", () => {
  const direct = signatureFixture('export type { Renamed as Public } from "ext-a";');
  const barrel = (pkg) =>
    signatureFixture('export type { Exposed as Public } from "./external";', {
      files: {
        "src/external.ts": `import type { Renamed as Exposed } from "${pkg}"; export type { Exposed };`,
      },
      consumer: `import type { Public } from "./snapshot"; import * as entry from "./snapshot";
      declare const value: Public;
      // @ts-expect-error Public is a type-only export.
      new entry.Public();`,
    });
  assert.equal(barrel("ext-a").contracts, direct.contracts);
  const changed = barrel("ext-b");
  assert.match(
    contractDifference(direct.contracts, changed.contracts, changed.contractOrigins),
    /fixture · Public/u,
  );
  const all = (keyword) =>
    signatureFixture(`export ${keyword}* from "./external";`, {
      files: { "src/external.ts": 'export * from "ext-a";' },
    });
  assert.match(all("type ").contracts, /export type \{ Renamed \} from "ext-a"/u);
  assert.match(all("").contracts, /export \{ Renamed \} from "ext-a"/u);
});

test("内外 namespace 转导出可供 TypeScript 消费，并保留泛型、递归与 type-only", () => {
  const entry = `export * as Local from "./namespace"; export * as External from "ext-a";`;
  const files = {
    "src/namespace.ts": `export class Box<T> { declare data: T; }
      export function run(): string { return ""; }
      export type { Renamed as Phantom } from "ext-a";
      export * as Nested from "./nested";
      export default class { readonly flag: true = true; }`,
    "src/nested.ts": `export interface Item { next?: Item }`,
  };
  const consumer = `import { Local, External } from "./snapshot";
    const box: Local.Box<number> = new Local.Box<number>();
    const data: number = box.data;
    const result: string = Local.run();
    const thing: External.Thing = { a: "" };
    const nested: Local.Nested.Item = { next: {} };
    const flag: true = new Local.default().flag;
    let phantom: Local.Phantom;
    // @ts-expect-error Phantom has no runtime export.
    new Local.Phantom();`;
  const before = signatureFixture(entry, { files, consumer });
  assert.match(before.contracts, /export \* as External from "ext-a";/u);
  assert.match(before.contracts, /export type \{ Phantom \};/u);
  const changed = signatureFixture(entry, {
    files: { ...files, "src/nested.ts": "export interface Item { next?: Item; size?: number }" },
  });
  assert.match(
    contractDifference(before.contracts, changed.contracts, changed.contractOrigins),
    /fixture · Local/u,
  );
  const typeOnly = signatureFixture('export type * as External from "ext-a";');
  assert.match(typeOnly.contracts, /export type \* as External from "ext-a";/u);
});

test("不让解析失败的快照以文本相同绕过门禁", () => {
  const invalid = '// fixture\n\nexport { import("ext-a").Thing };\n';
  assert.throws(
    () => contractDifference(invalid, invalid, new Map()),
    /public-contracts\.snap:3:\d+ fixture TS1005/u,
  );
});

function collectDirectly(...collectExports) {
  return ({ root, entries }) => {
    const result = collectPublicSurface({ root, entries });
    const program = ts.createProgram(result.program.getRootFileNames(), {
      ...result.program.getCompilerOptions(),
      noEmit: false,
      declaration: true,
      emitDeclarationOnly: true,
    });
    return { ...result, ...describeContracts(program, entries, ...collectExports) };
  };
}

test("省略或显式传 undefined 的声明分类与正式入口输出一致", () => {
  const entry = 'export type * from "./external"; export interface Port { read(): string }';
  const files = {
    "src/external.ts": 'export { Renamed } from "ext-a";',
    ...externalModules,
  };
  const expected = fixture(model, api, { entry, files });
  assert.match(expected.contracts, /export type \{ Renamed \} from "ext-a";/u);
  for (const collect of [collectDirectly(), collectDirectly(undefined)]) {
    const actual = fixture(model, api, { entry, files, collect });
    assert.deepEqual(actual, expected);
    const changed = fixture(model, api, {
      entry: entry.replace("string", "number"),
      files,
      collect,
    });
    assert.match(
      contractDifference(actual.contracts, changed.contracts, changed.contractOrigins),
      /fixture · Port[\s\S]+- .*read\(\): string;[\s\S]+\+ .*read\(\): number;/u,
    );
  }
  let explicitCalls = 0;
  const collect = collectDirectly((...args) => {
    explicitCalls++;
    return collectModuleExports(...args);
  });
  assert.deepEqual(fixture(model, api, { entry, files, collect }), expected);
  assert.ok(explicitCalls > 0);
});

test("正式调用及两种默认参数写法都保留发射失败的入口、文件行列和原诊断", () => {
  for (const collect of [collectPublicSurface, collectDirectly(), collectDirectly(undefined)]) {
    assert.throws(
      () =>
        fixture(model, api, {
          entry: 'export const value = {} as ReturnType<typeof import("./private").make>;',
          files: {
            "src/private.ts": "export function make() { return class { private value = 1 }; }",
          },
          collect,
        }),
      /fixture · .*src\/private\.ts:1:\d+ TS4094: Property 'value'/u,
    );
  }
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
