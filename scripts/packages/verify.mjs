import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  caseApplies,
  createTypedConsumerSource,
  expectedRuntimeExports,
  selectPhaseEntries,
} from "./consumer-verification.mjs";
import { loadConsumerCases } from "./consumer-cases.mjs";
import { collectModuleExports } from "./public-surface.mjs";
import { selectPublicationPackages, validatePublicationClosure } from "./publication.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: { package: { type: "string", multiple: true } },
});
const { positiveCases, negativeCases } = await loadConsumerCases();

/** React 宿主依赖必须在无 React 阶段之后才安装，防止 peer/dev 链接提前泄漏。 */
const REACT_HOST_DEPENDENCIES = new Set(["react", "react-dom", "@types/react", "@types/react-dom"]);

const baseTsOptions = {
  noEmit: true,
  strict: true,
  skipLibCheck: false,
  types: [],
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
};
const reactTsOptions = { ...baseTsOptions, jsx: ts.JsxEmit.ReactJSX };

function formatDiagnostics(diagnostics, cwd) {
  return ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (file) => file,
    getCurrentDirectory: () => cwd,
    getNewLine: () => "\n",
  });
}

function assertNoWorkspaceSources(program, label) {
  const workspaceSource = program
    .getSourceFiles()
    .find(
      (file) => file.fileName.startsWith(join(root, "packages")) && file.fileName.includes("/src/"),
    );
  assert.ok(
    !workspaceSource,
    `${label}: consumer resolved workspace source ${workspaceSource?.fileName}`,
  );
}

function typecheckFiles(files, options, label, cwd) {
  const program = ts.createProgram(files, options);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(
    diagnostics.length,
    0,
    `${label} 类型检查失败：\n${formatDiagnostics(diagnostics, cwd)}`,
  );
  assertNoWorkspaceSources(program, label);
  return program;
}

function collectDeclarationSurfaces(entries, options, label, cwd) {
  const program = ts.createProgram(
    entries.map((entry) => entry.typesPath),
    options,
  );
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(
    diagnostics.length,
    0,
    `${label} 的 tarball 声明无法独立编译：\n${formatDiagnostics(diagnostics, cwd)}`,
  );
  assertNoWorkspaceSources(program, label);
  const checker = program.getTypeChecker();
  const cache = new Map();
  const surfaces = new Map();
  for (const entry of entries) {
    const sourceFile =
      program.getSourceFile(entry.typesPath) ??
      program.getSourceFiles().find((file) => resolve(file.fileName) === resolve(entry.typesPath));
    assert.ok(sourceFile, `${label}: 无法加载 ${entry.id} 的声明 ${entry.typesPath}`);
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    assert.ok(moduleSymbol, `${label}: ${entry.id} 的声明不是模块`);
    surfaces.set(entry.id, collectModuleExports(checker, moduleSymbol, cache));
  }
  return surfaces;
}

function runtimeEntriesFor(entryIds) {
  return JSON.stringify(Object.fromEntries(entryIds.map((entryId) => [entryId, entryId])));
}

const RUNTIME_PROBE_SOURCE = `import { readFileSync, writeFileSync } from "node:fs";
const [entriesFile, outputFile] = process.argv.slice(2);
const entries = JSON.parse(readFileSync(entriesFile, "utf8"));
const result = {};
for (const [id, specifier] of Object.entries(entries)) {
  const module = await import(specifier);
  result[id] = Object.keys(module).sort();
}
writeFileSync(outputFile, JSON.stringify(result));
`;

function runRuntimeExports(entryIds, { cwd, loader, probe, label }) {
  if (entryIds.length === 0) return {};
  const entriesFile = join(cwd, `runtime-${label}-entries.json`);
  const outputFile = join(cwd, `runtime-${label}-exports.json`);
  writeFileSync(entriesFile, runtimeEntriesFor(entryIds));
  execFileSync(process.execPath, ["--loader", loader, probe, entriesFile, outputFile], {
    cwd,
    stdio: "pipe",
    maxBuffer: 20 * 1024 * 1024,
  });
  return JSON.parse(readFileSync(outputFile, "utf8"));
}

