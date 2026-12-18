import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  RUNTIME_LICENSE_FILE_NAME,
  RUNTIME_PLATFORMS,
  RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  compareCodeUnits,
} from "./local-ai-runtime-contract.mjs";
import {
  assertGlibcWithinBaseline,
  assertNativeRuntimePlatform,
  buildProbeEnv,
  compareDottedVersions,
  findVcRuntimeDllDirectory,
  isAllowedLinuxSystemLibrary,
  maxSymbolVersion,
  parseElfNeededOutput,
  parseElfVersionTokens,
  parseMachODependencies,
  parsePeImports,
  prependEnvPath,
  renderVcRuntimeNotice,
  resolveHostPlatformKey,
  resolveLinuxRuntimeFiles,
  resolveMacRuntimeFiles,
  resolveWindowsRuntimeFiles,
  selectPreferredVcRuntimeDirectory,
  stageRuntimeFiles,
} from "./local-ai-runtime-package.mjs";

function makeTempDir(t, prefix = "inkpoint-local-ai-runtime-package-test-") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function writeFile(directory, name, content = name) {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

/** 生成最小 PE32+ 文件，带一个 .rdata 导入目录和给定 DLL 名列表，用于单测纯 JS 导入表解析器。 */
function buildSyntheticPe(imports) {
  const peOffset = 0x40;
  const optionalOffset = peOffset + 24;
  const optionalSize = 240;
  const sectionOffset = optionalOffset + optionalSize;
  const rawOffset = 0x200;
  const rva = 0x1000;
  const descriptorCount = imports.length + 1;
  const namesStart = descriptorCount * 20;
  const namesBytes = imports.reduce((sum, name) => sum + Buffer.byteLength(name) + 1, 0);
  const rawSize = Math.max(0x400, namesStart + namesBytes);
  const buffer = Buffer.alloc(rawOffset + rawSize, 0);

  buffer.write("MZ", 0, "ascii");
  buffer.writeUInt32LE(peOffset, 0x3c);
  buffer.write("PE\0\0", peOffset, "latin1");
  const coff = peOffset + 4;
  buffer.writeUInt16LE(0x8664, coff);
  buffer.writeUInt16LE(1, coff + 2);
  buffer.writeUInt16LE(optionalSize, coff + 16);
  buffer.writeUInt16LE(0x22, coff + 18);
  buffer.writeUInt16LE(0x20b, optionalOffset);
  buffer.writeUInt32LE(16, optionalOffset + 108);
  buffer.writeUInt32LE(rva, optionalOffset + 112 + 8);
  buffer.writeUInt32LE(0x100, optionalOffset + 112 + 12);
  buffer.write(".rdata", sectionOffset, "ascii");
  buffer.writeUInt32LE(rawSize, sectionOffset + 8);
  buffer.writeUInt32LE(rva, sectionOffset + 12);
  buffer.writeUInt32LE(rawSize, sectionOffset + 16);
  buffer.writeUInt32LE(rawOffset, sectionOffset + 20);

  let nameOffset = namesStart;
  for (const [index, name] of imports.entries()) {
    const descriptor = rawOffset + index * 20;
    buffer.writeUInt32LE(1, descriptor);
    buffer.writeUInt32LE(rva + nameOffset, descriptor + 12);
    buffer.writeUInt32LE(1, descriptor + 16);
    buffer.write(name, rawOffset + nameOffset, "latin1");
    nameOffset += Buffer.byteLength(name) + 1;
  }
  return buffer;
}

test("host platform mapping and native platform assertion are strict", () => {
  assert.equal(resolveHostPlatformKey("darwin", "arm64"), "macos-aarch64");
  assert.equal(resolveHostPlatformKey("linux", "x64"), "linux-x86_64");
  assert.equal(resolveHostPlatformKey("linux", "x86_64"), "linux-x86_64");
  assert.equal(resolveHostPlatformKey("linux", "arm64"), "linux-aarch64");
  assert.equal(resolveHostPlatformKey("win32", "x64"), "windows-x86_64");
  assert.throws(() => resolveHostPlatformKey("darwin", "x64"), /Unsupported host platform/u);
  assert.throws(() => resolveHostPlatformKey("linux", "ia32"), /Unsupported host platform/u);

  assert.equal(
    assertNativeRuntimePlatform("macos-aarch64", { platform: "darwin", arch: "arm64" }).serverName,
    "llama-server",
  );
  assert.equal(
    assertNativeRuntimePlatform("windows-x86_64", { platform: "win32", arch: "x64" }).serverName,
    "llama-server.exe",
  );
  assert.throws(
    () => assertNativeRuntimePlatform("macos-aarch64", { platform: "linux", arch: "x64" }),
    /must be built on its native darwin\/arm64 runner/u,
  );
  assert.throws(
    () => assertNativeRuntimePlatform("linux-aarch64", { platform: "linux", arch: "x64" }),
    /must be built on its native linux\/arm64 runner/u,
  );
});

test("probe environment strips DYLD_* and prepends LD_LIBRARY_PATH without breaking existing entries", () => {
  assert.equal(prependEnvPath(undefined, "/tmp/stage", ":"), "/tmp/stage");
  assert.equal(prependEnvPath("", "/tmp/stage", ":"), "/tmp/stage");
  assert.equal(prependEnvPath("/tmp/stage", "/tmp/stage", ":"), "/tmp/stage");
  assert.equal(
    prependEnvPath("/opt/existing:/tmp/stage", "/tmp/stage", ":"),
    "/opt/existing:/tmp/stage",
  );
  assert.equal(prependEnvPath("/opt/a", "/tmp/stage", ":"), "/tmp/stage:/opt/a");

  const linuxEnv = buildProbeEnv({
    platformKey: "linux-x86_64",
    stagingDir: "/tmp/stage",
    delimiter: ":",
    baseEnv: {
      PATH: "/usr/bin",
      DYLD_INSERT_LIBRARIES: "/evil.dylib",
      DYLD_LIBRARY_PATH: "/evil",
      LD_LIBRARY_PATH: "/opt/existing",
    },
  });
  assert.equal(linuxEnv.PATH, "/usr/bin");
  assert.equal(linuxEnv.LD_LIBRARY_PATH, "/tmp/stage:/opt/existing");
  assert.equal(
    Object.keys(linuxEnv).some((key) => key.startsWith("DYLD_")),
    false,
  );

  const macEnv = buildProbeEnv({
    platformKey: "macos-aarch64",
    stagingDir: "/tmp/stage",
    baseEnv: { PATH: "/usr/bin", DYLD_FALLBACK_LIBRARY_PATH: "/evil" },
  });
  assert.equal(
    Object.keys(macEnv).some((key) => key.startsWith("DYLD_")),
    false,
  );
  assert.equal("LD_LIBRARY_PATH" in macEnv, false);

  const windowsEnv = buildProbeEnv({
    platformKey: "windows-x86_64",
    stagingDir: "C:\\temp\\runtime-stage",
    delimiter: ";",
    baseEnv: {
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      Path: "C:\\Program Files\\Microsoft Visual Studio\\VC\\bin;C:\\Windows\\System32",
      VCINSTALLDIR: "C:\\VS",
      VCToolsRedistDir: "C:\\VS\\Redist",
      VSINSTALLDIR: "C:\\VS",
      INCLUDE: "C:\\SDK\\include",
      LIB: "C:\\SDK\\lib",
      VisualStudioVersion: "17.0",
      RANDOM_BUILD_VAR: "should-not-leak",
      TEMP: "C:\\Temp",
      USERPROFILE: "C:\\Users\\runner",
    },
  });
  assert.equal(windowsEnv.PATH, "C:\\temp\\runtime-stage;C:\\Windows\\System32");
  assert.equal(Object.keys(windowsEnv).filter((key) => key.toUpperCase() === "PATH").length, 1);
  assert.equal(windowsEnv.SystemRoot, "C:\\Windows");
  assert.equal(windowsEnv.TEMP, "C:\\Temp");
  assert.equal(windowsEnv.USERPROFILE, "C:\\Users\\runner");
  for (const key of [
    "VCINSTALLDIR",
    "VCToolsRedistDir",
    "VSINSTALLDIR",
    "VisualStudioVersion",
    "RANDOM_BUILD_VAR",
    "INCLUDE",
    "LIB",
  ]) {
    assert.equal(key in windowsEnv, false, `${key} should be removed from Windows probe env`);
  }
});

test("macOS otool parsing and transitive closure resolution enforce flat @rpath closure", (t) => {
  const otoolOutput = [
    "/tmp/llama-server:",
    "\t@rpath/liba.dylib (compatibility version 0.0.0, current version 0.0.0)",
    "\t@rpath/libtmd.0.dylib (compatibility version 0.0.0, current version 0.0.0)",
    "\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)",
    "\t/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation (compatibility version 150.0.0, current version 5026.5.4)",
  ].join("\n");
  assert.deepEqual(parseMachODependencies(otoolOutput), [
    "@rpath/liba.dylib",
    "@rpath/libtmd.0.dylib",
    "/usr/lib/libSystem.B.dylib",
    "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
  ]);

  const root = makeTempDir(t);
  const upstreamDir = path.join(root, "upstream");
  fs.mkdirSync(upstreamDir);
  writeFile(upstreamDir, "llama-server");
  writeFile(upstreamDir, "liba.dylib");
  writeFile(upstreamDir, "libb.dylib");
  writeFile(upstreamDir, "unused.dylib");
  const deps = {
    "llama-server": [
      "@rpath/liba.dylib",
      "@rpath/liba.dylib",
      "/usr/lib/libSystem.B.dylib",
      "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
    ],
    "liba.dylib": ["@rpath/liba.dylib", "@rpath/libb.dylib"],
    "libb.dylib": ["@rpath/libb.dylib", "/usr/lib/libc++.1.dylib"],
  };
  const resolved = resolveMacRuntimeFiles({
    upstreamDir,
    readDependencies: (sourcePath) => deps[path.basename(sourcePath)] ?? [],
  });
  assert.deepEqual(
    resolved.map((file) => file.name),
    ["liba.dylib", "libb.dylib", "llama-server"],
  );
  assert.equal(
    resolved.find((file) => file.name === "unused.dylib"),
    undefined,
  );

  assert.throws(
    () =>
      resolveMacRuntimeFiles({
        upstreamDir,
        readDependencies: () => ["@rpath/libmissing.dylib"],
      }),
    /Missing macOS runtime dependency/u,
  );
  assert.throws(
    () =>
      resolveMacRuntimeFiles({
        upstreamDir,
        readDependencies: () => ["/opt/homebrew/lib/libfoo.dylib"],
      }),
    /Unsupported non-system macOS dependency/u,
  );
  assert.throws(
    () =>
      resolveMacRuntimeFiles({
        upstreamDir,
        readDependencies: () => ["@rpath/nested/liba.dylib"],
      }),
    /Nested macOS runtime dependency/u,
  );
});

test("Linux DT_NEEDED parsing and closure include dynamic ggml-cpu backend libraries", (t) => {
  const readelfOutput = [
    "0x0000000000000001 (NEEDED)             Shared library: [libllama-server-impl.so]",
    "0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]",
    "0x0000000000000001 (NEEDED)             Shared library: [libllama-server-impl.so]",
  ].join("\n");
  assert.deepEqual(parseElfNeededOutput(readelfOutput), ["libc.so.6", "libllama-server-impl.so"]);
  const objdumpOutput = ["  NEEDED       libllama-so.so", "  NEEDED       libc.so.6"].join("\n");
  assert.deepEqual(parseElfNeededOutput(objdumpOutput), ["libc.so.6", "libllama-so.so"]);
  assert.equal(isAllowedLinuxSystemLibrary("libssl.so.3"), true);
  assert.equal(isAllowedLinuxSystemLibrary("ld-linux-x86-64.so.2"), true);
  assert.equal(isAllowedLinuxSystemLibrary("libweird.so.1"), false);

  const upstreamDir = makeTempDir(t);
  for (const name of [
    "llama-server",
    "libllama-server-impl.so",
    "libllama.so.0",
    "libggml-base.so.0",
    "libggml-cpu-x64.so",
    "libggml-cpu-haswell.so",
    "libbackend-extra.so.1",
    "libunused.so.1",
  ]) {
    writeFile(upstreamDir, name);
  }
  const needed = {
    "llama-server": ["libllama-server-impl.so", "libc.so.6", "libstdc++.so.6"],
    "libllama-server-impl.so": ["libllama.so.0", "libggml-base.so.0", "libssl.so.3"],
    "libllama.so.0": ["libggml-base.so.0", "libm.so.6"],
    "libggml-base.so.0": ["libgomp.so.1"],
    "libggml-cpu-x64.so": ["libggml-base.so.0", "libgcc_s.so.1"],
    // 动态后端依赖 server 静态闭包之外的本地库，必须被递归解析并收入归档。
    "libggml-cpu-haswell.so": ["libggml-base.so.0", "libbackend-extra.so.1", "libgomp.so.1"],
    "libbackend-extra.so.1": ["libgomp.so.1"],
  };
  const resolved = resolveLinuxRuntimeFiles({
    upstreamDir,
    readNeeded: (sourcePath) => needed[path.basename(sourcePath)] ?? [],
  });
  assert.deepEqual(
    resolved.map((file) => file.name),
    [
      "libbackend-extra.so.1",
      "libggml-base.so.0",
      "libggml-cpu-haswell.so",
      "libggml-cpu-x64.so",
      "libllama-server-impl.so",
      "libllama.so.0",
      "llama-server",
    ],
  );

  // 动态后端依赖闭包外且未随上游提供的本地库时必须直接失败。
  assert.throws(
    () =>
      resolveLinuxRuntimeFiles({
        upstreamDir,
        readNeeded: (sourcePath) =>
          path.basename(sourcePath) === "libggml-cpu-haswell.so"
            ? ["libmissing-backend-dep.so.1"]
            : [],
      }),
    /Unsupported non-system Linux dependency libmissing-backend-dep\.so\.1 referenced by libggml-cpu-haswell\.so/u,
  );

  assert.throws(
    () =>
      resolveLinuxRuntimeFiles({
        upstreamDir,
        readNeeded: () => ["libweird.so.1"],
      }),
    /Unsupported non-system Linux dependency libweird\.so\.1/u,
  );
});

test("ELF version token parsing and GLIBC baselines enforce x64 2.35 / arm64 2.39", () => {
  const readelfVersionOutput = [
    "Version needs section '.gnu.version_r' contains 2 entries:",
    "  0x0010:   Name: GLIBC_2.34  Flags: none  Version: 5",
    "  0x0010:   Name: GLIBC_2.2.5  Flags: none  Version: 3",
    "  0x0010:   Name: GLIBCXX_3.4.30  Flags: none  Version: 4",
    "  0x0010:   Name: GOMP_4.5  Flags: none  Version: 2",
  ].join("\n");
  const tokens = parseElfVersionTokens(readelfVersionOutput);
  assert.deepEqual([...tokens.glibc].toSorted(compareCodeUnits), ["GLIBC_2.2.5", "GLIBC_2.34"]);
  assert.deepEqual([...tokens.glibcxx], ["GLIBCXX_3.4.30"]);
  assert.deepEqual([...tokens.gomp], ["GOMP_4.5"]);
  assert.equal(maxSymbolVersion(tokens.glibc, "GLIBC_"), "2.34");
  assert.equal(maxSymbolVersion(tokens.glibcxx, "GLIBCXX_"), "3.4.30");

  const objdumpTokens = parseElfVersionTokens(
    "0000000000000000      DF *UND* 0000000000000000  (GLIBC_2.38) memcpy\n",
  );
  assert.equal(maxSymbolVersion(objdumpTokens.glibc, "GLIBC_"), "2.38");

  assert.equal(compareDottedVersions("2.34", "2.35"), -1);
  assert.equal(compareDottedVersions("2.38", "2.39"), -1);
  assert.equal(compareDottedVersions("2.9", "2.34"), -1);
  assert.equal(compareDottedVersions("2.34", "2.34.0"), 0);
  assert.throws(() => compareDottedVersions("x.y", "2.34"), /Invalid version string/u);

  const x64Ok = assertGlibcWithinBaseline({
    platformKey: "linux-x86_64",
    glibcTokens: new Set(["GLIBC_2.34", "GLIBC_2.17"]),
  });
  assert.deepEqual(x64Ok, { maxGlibc: "2.34", baseline: "2.35" });
  assert.throws(
    () =>
      assertGlibcWithinBaseline({
        platformKey: "linux-x86_64",
        glibcTokens: new Set(["GLIBC_2.36"]),
      }),
    /Linux GLIBC baseline exceeded for linux-x86_64/u,
  );
  assert.deepEqual(
    assertGlibcWithinBaseline({
      platformKey: "linux-aarch64",
      glibcTokens: new Set(["GLIBC_2.38"]),
    }),
    { maxGlibc: "2.38", baseline: "2.39" },
  );
  assert.throws(
    () =>
      assertGlibcWithinBaseline({
        platformKey: "linux-aarch64",
        glibcTokens: new Set(["GLIBC_2.40"]),
      }),
    /Linux GLIBC baseline exceeded for linux-aarch64/u,
  );
  assert.throws(
    () =>
      assertGlibcWithinBaseline({
        platformKey: "linux-x86_64",
        glibcTokens: new Set(),
      }),
    /No GLIBC symbol versions found/u,
  );
  assert.throws(
    () =>
      assertGlibcWithinBaseline({
        platformKey: "macos-aarch64",
        glibcTokens: new Set(["GLIBC_2.34"]),
      }),
    /no Linux GLIBC baseline configured/u,
  );
});

test("pure JS PE import parser reads PE32+ import directories and rejects malformed files", () => {
  const buffer = buildSyntheticPe(["KERNEL32.dll", "MSVCP140.dll", "vcruntime140.dll"]);
  assert.deepEqual(parsePeImports(buffer), ["kernel32.dll", "msvcp140.dll", "vcruntime140.dll"]);
  const emptyBuffer = buildSyntheticPe([]);
  assert.deepEqual(parsePeImports(emptyBuffer), []);

  assert.throws(() => parsePeImports(Buffer.alloc(8)), /out-of-bounds DOS header/u);
  const badMx = Buffer.from(buffer);
  badMx.writeUInt16LE(0, 0);
  assert.throws(() => parsePeImports(badMx), /missing MZ header/u);
  const truncated = buffer.subarray(0, 0x80);
  assert.throws(() => parsePeImports(truncated), /Malformed PE file/u);
});

test("Windows closure bundles dynamic ggml-cpu DLLs and VC++ runtime DLLs when required", (t) => {
  const root = makeTempDir(t);
  const upstreamDir = path.join(root, "upstream");
  const vcRuntimeDir = path.join(root, "vs-redist", "x64", "Microsoft.VC143.CRT");
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(vcRuntimeDir, { recursive: true });
  for (const name of [
    "llama-server.exe",
    "llama-server-impl.dll",
    "ggml-base.dll",
    "ggml.dll",
    "libomp140.x86_64.dll",
    "ggml-cpu-haswell.dll",
    "ggml-cpu-x64.dll",
    "unused-cli-impl.dll",
  ]) {
    writeFile(upstreamDir, name);
  }
  for (const name of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
    writeFile(vcRuntimeDir, name);
  }
  // x86 目录即使齐全也不允许被选用。
  const x86Dir = path.join(root, "vs-redist", "x86", "Microsoft.VC143.CRT");
  fs.mkdirSync(x86Dir, { recursive: true });
  for (const name of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
    writeFile(x86Dir, name);
  }
  const imports = {
    "llama-server.exe": ["KERNEL32.dll", "VCRUNTIME140.dll", "llama-server-impl.dll"],
    "llama-server-impl.dll": [
      "MSVCP140.dll",
      "VCRUNTIME140.dll",
      "VCRUNTIME140_1.dll",
      "ggml-base.dll",
      "ggml.dll",
      "KERNEL32.dll",
      "api-ms-win-crt-runtime-l1-1-0.dll",
    ],
    "ggml-base.dll": ["VCRUNTIME140.dll", "libomp140.x86_64.dll", "PSAPI.DLL"],
    "ggml.dll": ["ggml-base.dll", "VCRUNTIME140.dll"],
    "libomp140.x86_64.dll": ["VCRUNTIME140.dll", "VCRUNTIME140_1.dll"],
    "ggml-cpu-haswell.dll": ["ggml-base.dll", "VCRUNTIME140.dll", "libomp140.x86_64.dll"],
    "ggml-cpu-x64.dll": ["ggml-base.dll", "VCRUNTIME140.dll", "libomp140.x86_64.dll"],
  };
  const readImports = (sourcePath) => imports[path.basename(sourcePath)] ?? [];

  const bundled = resolveWindowsRuntimeFiles({
    upstreamDir,
    readImports,
    vcRuntimeMode: "bundle",
    vcRuntimeDir,
  });
  assert.deepEqual(
    bundled.files.map((file) => file.name),
    [
      "ggml-base.dll",
      "ggml-cpu-haswell.dll",
      "ggml-cpu-x64.dll",
      "ggml.dll",
      "libomp140.x86_64.dll",
      "llama-server-impl.dll",
      "llama-server.exe",
      "msvcp140.dll",
      "vcruntime140.dll",
      "vcruntime140_1.dll",
    ],
  );
  assert.deepEqual(bundled.bundledVcRuntimeDlls, [
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ]);
  assert.deepEqual(bundled.systemVcRuntimeDlls, []);
  assert.deepEqual(bundled.systemDependencies, ["kernel32.dll", "psapi.dll"]);
  assert.equal(
    bundled.files.some((file) => file.name === "unused-cli-impl.dll"),
    false,
  );

  const systemMode = resolveWindowsRuntimeFiles({
    upstreamDir,
    readImports,
    vcRuntimeMode: "system",
  });
  assert.equal(
    systemMode.files.some((file) => /vcruntime|msvcp/iu.test(file.name)),
    false,
  );
  assert.deepEqual(systemMode.systemVcRuntimeDlls, [
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ]);
  assert.deepEqual(systemMode.bundledVcRuntimeDlls, []);

  assert.throws(
    () =>
      resolveWindowsRuntimeFiles({
        upstreamDir,
        readImports,
        vcRuntimeMode: "bundle",
        vcRuntimeDir: undefined,
      }),
    /Missing VC\+\+ runtime DLL/u,
  );

  const unknownRoot = path.join(root, "unknown");
  fs.mkdirSync(unknownRoot);
  writeFile(unknownRoot, "llama-server.exe");
  assert.throws(
    () =>
      resolveWindowsRuntimeFiles({
        upstreamDir: unknownRoot,
        readImports: () => ["KERNEL32.dll", "libunknown.dll"],
        vcRuntimeMode: "system",
      }),
    /Unsupported non-system Windows DLL dependency libunknown\.dll/u,
  );
  assert.throws(
    () =>
      resolveWindowsRuntimeFiles({
        upstreamDir: unknownRoot,
        readImports: () => ["KERNEL32.dll"],
        vcRuntimeMode: "invalid",
      }),
    /Invalid vcRuntimeMode/u,
  );

  assert.equal(findVcRuntimeDllDirectory(path.join(root, "vs-redist")), vcRuntimeDir);
  assert.equal(findVcRuntimeDllDirectory(path.join(root, "missing")), null);
  fs.rmSync(path.join(vcRuntimeDir, "vcruntime140_1.dll"));
  assert.equal(
    findVcRuntimeDllDirectory(path.join(root, "vs-redist")),
    null,
    "x64 redist 缺文件时不得回退到 x86 目录",
  );
});

test("findVcRuntimeDllDirectory prefers the latest non-onecore x64 redist and rejects onecore-only trees", (t) => {
  const root = makeTempDir(t);
  const msvcRoot = path.join(root, "MSVC");
  const requiredDlls = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];
  const writeDlls = (directory) => {
    fs.mkdirSync(directory, { recursive: true });
    for (const name of requiredDlls) writeFile(directory, name, `${directory}:${name}`);
  };
  const onecoreDir = path.join(msvcRoot, "14.29.30133", "onecore", "x64", "Microsoft.VC142.CRT");
  const olderDesktopDir = path.join(msvcRoot, "14.38.33135", "x64", "Microsoft.VC143.CRT");
  const latestDesktopDir = path.join(msvcRoot, "14.44.35207", "x64", "Microsoft.VC143.CRT");
  const latestSpectreDir = path.join(
    msvcRoot,
    "14.44.35207",
    "spectre",
    "x64",
    "Microsoft.VC143.CRT",
  );
  writeDlls(onecoreDir);
  writeDlls(olderDesktopDir);
  writeDlls(latestDesktopDir);
  writeDlls(latestSpectreDir);

  assert.equal(findVcRuntimeDllDirectory(msvcRoot), latestDesktopDir);
  assert.equal(
    selectPreferredVcRuntimeDirectory([olderDesktopDir, latestSpectreDir, onecoreDir]),
    latestSpectreDir,
  );
  assert.equal(
    selectPreferredVcRuntimeDirectory([
      olderDesktopDir,
      latestDesktopDir,
      latestSpectreDir,
      onecoreDir,
    ]),
    latestDesktopDir,
  );

  // 只有 onecore 变体时不能误用，必须返回 null 让构建失败。
  fs.rmSync(olderDesktopDir, { recursive: true, force: true });
  fs.rmSync(latestDesktopDir, { recursive: true, force: true });
  fs.rmSync(latestSpectreDir, { recursive: true, force: true });
  assert.equal(findVcRuntimeDllDirectory(msvcRoot), null);
});

