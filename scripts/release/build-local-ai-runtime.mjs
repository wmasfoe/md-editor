/**
 * @file build-local-ai-runtime.mjs
 * @description 在原生平台 runner 上构建单个平台的本地推理运行时归档（llama-server + 动态库 + LICENSE）
 * 并生成对应 manifest 平台条目 JSON。对应独立发版 workflow 的四个平台构建 job。
 *
 * 流程：
 * 1. 校验当前 host 与目标 platformKey 一致（禁止交叉重打包）；
 * 2. 下载 llama.cpp 官方 release 归档与 LICENSE（支持 --upstream-archive / --license-file 本地复用）；
 * 3. 解析最小运行时依赖闭包（macOS otool / Linux readelf / Windows PE 导入表 + 动态后端库）；
 * 4. 原生校验：macOS ad-hoc 签名 + 只读无 DYLD 探针；Linux 只读探针 + GLIBC 基线检查；
 *    Windows 全量 PE 导入表闭合检查 + 最小 PATH/临时环境探针；
 * 5. 写出确定性 `.tar.gz` 与 `<platformKey>.json`（manifest 条目）。
 *
 * Windows VC++ 运行库说明：llama.cpp 官方 b9789 Windows x64 预编译 DLL 依赖 MSVCP140.dll /
 * VCRUNTIME140.dll / VCRUNTIME140_1.dll，而上游 zip 不包含它们。构建脚本默认采用 Microsoft
 * 支持的 app-local 部署方式：仅从 runner 上 Visual C++ Redistributable 的 x64
 * `Microsoft.VC*.CRT` 目录原样复制这三个 DLL 到 runtime 归档根目录（与 llama-server.exe 同级），
 * 生成 `LICENSE.vc-runtime.txt`（记录来源目录、MSVC redistributable 版本与各 DLL FileVersion）
 * 并列入 manifest；归档与 manifest 逐文件记录/校验 sizeBytes + sha256。若找不到 x64 redists
 * 或 VC DLL 缺失则直接失败，不静默依赖宿主已安装运行库（`--vc-runtime-mode system` 仅作显式覆写）。
 *
 * 本地用法：
 *   node scripts/release/build-local-ai-runtime.mjs --platform macos-aarch64 --output-dir dist-local-ai-runtime
 *   node scripts/release/build-local-ai-runtime.mjs --platform windows-x86_64 --vc-runtime-dir <dir>
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LLAMA_CPP_TAG,
  DEFAULT_RUNTIME_VERSION,
  RUNTIME_DOWNLOAD_ORIGIN,
  assertLlamaCppTag,
  assertRuntimePlatformKey,
  assertRuntimeVersion,
  compareCodeUnits,
  normalizePlatformManifestEntry,
  runtimeArchiveName,
  runtimeArchiveUrl,
  runtimeLicenseUrl,
  runtimeUpstreamArchiveName,
  runtimeUpstreamAssetUrl,
} from "./local-ai-runtime-contract.mjs";
import {
  assertNativeRuntimePlatform,
  buildProbeEnv,
  findVcRuntimeDllDirectory,
  isAllowedLinuxSystemLibrary,
  isVcRuntimeDll,
  isWindowsApiSetDll,
  isWindowsSystemDll,
  parseElfNeededOutput,
  parseElfVersionTokens,
  parseMachODependencies,
  parsePeImports,
  renderVcRuntimeNotice,
  resolveHostPlatformKey,
  resolveLinuxRuntimeFiles,
  resolveMacRuntimeFiles,
  resolveWindowsRuntimeFiles,
  selectPreferredVcRuntimeDirectory,
  stageRuntimeFiles,
  assertGlibcWithinBaseline,
} from "./local-ai-runtime-package.mjs";
import {
  parseDeterministicTarGz,
  sha256File,
  verifyRuntimeArchiveFile,
  writeRuntimeArchive,
} from "./local-ai-runtime-tar.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "../..");
const vcRuntimeNoticeTemplatePath = path.join(path.dirname(scriptPath), "LICENSE.vc-runtime.txt");

export function parseBuildArgs(argv) {
  const options = {
    platform: undefined,
    runtimeVersion: process.env.RUNTIME_VERSION || DEFAULT_RUNTIME_VERSION,
    llamaCppTag: process.env.LLAMA_CPP_TAG || DEFAULT_LLAMA_CPP_TAG,
    outputDir: path.resolve("dist-local-ai-runtime"),
    workDir: undefined,
    upstreamArchive: undefined,
    licenseFile: undefined,
    vcRuntimeDir: process.env.VC_RUNTIME_DIR,
    vcRuntimeMode: "bundle",
    keepWorkDir: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const readValue = (name) => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Expected a value after ${name}`);
      }
      index += 1;
      return next;
    };
    if (arg === "--platform") options.platform = readValue(arg);
    else if (arg.startsWith("--platform=")) options.platform = arg.slice("--platform=".length);
    else if (arg === "--runtime-version") options.runtimeVersion = readValue(arg);
    else if (arg.startsWith("--runtime-version=")) {
      options.runtimeVersion = arg.slice("--runtime-version=".length);
    } else if (arg === "--llama-cpp-tag") options.llamaCppTag = readValue(arg);
    else if (arg.startsWith("--llama-cpp-tag=")) {
      options.llamaCppTag = arg.slice("--llama-cpp-tag=".length);
    } else if (arg === "--output-dir") options.outputDir = path.resolve(readValue(arg));
    else if (arg.startsWith("--output-dir=")) {
      options.outputDir = path.resolve(arg.slice("--output-dir=".length));
    } else if (arg === "--work-dir") options.workDir = path.resolve(readValue(arg));
    else if (arg.startsWith("--work-dir=")) {
      options.workDir = path.resolve(arg.slice("--work-dir=".length));
    } else if (arg === "--upstream-archive") options.upstreamArchive = path.resolve(readValue(arg));
    else if (arg.startsWith("--upstream-archive=")) {
      options.upstreamArchive = path.resolve(arg.slice("--upstream-archive=".length));
    } else if (arg === "--license-file") options.licenseFile = path.resolve(readValue(arg));
    else if (arg.startsWith("--license-file=")) {
      options.licenseFile = path.resolve(arg.slice("--license-file=".length));
    } else if (arg === "--vc-runtime-dir") options.vcRuntimeDir = path.resolve(readValue(arg));
    else if (arg.startsWith("--vc-runtime-dir=")) {
      options.vcRuntimeDir = path.resolve(arg.slice("--vc-runtime-dir=".length));
    } else if (arg === "--vc-runtime-mode") options.vcRuntimeMode = readValue(arg);
    else if (arg.startsWith("--vc-runtime-mode=")) {
      options.vcRuntimeMode = arg.slice("--vc-runtime-mode=".length);
    } else if (arg === "--keep-work-dir") options.keepWorkDir = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/release/build-local-ai-runtime.mjs [options]

Options:
  --platform <platformKey>         macos-aarch64 | linux-x86_64 | linux-aarch64 | windows-x86_64 (default: current host)
  --runtime-version <version>      default: env RUNTIME_VERSION or ${DEFAULT_RUNTIME_VERSION}
  --llama-cpp-tag <tag>            default: env LLAMA_CPP_TAG or ${DEFAULT_LLAMA_CPP_TAG}
  --output-dir <dir>               default: dist-local-ai-runtime
  --work-dir <dir>                 default: fresh temp directory
  --upstream-archive <file>        reuse a pre-downloaded upstream llama.cpp release archive
  --license-file <file>            reuse a local LICENSE file instead of extracting/fetching
  --vc-runtime-dir <dir>           directory containing VC++ redistributable DLLs (Windows bundle mode)
  --vc-runtime-mode <bundle|system> default: bundle (system only if explicitly chosen)
  --keep-work-dir                  keep temp working directory for inspection
  -h, --help                       show this help`);
}

function log(message) {
  console.log(`[build-local-ai-runtime] ${message}`);
}

async function downloadFile(url, destination, { retries = 3 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      log(`Downloading ${url} (attempt ${attempt}/${retries})`);
      const response = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": "Inkpoint-Local-AI-Runtime-Builder/1.0" },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) {
        throw new Error("Downloaded file is empty");
      }
      fs.writeFileSync(destination, bytes);
      return destination;
    } catch (error) {
      lastError = error;
      log(`Download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(
    `Failed to download ${url} after ${retries} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

function runChecked(command, args, { capture = false, timeout, env } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: env ?? process.env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    timeout,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`Failed to run ${command} ${args.join(" ")}: ${result.error.message}`);
  }
  if ((result.status ?? 1) !== 0) {
    const details = capture
      ? `\nstdout:\n${result.stdout ?? ""}\nstderr:\n${result.stderr ?? ""}`
      : "";
    throw new Error(
      `Command failed (${result.status ?? "signal"}): ${command} ${args.join(" ")}${details}`,
    );
  }
  return capture ? (result.stdout ?? "") : "";
}

function resolveTarExecutable() {
  if (process.platform === "win32") {
    // Windows runner 自带 System32 bsdtar，可解压 zip；避免 PATH 上的 GNU tar 或 PowerShell 引号坑。
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(systemTar)) return systemTar;
  }
  return "tar";
}

function extractArchive(archivePath, destinationDir) {
  fs.mkdirSync(destinationDir, { recursive: true });
  runChecked(resolveTarExecutable(), ["-xf", archivePath, "-C", destinationDir]);
}

function findUniqueFile(rootDir, fileName) {
  const matches = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.name === fileName) matches.push(fullPath);
    }
  };
  walk(rootDir);
  if (matches.length === 0) {
    throw new Error(`Could not find ${fileName} in extracted upstream archive`);
  }
  if (matches.length > 1) {
    throw new Error(`Found multiple ${fileName} files in extracted upstream archive`);
  }
  return matches[0];
}

function validateLicenseFile(licensePath) {
  const content = fs.readFileSync(licensePath, "utf8");
  if (content.length < 100 || !/Permission is hereby granted|MIT License/iu.test(content)) {
    throw new Error(`Unexpected llama.cpp LICENSE content at ${licensePath}`);
  }
}

function readElfNeeded(filePath) {
  try {
    const output = execFileSync("readelf", ["-d", filePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseElfNeededOutput(output);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new Error(`readelf -d failed for ${filePath}: ${error.message}`, { cause: error });
    }
  }
  const output = execFileSync("objdump", ["-p", filePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return parseElfNeededOutput(output);
}

function readOtoolDependencies(filePath) {
  const output = execFileSync("otool", ["-L", filePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return parseMachODependencies(output);
}

function resolveVcRuntimeDirectory(explicitDir) {
  const candidate = explicitDir || process.env.VC_RUNTIME_DIR;
  if (candidate) {
    const resolved = findVcRuntimeDllDirectory(candidate);
    if (!resolved) {
      throw new Error(
        `VC++ runtime DLLs not found under ${candidate}; expected msvcp140.dll, vcruntime140.dll, vcruntime140_1.dll`,
      );
    }
    return resolved;
  }
  if (process.platform === "win32") {
    const vswhere = path.join(
      process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      "Microsoft Visual Studio",
      "Installer",
      "vswhere.exe",
    );
    if (fs.existsSync(vswhere)) {
      const output = runChecked(
        vswhere,
        ["-all", "-products", "*", "-property", "installationPath"],
        { capture: true },
      );
      const installPaths = output
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      const candidates = [];
      for (const installPath of installPaths) {
        const redistRoot = path.join(installPath, "VC", "Redist", "MSVC");
        const resolved = findVcRuntimeDllDirectory(redistRoot);
        if (resolved) candidates.push(resolved);
      }
      const preferred = selectPreferredVcRuntimeDirectory(candidates);
      if (preferred) return preferred;
    }
  }
  throw new Error(
    "VC++ runtime DLLs (msvcp140.dll, vcruntime140.dll, vcruntime140_1.dll) were not found; pass --vc-runtime-dir pointing at the x64 Microsoft.VC*.CRT redistributable directory",
  );
}

/** 从 x64 Microsoft.VC*.CRT 路径提取来源描述与 MSVC redistributable 版本，写入归档声明。 */
function describeVcRuntimeSource(vcRuntimeDirectory) {
  const parts = vcRuntimeDirectory.replaceAll("\\", "/").split("/").filter(Boolean);
  const crtDirectoryName = parts.at(-1) ?? "Microsoft.VC*.CRT";
  const x64Index = parts.findLastIndex((part) => part.toLowerCase() === "x64");
  const candidateVersion = x64Index > 0 ? parts[x64Index - 1] : undefined;
  const redistributableVersion =
    candidateVersion && /^\d+(?:\.\d+)+$/u.test(candidateVersion) ? candidateVersion : "unknown";
  return `Microsoft Visual C++ Redistributable x64 (${crtDirectoryName}, MSVC redistributable version ${redistributableVersion}) installed with Visual Studio on the Windows build runner`;
}