function assertRuntimeExports(entryIds, surfaces, runtimeExports, label) {
  for (const entryId of entryIds) {
    const expected = expectedRuntimeExports(surfaces.get(entryId));
    const actual = runtimeExports[entryId];
    assert.ok(Array.isArray(actual), `${label}: 缺少 ${entryId} 的运行时导出结果`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) continue;
    const missing = expected.filter((name) => !actual.includes(name));
    const extra = actual.filter((name) => !expected.includes(name));
    assert.deepEqual(
      { entry: entryId, missing, extra },
      { entry: entryId, missing: [], extra: [] },
      `${label}: ${entryId} 的运行时导出与声明值导出不一致`,
    );
  }
}

function safeFileToken(value) {
  return value.replace(/[^A-Za-z0-9_-]/gu, "_");
}

function writePositiveCaseFiles(cases, { cwd, phase, extension }) {
  const files = [];
  for (const definition of cases) {
    const file = join(cwd, `positive-${phase}-${safeFileToken(definition.id)}.${extension}`);
    writeFileSync(file, definition.source);
    files.push(file);
  }
  return files;
}

function assertNegativeTypecheckCases(cases, options, { cwd, phase, extension, label }) {
  if (cases.length === 0) return;
  const files = cases.map((definition) => {
    const file = join(cwd, `negative-${phase}-${safeFileToken(definition.id)}.${extension}`);
    writeFileSync(file, definition.source);
    return { definition, file };
  });
  const program = ts.createProgram(
    files.map(({ file }) => file),
    options,
  );
  const diagnostics = ts.getPreEmitDiagnostics(program);
  for (const { definition, file } of files) {
    const fileDiagnostics = diagnostics.filter(
      (diagnostic) => diagnostic.file && resolve(diagnostic.file.fileName) === resolve(file),
    );
    assert.ok(
      fileDiagnostics.length > 0,
      `${label}: 负向用例 ${definition.id} 意外通过类型检查（把纯类型当值必须失败）`,
    );
    const codes = Array.isArray(definition.expectedDiagnosticCodes)
      ? definition.expectedDiagnosticCodes
      : [definition.expectedDiagnosticCodes];
    const matched = fileDiagnostics.some((diagnostic) => {
      if (!codes.includes(diagnostic.code)) return false;
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      return (
        definition.expectedMessageIncludes === undefined ||
        message.includes(definition.expectedMessageIncludes)
      );
    });
    assert.ok(
      matched,
      `${label}: 负向用例 ${definition.id} 诊断不符合预期（期望 ${codes.join("/")} 且包含 ${definition.expectedMessageIncludes ?? "*"}）：\n${formatDiagnostics(fileDiagnostics, cwd)}`,
    );
  }
}

