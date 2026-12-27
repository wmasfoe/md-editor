/**
 * @file public-surface.mjs
 * @description 公开 npm 包导出面测量。用 TypeScript 编译器 API 枚举"从公开入口可达"的导出，
 * 包括类型导出（运行时无法枚举），供快照测试与 `@internal` 机器校验使用。
 *
 * 为什么不用 `Object.keys(await import(...))`：那只能看到值导出，看不到类型，
 * 而本次收口的核心指标之一正是"类型也要能被文档化/被 @internal 标注"。
 */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { CONTRACT_PATH, describeContracts } from "./public-contracts.mjs";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** 需要纳入公开契约的包（私有的 app-ui / ai / i18n 等不在此列）。 */
export const PUBLIC_PACKAGES = [
  "core",
  "editor",
  "plugin-sdk",
  "plugin-host",
  "markdown-fidelity",
  "shared",
];

/** 只做样式注入的入口，导出面不构成 API。 */
const NON_CODE_ENTRY = /\.css$/u;

function readText(file) {
  return readFileSync(file, "utf8");
}

export function readManifest(root, packageDirName) {
  const dir = join(root, "packages", packageDirName);
  return { dir, manifest: JSON.parse(readText(join(dir, "package.json"))) };
}

/**
 * 从 `package.json` 的 `exports` 推导公开入口。
 * 使用工作区源码入口（`./src/**.ts`），因为快照描述的是"源码契约"，
 * 而不是某个构建产物。`publishConfig.exports` 的键集一致性由 X-8 单独断言。
 */
export function listPublicEntries({ root = REPO_ROOT, packages = PUBLIC_PACKAGES } = {}) {
  const entries = [];
  for (const packageDirName of packages) {
    const { dir, manifest } = readManifest(root, packageDirName);
    const exportsField = manifest.exports ?? {};
    for (const [subpath, target] of Object.entries(exportsField)) {
      const source = typeof target === "string" ? target : (target?.default ?? target?.types);
      if (typeof source !== "string" || NON_CODE_ENTRY.test(source)) continue;
      entries.push({
        id: subpath === "." ? manifest.name : `${manifest.name}/${subpath.replace(/^\.\//u, "")}`,
        packageName: manifest.name,
        subpath,
        file: join(dir, source),
        root,
      });
    }
  }
  return entries;
}

/**
 * 沿 re-export / import 别名链找到最终声明符号。
 * 用 getImmediateAliasedSymbol 逐步前进，避免单次 getAliasedSymbol 在未解析
 * 别名（例如缺失 --jsx 时的 .tsx 模块）上返回 transient "unknown" 后把
 * Property 误当成运行时值；循环同时做环保护。
 */
function resolveAliasSymbol(checker, symbol) {
  let current = symbol;
  const seen = new Set();
  while (current && (current.flags & ts.SymbolFlags.Alias) !== 0 && !seen.has(current)) {
    seen.add(current);
    const next =
      typeof checker.getImmediateAliasedSymbol === "function"
        ? checker.getImmediateAliasedSymbol(current)
        : checker.getAliasedSymbol(current);
    if (!next || next === current) break;
    current = next;
  }
  return current ?? symbol;
}

/**
 * 将模块导出的符号分类为 `value` / `type` / `both`。
 *
 * TypeScript 的 `export { type X }` / `export type { X }` / `import type` 链在
 * `getTypeOnlyAliasDeclaration` 上保留显式 type-only 标记：即使 X 是类/枚举
 * （目标符号本身是 both），运行时也不会导出它，因此必须按 `type` 计。
 * 没有显式标记时，使用 SymbolFlags.Value/Type 判断：类与枚举天然同时落在
 * 两个集合里，保持 `both`，不把类型能力误删。
 */
export function classifySymbol(checker, symbol) {
  if (checker.getTypeOnlyAliasDeclaration?.(symbol)) return "type";
  const resolved = resolveAliasSymbol(checker, symbol);
  const isValue = (resolved.flags & ts.SymbolFlags.Value) !== 0;
  const isType = (resolved.flags & ts.SymbolFlags.Type) !== 0;
  if (isValue && isType) return "both";
  return isValue ? "value" : "type";
}