/** 读取 Windows PE 的 FileVersion（仅 win32 真实构建时调用，写入 LICENSE.vc-runtime.txt）。 */
function readWindowsFileVersion(filePath) {
  if (process.platform !== "win32") return "unknown";
  try {
    const escaped = filePath.replaceAll("'", "''");
    const output = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Item -LiteralPath '${escaped}').VersionInfo.FileVersion`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    return output.trim().split(/\r?\n/u)[0]?.trim() || "unknown";
  } catch (error) {
    log(
      `Warning: could not read FileVersion for ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "unknown";
  }
}

function verifyStagedMachOClosure(stagingDir) {
  const names = new Set(fs.readdirSync(stagingDir));
  for (const name of names) {
    if (name === "LICENSE.llama.cpp") continue;
    const filePath = path.join(stagingDir, name);
    for (const dependency of readOtoolDependencies(filePath)) {
      if (dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/")) {
        continue;
      }
      let dependencyName;
      if (dependency.startsWith("@rpath/")) {
        dependencyName = dependency.slice("@rpath/".length);
      } else if (dependency.startsWith("@loader_path/")) {
        dependencyName = dependency.slice("@loader_path/".length);
      } else if (dependency.startsWith("@executable_path/")) {
        dependencyName = dependency.slice("@executable_path/".length);
      } else {
        throw new Error(
          `Staged macOS file ${name} references unsupported non-system dependency ${dependency}`,
        );
      }
      if (!names.has(dependencyName)) {
        throw new Error(`Staged macOS file ${name} has unmet dependency ${dependencyName}`);
      }
    }
  }
}