test("stageRuntimeFiles copies regular files with deterministic modes and license", (t) => {
  const root = makeTempDir(t);
  const sourceDir = path.join(root, "source");
  fs.mkdirSync(sourceDir);
  const serverPath = writeFile(sourceDir, "llama-server", "server");
  const libPath = writeFile(sourceDir, "libllama.0.dylib", "lib");
  const licensePath = writeFile(sourceDir, "LICENSE", "MIT License\nPermission is hereby granted");
  const stagingDir = path.join(root, "staged");

  const staged = stageRuntimeFiles({
    files: [
      { name: "llama-server", sourcePath: serverPath },
      { name: "libllama.0.dylib", sourcePath: libPath },
    ],
    stagingDir,
    serverName: "llama-server",
    licenseSourcePath: licensePath,
  });
  assert.deepEqual(staged.files, [RUNTIME_LICENSE_FILE_NAME, "libllama.0.dylib", "llama-server"]);
  assert.deepEqual([...staged.executablePaths], ["llama-server"]);
  assert.equal(fs.statSync(path.join(stagingDir, "llama-server")).mode & 0o777, 0o755);
  assert.equal(fs.statSync(path.join(stagingDir, "libllama.0.dylib")).mode & 0o777, 0o644);
  assert.equal(fs.statSync(path.join(stagingDir, RUNTIME_LICENSE_FILE_NAME)).mode & 0o777, 0o644);
  assert.equal(
    fs.readFileSync(path.join(stagingDir, RUNTIME_LICENSE_FILE_NAME), "utf8"),
    "MIT License\nPermission is hereby granted",
  );

  assert.throws(
    () =>
      stageRuntimeFiles({
        files: [{ name: "libllama.0.dylib", sourcePath: libPath }],
        stagingDir: path.join(root, "missing-server"),
        serverName: "llama-server",
        licenseSourcePath: licensePath,
      }),
    /missing llama-server/u,
  );
  assert.throws(
    () =>
      stageRuntimeFiles({
        files: [{ name: "llama-server", sourcePath: serverPath }],
        stagingDir: path.join(root, "missing-license"),
        serverName: "llama-server",
        licenseSourcePath: path.join(root, "does-not-exist"),
      }),
    /LICENSE\.llama\.cpp source is required/u,
  );
  assert.equal(RUNTIME_PLATFORMS["windows-x86_64"].serverName, "llama-server.exe");
});

