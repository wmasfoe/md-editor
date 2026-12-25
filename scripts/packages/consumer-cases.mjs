/**
 * @file consumer-cases.mjs
 * @description 消费用例入口加载器。自动加载 `scripts/packages/consumer-cases/*.mjs`，
 * 集成后新增公共 API 的正/负消费用例只需新增模块文件，不需要修改 verify.mjs。
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONSUMER_PHASES } from "./consumer-verification.mjs";

const DEFAULT_CASES_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), "consumer-cases");

function assertString(value, label) {
  assert.equal(typeof value, "string", `${label} must be a string`);
  assert.ok(value.trim().length > 0, `${label} must not be empty`);
}

function validateRequires(value, label) {
  if (value === undefined) return;
  assert.ok(Array.isArray(value), `${label}.requires must be an array`);
  for (const [index, entryId] of value.entries()) {
    assertString(entryId, `${label}.requires[${index}]`);
  }
}

function validatePositiveCase(definition, sourceLabel) {
  assert.ok(definition && typeof definition === "object", `${sourceLabel}: case must be an object`);
  assertString(definition.id, `${sourceLabel}.id`);
  assert.ok(
    CONSUMER_PHASES.includes(definition.phase),
    `${definition.id}: phase must be one of ${CONSUMER_PHASES.join(", ")}`,
  );
  assertString(definition.source, `${definition.id}.source`);
  if (definition.runtimeSource !== undefined)
    assertString(definition.runtimeSource, `${definition.id}.runtimeSource`);
  validateRequires(definition.requires, definition.id);
}

function validateNegativeCase(definition, sourceLabel) {
  assert.ok(definition && typeof definition === "object", `${sourceLabel}: case must be an object`);
  assertString(definition.id, `${sourceLabel}.id`);
  assert.ok(
    CONSUMER_PHASES.includes(definition.phase),
    `${definition.id}: phase must be one of ${CONSUMER_PHASES.join(", ")}`,
  );
  assertString(definition.source, `${definition.id}.source`);
  const codes = Array.isArray(definition.expectedDiagnosticCodes)
    ? definition.expectedDiagnosticCodes
    : [definition.expectedDiagnosticCodes];
  assert.ok(codes.length > 0, `${definition.id}: expectedDiagnosticCodes must not be empty`);
  for (const code of codes)
    assert.ok(
      Number.isInteger(code) && code > 0,
      `${definition.id}: invalid diagnostic code ${code}`,
    );
  if (definition.expectedMessageIncludes !== undefined)
    assertString(definition.expectedMessageIncludes, `${definition.id}.expectedMessageIncludes`);
  if (definition.runtimeImport !== undefined) {
    assert.ok(
      definition.runtimeImport && typeof definition.runtimeImport === "object",
      `${definition.id}.runtimeImport must be an object`,
    );
    assertString(definition.runtimeImport.entry, `${definition.id}.runtimeImport.entry`);
    assertString(definition.runtimeImport.exportName, `${definition.id}.runtimeImport.exportName`);
    assert.match(
      definition.runtimeImport.exportName,
      /^[A-Za-z_$][\w$]*$/u,
      `${definition.id}.runtimeImport.exportName must be an identifier`,
    );
  }
  validateRequires(definition.requires, definition.id);
}

/** 加载指定目录（默认内置目录）下所有用例模块，校验结构并拒绝重复 id。 */
export async function loadConsumerCases({ directory = DEFAULT_CASES_DIRECTORY } = {}) {
  const positiveCases = [];
  const negativeCases = [];
  if (!existsSync(directory)) return { positiveCases, negativeCases };
  const files = readdirSync(directory)
    .filter((file) => file.endsWith(".mjs"))
    .toSorted();
  const seenIds = new Set();
  for (const file of files) {
    const module = await import(pathToFileURL(join(directory, file)).href);
    const exported =
      module.default ??
      (module.positiveCases !== undefined || module.negativeCases !== undefined
        ? { positiveCases: module.positiveCases, negativeCases: module.negativeCases }
        : undefined);
    assert.ok(exported && typeof exported === "object", `${file}: missing case export`);
    const modulePositive = exported.positiveCases ?? [];
    const moduleNegative = exported.negativeCases ?? [];
    assert.ok(Array.isArray(modulePositive), `${file}: positiveCases must be an array`);
    assert.ok(Array.isArray(moduleNegative), `${file}: negativeCases must be an array`);
    for (const [index, definition] of modulePositive.entries()) {
      validatePositiveCase(definition, `${file}.positiveCases[${index}]`);
      assert.ok(!seenIds.has(definition.id), `duplicate consumer case id: ${definition.id}`);
      seenIds.add(definition.id);
      positiveCases.push(definition);
    }
    for (const [index, definition] of moduleNegative.entries()) {
      validateNegativeCase(definition, `${file}.negativeCases[${index}]`);
      assert.ok(!seenIds.has(definition.id), `duplicate consumer case id: ${definition.id}`);
      seenIds.add(definition.id);
      negativeCases.push(definition);
    }
  }
  return { positiveCases, negativeCases };
}