function verifyStagedLinuxClosure(stagingDir) {
  const names = new Set(fs.readdirSync(stagingDir));
  for (const name of names) {
    if (name === "LICENSE.llama.cpp") continue;
    const filePath = path.join(stagingDir, name);
    const header = Buffer.alloc(4);
    const descriptor = fs.openSync(filePath, "r");
    try {
      fs.readSync(descriptor, header, 0, 4, 0);
    } finally {
      fs.closeSync(descriptor);
    }
    if (header.toString("latin1") !== "\u007fELF") continue;
    for (const needed of readElfNeeded(filePath)) {
      if (names.has(needed) || isAllowedLinuxSystemLibrary(needed)) continue;
      throw new Error(`Staged Linux file ${name} has unmet dependency ${needed}`);
    }
  }
}

function scanLinuxGlibc(stagingDir, platformKey) {
  const tokens = { glibc: new Set(), glibcxx: new Set(), gomp: new Set() };
  let scannedFiles = 0;
  for (const name of fs.readdirSync(stagingDir).toSorted(compareCodeUnits)) {
    if (name === "LICENSE.llama.cpp") continue;
    const filePath = path.join(stagingDir, name);
    const header = Buffer.alloc(4);
    const descriptor = fs.openSync(filePath, "r");
    try {
      fs.readSync(descriptor, header, 0, 4, 0);
    } finally {
      fs.closeSync(descriptor);
    }
    if (header.toString("latin1") !== "\u007fELF") continue;
    let output;
    try {
      output = execFileSync("readelf", ["-V", filePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw new Error(`readelf -V failed for ${filePath}: ${error.message}`, { cause: error });
      }
      output = execFileSync("objdump", ["-T", filePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    scannedFiles += 1;
    const fileTokens = parseElfVersionTokens(output);
    for (const token of fileTokens.glibc) tokens.glibc.add(token);
    for (const token of fileTokens.glibcxx) tokens.glibcxx.add(token);
    for (const token of fileTokens.gomp) tokens.gomp.add(token);
  }
  if (scannedFiles === 0) {
    throw new Error("No ELF files found while scanning Linux GLIBC requirements");
  }
  const baselineResult = assertGlibcWithinBaseline({
    platformKey,
    glibcTokens: tokens.glibc,
  });
  log(
    `GLIBC scan passed: highest=${baselineResult.maxGlibc} baseline=${baselineResult.baseline} (files=${scannedFiles})`,
  );
  return { ...baselineResult, scannedFiles };
}

function verifyStagedWindowsImports(stagingDir, vcRuntimeMode) {
  const stagedBinaryNames = fs
    .readdirSync(stagingDir)
    .filter((name) => /\.(?:exe|dll)$/iu.test(name))
    .map((name) => name.toLowerCase());
  const stagedNames = new Set(stagedBinaryNames);
  const systemDependencies = new Set();
  for (const name of fs.readdirSync(stagingDir).toSorted(compareCodeUnits)) {
    if (!/\.(?:exe|dll)$/iu.test(name)) continue;
    const imports = parsePeImports(fs.readFileSync(path.join(stagingDir, name)));
    for (const imported of imports) {
      if (isWindowsApiSetDll(imported) || stagedNames.has(imported)) continue;
      if (isVcRuntimeDll(imported)) {
        if (vcRuntimeMode === "system") continue;
        throw new Error(
          `Staged Windows file ${name} still imports VC++ runtime DLL ${imported} that is not bundled`,
        );
      }
      if (isWindowsSystemDll(imported)) {
        systemDependencies.add(imported);
        continue;
      }
      throw new Error(`Staged Windows file ${name} imports missing DLL ${imported}`);
    }
  }
  log(
    `Windows DLL import closure check passed: bundledBinaries=${stagedBinaryNames.length} (${stagedBinaryNames.join(", ")}) osDlls=${[...systemDependencies].toSorted(compareCodeUnits).join(", ") || "none"}`,
  );
}

function runProbe({
  stagingDir,
  executableName,
  args,
  env,
  cwd = os.tmpdir(),
  timeoutMs = 60_000,
}) {
  const executablePath = path.join(stagingDir, executableName);
  const result = spawnSync(executablePath, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(
      `Failed to execute ${executableName} ${args.join(" ")}: ${result.error.message}`,
    );
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(
      `${executableName} ${args.join(" ")} exited with ${result.status ?? "signal"}:
stdout:
${result.stdout ?? ""}
stderr:
${result.stderr ?? ""}`,
    );
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runNativeProbes({ platformKey, stagingDir, serverName, baseEnv }) {
  const env = buildProbeEnv({ platformKey, stagingDir, baseEnv });
  // 在全新的空临时目录执行探针，避免依赖 runner 当前工作目录/已装运行库。
  const probeCwd = fs.mkdtempSync(path.join(os.tmpdir(), "inkpoint-runtime-probe-"));
  if (platformKey === "windows-x86_64") {
    log(
      "Running Windows probe with minimal PATH (staging dir + System32), empty temp cwd and VC/VS/SDK env removed",
    );
  }
  const readOnly = platformKey === "macos-aarch64" || platformKey.startsWith("linux-");
  if (readOnly) {
    fs.chmodSync(stagingDir, 0o555);
  }
  try {
    const versionResult = runProbe({
      stagingDir,
      executableName: serverName,
      args: ["--version"],
      env,
      cwd: probeCwd,
    });
    const versionOutput = `${versionResult.stdout}${versionResult.stderr}`;
    if (!/version:/iu.test(versionOutput)) {
      throw new Error(`Unexpected --version output from ${serverName}: ${versionOutput}`);
    }
    log(`${serverName} --version: ${versionOutput.trim().split(/\r?\n/u)[0]}`);

    // --list-devices 会触发 ggml 后端注册/动态后端加载，额外证明动态库闭包可用。
    const devicesResult = runProbe({
      stagingDir,
      executableName: serverName,
      args: ["--list-devices"],
      env,
      cwd: probeCwd,
    });
    const devicesOutput = `${devicesResult.stdout}${devicesResult.stderr}`.trim();
    log(`${serverName} --list-devices: ${devicesOutput.split(/\r?\n/u).join(" | ")}`);
  } finally {
    if (readOnly) {
      fs.chmodSync(stagingDir, 0o755);
    }
    fs.rmSync(probeCwd, { recursive: true, force: true });
  }
}

function nativeVerification({ platformKey, stagingDir, serverName, options }) {
  if (platformKey === "macos-aarch64") {
    const entitlementsPath = path.join(repoRoot, "apps/desktop/src-tauri/entitlements.plist");
    if (!fs.existsSync(entitlementsPath)) {
      throw new Error(`Missing macOS entitlements file: ${entitlementsPath}`);
    }
    const fileNames = fs.readdirSync(stagingDir).toSorted(compareCodeUnits);
    const libraries = fileNames.filter(
      (name) => name !== serverName && name !== "LICENSE.llama.cpp",
    );
    for (const name of [...libraries, serverName]) {
      const filePath = path.join(stagingDir, name);
      log(`Ad-hoc signing ${name} (hardened runtime + entitlements)`);
      runChecked("codesign", [
        "--force",
        "--sign",
        "-",
        "--options",
        "runtime",
        "--entitlements",
        entitlementsPath,
        filePath,
      ]);
      runChecked("codesign", ["--verify", "--strict", filePath]);
    }
    verifyStagedMachOClosure(stagingDir);
    log("otool -L dependency closure verified after signing");
    runNativeProbes({ platformKey, stagingDir, serverName, baseEnv: process.env });
    return {};
  }

  if (platformKey === "linux-x86_64" || platformKey === "linux-aarch64") {
    verifyStagedLinuxClosure(stagingDir);
    const glibc = scanLinuxGlibc(stagingDir, platformKey);
    runNativeProbes({ platformKey, stagingDir, serverName, baseEnv: process.env });
    return { glibc };
  }

  if (platformKey === "windows-x86_64") {
    verifyStagedWindowsImports(stagingDir, options.vcRuntimeMode);
    runNativeProbes({ platformKey, stagingDir, serverName, baseEnv: process.env });
    return {};
  }

  throw new Error(`Unsupported runtime platform ${platformKey}`);
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseBuildArgs(argv);
  if (options.help) {
    printHelp();
    return;
  }
  assertRuntimeVersion(options.runtimeVersion);
  assertLlamaCppTag(options.llamaCppTag);
  const platformKey = options.platform ?? resolveHostPlatformKey();
  assertRuntimePlatformKey(platformKey);
  const config = assertNativeRuntimePlatform(platformKey);
  const serverName = config.serverName;

  log(
    `Building ${platformKey} runtime ${options.runtimeVersion} (llama.cpp ${options.llamaCppTag})`,
  );
  log(
    `Host ${process.platform}/${process.arch} matches native ${config.hostPlatform}/${config.hostArch}`,
  );

  const workDir =
    options.workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "inkpoint-local-ai-runtime-"));
  fs.mkdirSync(workDir, { recursive: true });
  const cleanup = () => {
    if (options.keepWorkDir) {
      log(`Keeping work directory ${workDir}`);
      return;
    }
    try {
      fs.chmodSync(path.join(workDir, "staged"), 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(workDir, { recursive: true, force: true });
  };

  try {
    const upstreamArchiveNameValue = runtimeUpstreamArchiveName(options.llamaCppTag, platformKey);
    let upstreamArchivePath = options.upstreamArchive;
    if (upstreamArchivePath) {
      if (!fs.existsSync(upstreamArchivePath)) {
        throw new Error(`Upstream archive does not exist: ${upstreamArchivePath}`);
      }
      log(`Using pre-downloaded upstream archive ${upstreamArchivePath}`);
    } else {
      upstreamArchivePath = path.join(workDir, upstreamArchiveNameValue);
      const upstreamUrl = runtimeUpstreamAssetUrl(options.llamaCppTag, platformKey);
      await downloadFile(upstreamUrl, upstreamArchivePath);
    }
    const upstreamArchiveSha = sha256File(upstreamArchivePath);
    log(
      `Upstream archive: ${upstreamArchiveNameValue} size=${fs.statSync(upstreamArchivePath).size} sha256=${upstreamArchiveSha}`,
    );

    const extractDir = path.join(workDir, "extract");
    extractArchive(upstreamArchivePath, extractDir);
    const serverPath = findUniqueFile(extractDir, serverName);
    const upstreamDir = path.dirname(serverPath);

    let licenseSourcePath = options.licenseFile;
    if (licenseSourcePath) {
      if (!fs.existsSync(licenseSourcePath)) {
        throw new Error(`License file does not exist: ${licenseSourcePath}`);
      }
    } else {
      const extractedCandidates = ["LICENSE", "LICENSE.llama.cpp", "LICENSE.txt"]
        .map((name) => path.join(upstreamDir, name))
        .filter((candidate) => fs.existsSync(candidate));
      if (extractedCandidates.length > 0) {
        licenseSourcePath = extractedCandidates[0];
      } else {
        licenseSourcePath = path.join(workDir, "LICENSE.llama.cpp");
        await downloadFile(runtimeLicenseUrl(options.llamaCppTag), licenseSourcePath);
      }
    }
    validateLicenseFile(licenseSourcePath);
    log(`Using LICENSE source: ${licenseSourcePath}`);

    let closureFiles;
    let resolutionMeta = {};
    let extraRuntimeFiles = [];
    if (platformKey === "macos-aarch64") {
      closureFiles = resolveMacRuntimeFiles({
        upstreamDir,
        serverName,
        readDependencies: readOtoolDependencies,
      });
    } else if (platformKey === "linux-x86_64" || platformKey === "linux-aarch64") {
      closureFiles = resolveLinuxRuntimeFiles({
        upstreamDir,
        serverName,
        readNeeded: readElfNeeded,
      });
    } else {
      let vcRuntimeDir;
      if (options.vcRuntimeMode === "bundle") {
        vcRuntimeDir = resolveVcRuntimeDirectory(options.vcRuntimeDir);
        log(`Using VC++ runtime DLL directory: ${vcRuntimeDir}`);
      } else if (options.vcRuntimeMode === "system") {
        log(
          "WARNING: vcRuntimeMode=system explicitly allows host-installed VC++ runtime DLL dependencies",
        );
      } else {
        throw new Error(`Invalid --vc-runtime-mode ${JSON.stringify(options.vcRuntimeMode)}`);
      }
      const resolved = resolveWindowsRuntimeFiles({
        upstreamDir,
        serverName,
        readImports: (filePath) => parsePeImports(fs.readFileSync(filePath)),
        vcRuntimeMode: options.vcRuntimeMode,
        vcRuntimeDir,
      });
      closureFiles = resolved.files;
      resolutionMeta = resolved;
      log(
        `Windows closure: files=${resolved.files.length} bundledVcRuntime=[${resolved.bundledVcRuntimeDlls.join(", ") || "none"}] systemVcRuntime=[${resolved.systemVcRuntimeDlls.join(", ") || "none"}] system=[${resolved.systemDependencies.join(", ") || "none"}]`,
      );
      const vcRuntimeFiles = resolved.files.filter((file) => isVcRuntimeDll(file.name));
      if (vcRuntimeFiles.length > 0) {
        if (!vcRuntimeDir) {
          throw new Error(
            "Bundled VC++ runtime DLLs require an x64 Microsoft.VC*.CRT source directory",
          );
        }
        const sourceDescription = describeVcRuntimeSource(vcRuntimeDir);
        const noticeFiles = vcRuntimeFiles.map((file) => ({
          name: file.name,
          version: readWindowsFileVersion(file.sourcePath),
        }));
        const noticeTemplate = fs.readFileSync(vcRuntimeNoticeTemplatePath, "utf8");
        const noticeContent = renderVcRuntimeNotice({
          noticeTemplate,
          runtimeVersion: options.runtimeVersion,
          llamaCppTag: options.llamaCppTag,
          platformKey,
          vcRuntimeDirectory: vcRuntimeDir,
          sourceDescription,
          files: noticeFiles,
        });
        extraRuntimeFiles = [{ name: resolved.vcRuntimeLicenseFile, content: noticeContent }];
        log(`VC++ runtime source: ${sourceDescription}`);
        log(`VC++ runtime directory (x64 only): ${vcRuntimeDir}`);
        log(
          `VC++ runtime notice ${resolved.vcRuntimeLicenseFile} will be added to manifest/archive with versions: ${noticeFiles
            .map((file) => `${file.name}=${file.version}`)
            .join(", ")}`,
        );
      }
    }

    log(
      `Selected ${closureFiles.length} runtime files: ${closureFiles.map((file) => file.name).join(", ")}`,
    );

    const stagingDir = path.join(workDir, "staged");
    stageRuntimeFiles({
      files: closureFiles,
      stagingDir,
      serverName,
      licenseSourcePath,
      extraFiles: extraRuntimeFiles,
    });

    const verification = nativeVerification({
      platformKey,
      stagingDir,
      serverName,
      options,
    });

    fs.mkdirSync(options.outputDir, { recursive: true });
    const archiveName = runtimeArchiveName(options.runtimeVersion, platformKey);
    const archivePath = path.join(options.outputDir, archiveName);
    const archiveResult = writeRuntimeArchive({
      filesDir: stagingDir,
      archivePath,
      executablePaths: [serverName],
    });

    const rawEntry = {
      archive: archiveName,
      url: runtimeArchiveUrl(options.runtimeVersion, platformKey, RUNTIME_DOWNLOAD_ORIGIN),
      sizeBytes: archiveResult.archiveSizeBytes,
      sha256: archiveResult.archiveSha256,
      files: archiveResult.files,
    };
    const entry = normalizePlatformManifestEntry(rawEntry, {
      platformKey,
      runtimeVersion: options.runtimeVersion,
      origin: RUNTIME_DOWNLOAD_ORIGIN,
    });
    verifyRuntimeArchiveFile({ archivePath, entry, platformKey });

    // 本地再次解包确认条目清单与 tar 结构完全符合契约（根目录扁平、普通文件、稳定排序）。
    const parsedEntries = parseDeterministicTarGz(fs.readFileSync(archivePath));
    if (parsedEntries.length !== entry.files.length) {
      throw new Error("Archive entry count verification failed");
    }

    const entryPath = path.join(options.outputDir, `${platformKey}.json`);
    fs.writeFileSync(entryPath, `${JSON.stringify(entry, null, 2)}\n`);

    log(`Archive written: ${archivePath}`);
    log(`Archive size=${entry.sizeBytes} bytes sha256=${entry.sha256} files=${entry.files.length}`);
    log(`Manifest entry written: ${entryPath}`);
    if (verification.glibc) {
      log(
        `Recorded GLIBC baseline result: max=${verification.glibc.maxGlibc} baseline=${verification.glibc.baseline}`,
      );
    }
    if (resolutionMeta.bundledVcRuntimeDlls?.length) {
      log(`Bundled VC++ runtime DLLs: ${resolutionMeta.bundledVcRuntimeDlls.join(", ")}`);
    }
    if (resolutionMeta.systemVcRuntimeDlls?.length) {
      log(`System VC++ runtime DLL dependencies: ${resolutionMeta.systemVcRuntimeDlls.join(", ")}`);
    }
  } finally {
    cleanup();
  }
}

const isDirectRun =
  process.argv[1] &&
  (import.meta.url.endsWith(process.argv[1]) ||
    fileURLToPath(import.meta.url) === path.resolve(process.argv[1]));

if (isDirectRun) {
  main().catch((error) => {
    console.error(
      `[build-local-ai-runtime] ERROR: ${error instanceof Error ? error.stack || error.message : String(error)}`,
    );
    process.exit(1);
  });
}