test("stageRuntimeFiles can add VC++ runtime notice and renderVcRuntimeNotice records source/version", (t) => {
  const root = makeTempDir(t);
  const sourceDir = path.join(root, "source");
  fs.mkdirSync(sourceDir);
  const serverPath = writeFile(sourceDir, "llama-server.exe", "server");
  const vcPath = writeFile(sourceDir, "msvcp140.dll", "vc-dll");
  const licensePath = writeFile(sourceDir, "LICENSE", "MIT License\nPermission is hereby granted");
  const stagingDir = path.join(root, "staged");

  const staged = stageRuntimeFiles({
    files: [
      { name: "llama-server.exe", sourcePath: serverPath },
      { name: "msvcp140.dll", sourcePath: vcPath },
    ],
    stagingDir,
    serverName: "llama-server.exe",
    licenseSourcePath: licensePath,
    extraFiles: [{ name: RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME, content: "VC runtime notice\n" }],
  });
  assert.deepEqual(staged.files, [
    RUNTIME_LICENSE_FILE_NAME,
    RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
    "llama-server.exe",
    "msvcp140.dll",
  ]);
  assert.equal(
    fs.statSync(path.join(stagingDir, RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME)).mode & 0o777,
    0o644,
  );
  assert.equal(
    fs.readFileSync(path.join(stagingDir, RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME), "utf8"),
    "VC runtime notice\n",
  );

  const notice = renderVcRuntimeNotice({
    noticeTemplate: "Static Microsoft redistribution notice body\n",
    runtimeVersion: "llama-b9789-r1",
    llamaCppTag: "b9789",
    platformKey: "windows-x86_64",
    vcRuntimeDirectory: "C:\\VS\\VC\\Redist\\MSVC\\14.44.35207\\x64\\Microsoft.VC143.CRT",
    sourceDescription:
      "Microsoft Visual C++ Redistributable x64 (Microsoft.VC143.CRT, MSVC redistributable version 14.44.35207) installed with Visual Studio on the Windows build runner",
    files: [
      { name: "vcruntime140.dll", version: "14.44.35207.1" },
      { name: "msvcp140.dll", version: "14.44.35207.1" },
    ],
  });
  assert.match(
    notice,
    /Local AI runtime: llama-b9789-r1 \(llama\.cpp b9789, platform windows-x86_64\)/u,
  );
  assert.match(notice, /MSVC redistributable version 14\.44\.35207/u);
  assert.match(notice, /x64\\Microsoft\.VC143\.CRT/u);
  assert.match(notice, /- msvcp140\.dll \(FileVersion: 14\.44\.35207\.1\)/u);
  assert.match(notice, /- vcruntime140\.dll \(FileVersion: 14\.44\.35207\.1\)/u);
  assert.match(notice, /Static Microsoft redistribution notice body/u);
  assert.ok(notice.indexOf("msvcp140.dll") < notice.indexOf("vcruntime140.dll"));
  assert.throws(
    () =>
      renderVcRuntimeNotice({
        noticeTemplate: "",
        runtimeVersion: "llama-b9789-r1",
        llamaCppTag: "b9789",
        platformKey: "windows-x86_64",
        vcRuntimeDirectory: "C:\\x64\\Microsoft.VC143.CRT",
        sourceDescription: "source",
        files: [{ name: "msvcp140.dll", version: "1" }],
      }),
    /notice template is required/u,
  );
  assert.throws(
    () =>
      renderVcRuntimeNotice({
        noticeTemplate: "body",
        runtimeVersion: "llama-b9789-r1",
        llamaCppTag: "b9789",
        platformKey: "windows-x86_64",
        vcRuntimeDirectory: "C:\\x64\\Microsoft.VC143.CRT",
        sourceDescription: "source",
        files: [],
      }),
    /at least one bundled DLL entry/u,
  );
});
