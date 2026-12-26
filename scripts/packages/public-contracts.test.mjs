import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONTRACT_PATH } from "./public-contracts.mjs";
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
function fixture(types = model, source = api) {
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
    const { surface, contracts, problems } = collectPublicSurface({
      root,
      entries: [{ id: "fixture", file }],
      includeContracts: true,
    });
    assert.deepEqual(problems, []);
    return { surface, contracts };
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
    assert.notDeepEqual(changed.contracts, baseline.contracts);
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

test("正式入口快照保留声明，排除 /testing、/internals 和机器路径", () => {
  const { contracts, problems } = collectPublicSurface({ includeContracts: true });
  assert.deepEqual(problems, []);
  assert.doesNotMatch(
    contracts,
    /node_modules|\/Users\/|\/home\/|[A-Z]:[\\/]|^\/\/ @[^\n]+\/(?:internals|testing)$/mu,
  );
  const expected = readFileSync(join(REPO_ROOT, CONTRACT_PATH), "utf8");
  if (contracts === expected) return;
  // CI 只显示首处漂移，完整差异留给重新生成后的 git diff。
  const actualLines = contracts.split("\n");
  const expectedLines = expected.split("\n");
  let line = 0;
  while (actualLines[line] === expectedLines[line]) line++;
  assert.fail(
    `${CONTRACT_PATH}:${line + 1} 正式 API 声明发生变化。\n` +
      `- ${expectedLines[line] ?? ""}\n+ ${actualLines[line] ?? ""}\n` +
      "请运行 node scripts/packages/public-surface.mjs 并审查快照差异。",
  );
});