function collectLocalExportNames(sourceFile) {
  const names = [];
  for (const statement of sourceFile.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    const exported = modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isVariableStatement(statement)) {
      const collectBindingNames = (name) => {
        if (ts.isIdentifier(name)) names.push(name.text);
        else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
          for (const element of name.elements)
            if (ts.isBindingElement(element)) collectBindingNames(element.name);
      };
      for (const declaration of statement.declarationList.declarations)
        collectBindingNames(declaration.name);
      continue;
    }
    const isDefault = modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    if (isDefault) names.push("default");
    else if (statement.name && ts.isIdentifier(statement.name)) names.push(statement.name.text);
  }
  return names;
}

/**
 * 记录一个模块直接声明的导出标记：
 * - `typeOnly`：经显式 `export type` 路径可达（包括 `export type *` 链）；
 * - `runtime`：存在非 type-only 的导出路径（显式命名导出、`export *` 或本地导出声明）。
 *
 * 单独维护的原因是 TypeScript 的 `getExportsOfModule` 对直接 `export type *`
 * 会返回目标模块的原始符号，丢掉 `getTypeOnlyAliasDeclaration` 能给出的 type-only
 * 标记；这里按 ExportDeclaration 语法递归补齐。若同名既有 runtime 路径又有
 * type-only 路径，runtime 优先（例如同时 `export type *` 与 `export *`）。
 */
function collectModuleExportMarkers(checker, moduleSymbol, cache, visiting) {
  if (cache.has(moduleSymbol)) return cache.get(moduleSymbol);
  if (visiting.has(moduleSymbol)) return { typeOnly: new Set(), runtime: new Set() };
  visiting.add(moduleSymbol);
  const markers = { typeOnly: new Set(), runtime: new Set() };
  const sourceFile = moduleSymbol.declarations?.find(ts.isSourceFile);
  if (sourceFile) {
    for (const name of collectLocalExportNames(sourceFile)) markers.runtime.add(name);
    for (const statement of sourceFile.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const name = element.name.text;
          if (statement.isTypeOnly || element.isTypeOnly) markers.typeOnly.add(name);
          else markers.runtime.add(name);
        }
        continue;
      }
      if (clause && ts.isNamespaceExport(clause)) {
        if (statement.isTypeOnly) markers.typeOnly.add(clause.name.text);
        else markers.runtime.add(clause.name.text);
        continue;
      }
      if (!statement.moduleSpecifier) continue;
      const target = checker.getSymbolAtLocation(statement.moduleSpecifier);
      if (!target) continue;
      const targetMarkers = collectModuleExportMarkers(checker, target, cache, visiting);
      if (statement.isTypeOnly) {
        // export type * 将目标模块的全部导出（包括值与类/枚举）降为类型路径。
        for (const symbol of checker.getExportsOfModule(target))
          markers.typeOnly.add(symbol.getName());
        for (const name of targetMarkers.runtime) markers.typeOnly.add(name);
        for (const name of targetMarkers.typeOnly) markers.typeOnly.add(name);
      } else {
        for (const name of targetMarkers.runtime) markers.runtime.add(name);
        for (const name of targetMarkers.typeOnly)
          if (!targetMarkers.runtime.has(name)) markers.typeOnly.add(name);
      }
    }
  }
  visiting.delete(moduleSymbol);
  cache.set(moduleSymbol, markers);
  return markers;
}

/**
 * 收集一个模块符号的公开导出清单（含 type-only 星号重导出补丁），按名称排序。
 * `cache` 可由调用方跨入口复用，避免重复遍历同一张 module graph。
 */
