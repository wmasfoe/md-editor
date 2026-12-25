/**
 * @file consumer-verification.mjs
 * @description verify.mjs 的纯函数辅助：阶段筛选、消费者源码生成、运行时导出推导。
 * 这里不执行打包或安装，便于用单元测试锁定正/负消费用例的生成规则。
 */

import assert from "node:assert/strict";

/** 公开入口按是否需要 React 宿主分成两个消费阶段。 */
export const CONSUMER_PHASES = ["non-react", "react"];

/** 只有 React 适配层入口需要 React；editor 根入口仍属于无 React 阶段。 */
const REACT_ONLY_ENTRY = /^@md-editor\/editor\/react(?:\/|$)/u;

/** 返回指定阶段要验证的入口：无 React 阶段排除 React 适配层，React 阶段保留全部入口。 */
export function selectPhaseEntries(entries, phase) {
  assert.ok(CONSUMER_PHASES.includes(phase), `Unknown consumer phase: ${phase}`);
  if (phase === "react") return [...entries];
  return entries.filter((entry) => !REACT_ONLY_ENTRY.test(entry.id));
}

/** 判断一个消费用例是否适用于当前阶段与已选入口集合。 */
export function caseApplies(caseDefinition, phase, entries) {
  if (caseDefinition.phase !== phase) return false;
  const available = new Set(entries.map((entry) => entry.id));
  return (caseDefinition.requires ?? []).every((entryId) => available.has(entryId));
}

/** 一个入口声明面中应在运行时可见的导出名（value 与 both，排除纯 type）。 */
export function expectedRuntimeExports(exports) {
  return exports
    .filter((item) => item.kind === "value" || item.kind === "both")
    .map((item) => item.name)
    .toSorted();
}

function assertExportName(name, entryId) {
  assert.match(
    name,
    /^[A-Za-z_$][\w$]*$/u,
    `${entryId}: consumer generator cannot import non-identifier export ${JSON.stringify(name)}`,
  );
}

/**
 * 根据每个入口的声明导出面生成 TypeScript 消费者：
 * - 每个入口以 namespace 导入，并对所有值/双重符号做 `void api[name]` 使用，
 *   这样把纯类型当值、缺失导出或声明缺失都会在类型检查时失败；
 * - 每个纯类型符号用显式 `import type` 导入，验证声明可从 tarball 解析。
 */
export function createTypedConsumerSource(entrySurfaces) {
  const lines = [];
  entrySurfaces.forEach(({ id, exports }, index) => {
    lines.push(`import * as api${index} from ${JSON.stringify(id)};`);
    for (const item of exports) {
      assertExportName(item.name, id);
      if (item.kind === "value" || item.kind === "both") {
        lines.push(`void api${index}[${JSON.stringify(item.name)}];`);
      }
    }
    for (const item of exports) {
      if (item.kind !== "type") continue;
      const alias = `__type${index}_${item.name.replace(/[^A-Za-z0-9_$]/gu, "_")}`;
      lines.push(`import type { ${item.name} as ${alias} } from ${JSON.stringify(id)};`);
    }
  });
  if (lines.length === 0) lines.push("export {};");
  return `${lines.join("\n")}\n`;
}