function runPositiveRuntimeCases(cases, { cwd, loader, phase }) {
  for (const definition of cases) {
    if (definition.runtimeSource === undefined) continue;
    const file = join(cwd, `runtime-${phase}-${safeFileToken(definition.id)}.mjs`);
    writeFileSync(file, definition.runtimeSource);
    execFileSync(process.execPath, ["--loader", loader, file], {
      cwd,
      stdio: "pipe",
      maxBuffer: 20 * 1024 * 1024,
    });
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function assertNegativeRuntimeCases(cases, { cwd, loader, phase, label }) {
  for (const definition of cases) {
    if (definition.runtimeImport === undefined) continue;
    const { entry, exportName } = definition.runtimeImport;
    const file = join(cwd, `negative-runtime-${phase}-${safeFileToken(definition.id)}.mjs`);
    writeFileSync(
      file,
      `import { ${exportName} } from ${JSON.stringify(entry)};\nvoid ${exportName};\n`,
    );
    let failure;
    try {
      execFileSync(process.execPath, ["--loader", loader, file], {
        cwd,
        stdio: "pipe",
        maxBuffer: 20 * 1024 * 1024,
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(
      failure,
      `${label}: 负向运行时用例 ${definition.id} 不应成功导入纯类型 ${exportName}`,
    );
    const output = `${failure.stderr?.toString() ?? ""}\n${failure.stdout?.toString() ?? ""}`;
    assert.match(
      output,
      new RegExp(`does not provide an export named ['"]?${escapeRegExp(exportName)}`, "u"),
      `${label}: 负向运行时用例 ${definition.id} 失败原因不符合预期：\n${output}`,
    );
  }
}

const temporary = mkdtempSync(join(tmpdir(), "inkpoint-npm-consumer-"));
const entries = [];
try {
  const packages = selectPublicationPackages(
    readdirSync(join(root, "packages")).map((name) =>
      JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8")),
    ),
    values.package,
  );
  const tarballs = join(temporary, "tarballs");
  mkdirSync(tarballs);
  // Run the real prepack lifecycle and inspect the exact manifests npm receives.
  execFileSync(
    "pnpm",
    [
      ...packages.flatMap((pkg) => ["--filter", pkg.name]),
      "-r",
      "pack",
      "--pack-destination",
      tarballs,
    ],
    {
      cwd: root,
      stdio: "pipe",
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  const archives = readdirSync(tarballs);
  assert.equal(archives.length, packages.length, "Every selected package must produce one tarball");
  const packed = archives.map((file) => {
    const manifest = JSON.parse(
      execFileSync("tar", ["-xOf", join(tarballs, file), "package/package.json"], {
        encoding: "utf8",
      }),
    );
    assert.ok(!manifest.private, `${manifest.name} is private`);
    assert.doesNotMatch(JSON.stringify(manifest), /(?:workspace|catalog):/);
    return { file, manifest };
  });
  validatePublicationClosure(packed.map(({ manifest }) => manifest));
  for (const { file, manifest } of packed) {
    const installed = join(temporary, "node_modules", manifest.name);
    mkdirSync(installed, { recursive: true });
    execFileSync("tar", ["-xzf", join(tarballs, file), "--strip-components=1", "-C", installed]);
    assert.ok(existsSync(join(installed, "LICENSE")), `${manifest.name} lacks its license text`);
    for (const [entry, target] of Object.entries(manifest.exports)) {
      if (typeof target === "string") {
        assert.ok(existsSync(join(installed, target)), `${manifest.name}: ${target}`);
        continue;
      }
      for (const path of Object.values(target))
        assert.ok(existsSync(join(installed, path)), `${manifest.name}: ${path}`);
      assert.equal(typeof target.types, "string", `${manifest.name}: ${entry} lacks types target`);
      assert.equal(
        typeof target.default,
        "string",
        `${manifest.name}: ${entry} lacks default target`,
      );
      entries.push({
        id: manifest.name + (entry === "." ? "" : entry.slice(1)),
        packageName: manifest.name,
        subpath: entry,
        typesPath: join(installed, target.types),
      });
    }
    // Reuse installed third-party dependencies offline; every internal package is
    // resolved from its tarball, never from a workspace source symlink.
    const original = join(root, "packages", manifest.name.split("/")[1]);
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    })) {
      if (name.startsWith("@md-editor/")) continue;
      if (REACT_HOST_DEPENDENCIES.has(name)) continue;
      const dependency = join(original, "node_modules", name);
      if (!existsSync(dependency)) {
        assert.ok(
          Object.hasOwn(manifest.optionalDependencies ?? {}, name) ||
            (!Object.hasOwn(manifest.dependencies ?? {}, name) &&
              manifest.peerDependenciesMeta?.[name]?.optional),
          `${manifest.name} lacks ${name}`,
        );
        continue;
      }
      const target = join(installed, "node_modules", name);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(realpathSync(dependency), target, "dir");
    }
  }
  writeFileSync(join(temporary, "package.json"), JSON.stringify({ type: "module" }));
  // Node cannot import CSS; this loader models only the bundler's CSS handling.
  // All JavaScript resolution remains Node's native ESM implementation.
  const loader = join(temporary, "css-loader.mjs");
  writeFileSync(
    loader,
    'export async function load(url, context, next) { if (url.endsWith(".css")) return {format:"module", source:"", shortCircuit:true}; return next(url, context); }',
  );
  const probe = join(temporary, "runtime-probe.mjs");
  writeFileSync(probe, RUNTIME_PROBE_SOURCE);

  // Phase 1: every non-React entrypoint (including @md-editor/editor root) must
  // typecheck, runtime-import and pass consumer cases before React exists.
  for (const name of REACT_HOST_DEPENDENCIES)
    assert.ok(
      !existsSync(join(temporary, "node_modules", name)),
      `non-React phase must not expose ${name}`,
    );
  const nonReactEntries = selectPhaseEntries(entries, "non-react");
  const nonReactPositiveCases = positiveCases.filter((definition) =>
    caseApplies(definition, "non-react", nonReactEntries),
  );
  const nonReactNegativeCases = negativeCases.filter((definition) =>
    caseApplies(definition, "non-react", nonReactEntries),
  );
  const nonReactSurfaces = collectDeclarationSurfaces(
    nonReactEntries,
    baseTsOptions,
    "non-react",
    temporary,
  );
  const nonReactConsumer = join(temporary, "non-react-consumer.ts");
  writeFileSync(
    nonReactConsumer,
    createTypedConsumerSource(
      nonReactEntries.map((entry) => ({
        id: entry.id,
        exports: nonReactSurfaces.get(entry.id),
      })),
    ),
  );
  const nonReactCaseFiles = writePositiveCaseFiles(nonReactPositiveCases, {
    cwd: temporary,
    phase: "non-react",
    extension: "ts",
  });
  typecheckFiles(
    [nonReactConsumer, ...nonReactCaseFiles],
    baseTsOptions,
    "non-react consumer",
    temporary,
  );
  const nonReactRuntime = runRuntimeExports(
    nonReactEntries.map((entry) => entry.id),
    { cwd: temporary, loader, probe, label: "non-react" },
  );
  assertRuntimeExports(
    nonReactEntries.map((entry) => entry.id),
    nonReactSurfaces,
    nonReactRuntime,
    "non-react",
  );
  runPositiveRuntimeCases(nonReactPositiveCases, {
    cwd: temporary,
    loader,
    phase: "non-react",
  });
  assertNegativeTypecheckCases(nonReactNegativeCases, baseTsOptions, {
    cwd: temporary,
    phase: "non-react",
    extension: "ts",
    label: "non-react",
  });
  assertNegativeRuntimeCases(nonReactNegativeCases, {
    cwd: temporary,
    loader,
    phase: "non-react",
    label: "non-react",
  });

  // Phase 2: React hosts provide React and its ambient types. No other dev
  // dependencies are installed into the consumer, so leaked dependencies fail.
  for (const name of REACT_HOST_DEPENDENCIES) {
    const target = join(temporary, "node_modules", name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(realpathSync(join(root, "node_modules", name)), target, "dir");
  }
  const reactEntries = selectPhaseEntries(entries, "react");
  const reactPositiveCases = positiveCases.filter((definition) =>
    caseApplies(definition, "react", reactEntries),
  );
  const reactNegativeCases = negativeCases.filter((definition) =>
    caseApplies(definition, "react", reactEntries),
  );
  const reactSurfaces = collectDeclarationSurfaces(
    reactEntries,
    reactTsOptions,
    "react",
    temporary,
  );
  const reactConsumer = join(temporary, "react-consumer.ts");
  writeFileSync(
    reactConsumer,
    createTypedConsumerSource(
      reactEntries.map((entry) => ({ id: entry.id, exports: reactSurfaces.get(entry.id) })),
    ),
  );
  const reactCaseFiles = writePositiveCaseFiles(reactPositiveCases, {
    cwd: temporary,
    phase: "react",
    extension: "tsx",
  });
  typecheckFiles([reactConsumer, ...reactCaseFiles], reactTsOptions, "react consumer", temporary);
  const reactRuntime = runRuntimeExports(
    reactEntries.map((entry) => entry.id),
    { cwd: temporary, loader, probe, label: "react" },
  );
  assertRuntimeExports(
    reactEntries.map((entry) => entry.id),
    reactSurfaces,
    reactRuntime,
    "react",
  );
  runPositiveRuntimeCases(reactPositiveCases, {
    cwd: temporary,
    loader,
    phase: "react",
  });
  assertNegativeTypecheckCases(reactNegativeCases, reactTsOptions, {
    cwd: temporary,
    phase: "react",
    extension: "tsx",
    label: "react",
  });
  assertNegativeRuntimeCases(reactNegativeCases, {
    cwd: temporary,
    loader,
    phase: "react",
    label: "react",
  });
  if (packages.some((pkg) => pkg.name === "@md-editor/editor"))
    assert.ok(
      existsSync(join(temporary, "node_modules/@md-editor/editor/dist/react/CodeMirrorEditor.css")),
    );
  console.log(
    `PASS: ${archives.length} tarballs, ${entries.length} JS/type entrypoints, runtime exports/declarations and consumer cases in non-React and React phases, CSS resources; no private packages or workspace sources`,
  );
} catch (error) {
  if (error.stdout) console.error(error.stdout.toString());
  if (error.stderr) console.error(error.stderr.toString());
  throw error;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