export function collectModuleExports(checker, moduleSymbol, cache = new Map()) {
  const markers = collectModuleExportMarkers(checker, moduleSymbol, cache, new Set());
  return checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => {
      const name = symbol.getName();
      const baseKind = classifySymbol(checker, symbol);
      // 同名既有 runtime 路径又有 type-only 路径时 runtime 优先。
      const typeOnlyStar =
        markers.typeOnly.has(name) && !markers.runtime.has(name) && baseKind !== "type";
      return { name, kind: typeOnlyStar ? "type" : baseKind };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/**
 * 为给定入口建立一次 Program，返回 `{ entryId: [{ name, kind }] }`。
 * 单次 Program 覆盖全部入口，避免逐包重复解析同一张依赖图。
 */
export function collectPublicSurface({
  root = REPO_ROOT,
  entries = listPublicEntries({ root }),
  includeContracts = false,
} = {}) {
  const baseConfigPath = join(root, "tsconfig.base.json");
  const baseConfig = ts.parseJsonConfigFileContent(
    { compilerOptions: ts.readConfigFile(baseConfigPath, ts.sys.readFile).config.compilerOptions },
    ts.sys,
    root,
  );

  const program = ts.createProgram({
    rootNames: entries.map((entry) => entry.file),
    options: {
      ...baseConfig.options,
      // 公开入口包含 .tsx（React 适配层）；缺少 --jsx 会让 TypeScript 无法解析
      // 该模块的别名目标，进而把接口重导出误判为运行时值。
      jsx: ts.JsxEmit.ReactJSX,
      types: baseConfig.options.types ?? ["node"],
      noEmit: !includeContracts,
      declaration: includeContracts,
      emitDeclarationOnly: includeContracts,
      removeComments: true,
      newLine: ts.NewLineKind.LineFeed,
    },
  });
  const checker = program.getTypeChecker();
  const surface = {};
  const problems = [];
  const cache = new Map();

  for (const entry of entries) {
    const sourceFile = program.getSourceFile(entry.file);
    if (!sourceFile) {
      problems.push(`${entry.id}: 入口文件无法解析（${relative(root, entry.file)}）`);
      continue;
    }
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    if (!moduleSymbol) {
      problems.push(`${entry.id}: 不是模块（${relative(root, entry.file)}）`);
      continue;
    }
    const exported = collectModuleExports(checker, moduleSymbol, cache);
    surface[entry.id] = exported;
  }

  const declarations =
    includeContracts && !problems.length
      ? describeContracts(program, entries, collectModuleExports)
      : undefined;
  return { surface, problems, program, checker, ...declarations };
}

/** 汇总口径：与 PRD 中"值/类型"计数保持一致。 */
export function summarizeSurface(surface) {
  const summary = {};
  for (const [entryId, exportsList] of Object.entries(surface)) {
    const values = exportsList.filter((item) => item.kind !== "type").length;
    summary[entryId] = { total: exportsList.length, values, types: exportsList.length - values };
  }
  return summary;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI：生成 / 更新快照基线
// ─────────────────────────────────────────────────────────────────────────────

export const SNAPSHOT_PATH = "scripts/packages/public-surface.snapshot.json";

/**
 * 基线快照结构。
 *
 * `exports` 是精确清单（任何增删都必须改这个文件，于是 diff 可见）；
 * `budget` 是**身份棘轮**：新增导出不仅要改 `exports`，还要显式抬高 budget —— 目的是让
 * "顺手往主入口塞一个内部件" 变成一个需要写理由的动作，而不是一次静默编辑。
 *
 * 关键：budget **不会被重新生成抬高**。它只从既有快照继承（没有则取当前值作初值），
 * 否则 `node public-surface.mjs` 一跑棘轮就失效。降低或抬高都必须人手改这个文件。
 */
export function buildSnapshot(surface, { previous } = {}) {
  const entries = {};
  for (const entryId of Object.keys(surface).toSorted()) {
    const exportsList = surface[entryId];
    const current = {
      total: exportsList.length,
      values: exportsList.filter((item) => item.kind !== "type").length,
    };
    entries[entryId] = {
      budget: previous?.entries?.[entryId]?.budget ?? current,
      exports: exportsList,
    };
  }
  // 不写入时间戳：快照必须逐字确定，否则每次重新生成都会产生无意义 diff。
  return {
    schemaVersion: 1,
    generatedBy: "scripts/packages/public-surface.mjs",
    method: "ts.Program + checker.getExportsOfModule over workspace source entries",
    regenerateWith: "node scripts/packages/public-surface.mjs",
    entries,
  };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === (await import("node:path")).resolve(process.argv[1])
) {
  const { writeFileSync } = await import("node:fs");
  const { surface, problems, contracts } = collectPublicSurface({ includeContracts: true });
  if (problems.length > 0) {
    console.error("入口解析失败：\n" + problems.join("\n"));
    process.exit(1);
  }
  const existingSnapshotPath = join(REPO_ROOT, SNAPSHOT_PATH);
  let previous;
  try {
    previous = JSON.parse(readFileSync(existingSnapshotPath, "utf8"));
  } catch {
    previous = undefined;
  }
  const snapshot = buildSnapshot(surface, { previous });
  writeFileSync(existingSnapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);
  writeFileSync(join(REPO_ROOT, CONTRACT_PATH), contracts);
  console.log(`写入 ${CONTRACT_PATH}`);
  const summary = summarizeSurface(surface);
  console.log(`写入 ${SNAPSHOT_PATH}`);
  for (const [entryId, counts] of Object.entries(summary))
    console.log(`  ${entryId.padEnd(36)} total=${counts.total} values=${counts.values}`);
}
