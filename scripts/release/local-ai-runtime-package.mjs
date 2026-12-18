/**
 * @file local-ai-runtime-package.mjs
 * @description 单平台运行时归档的选择、依赖闭包解析、原生校验与暂存逻辑。
 *
 * 平台依赖闭包策略：
 * - macOS：从 llama-server 的 `otool -L` 递归解析 `@rpath` / `@loader_path` 依赖，
 *   只允许系统路径（`/System/Library`、`/usr/lib`）与同目录闭包；符号链接解引用后
 *   以依赖引用名落盘（归档内无符号链接）。
 * - Linux：用 `readelf -d` / `objdump -p` 解析 DT_NEEDED 静态闭包，并额外收入
 *   `libggml-cpu-*.so` 动态后端库；系统库按白名单放行，未知依赖直接失败。
 * - Windows：解析 PE 导入表计算静态闭包，并额外收入全部 `ggml-cpu-*.dll` 动态后端；
 *   仅允许 Windows 系统 DLL 与显式打包的 VC++ 运行库（缺失时失败，不静默依赖宿主）。
 *   随包的 VC++ 运行库仅来自 x64 `Microsoft.VC*.CRT` redistributable 目录（app-local），
 *   并在归档/manifest 中附带 `LICENSE.vc-runtime.txt`（来源目录、版本与 FileVersion 记录）。
 *
 * 本模块的解析函数均支持注入读取器，便于单元测试在不依赖真实二进制的情况下覆盖闭包逻辑；
 * 真正的签名、执行探针与 GLIBC 扫描在 build-local-ai-runtime.mjs 中调用并记录。
 */

import fs from "node:fs";
import path from "node:path";
import {
  RUNTIME_LICENSE_FILE_NAME,
  RUNTIME_PLATFORMS,
  RUNTIME_PLATFORM_KEYS,
  RUNTIME_VC_RUNTIME_DLL_NAMES,
  RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  assertRuntimePlatformKey,
  assertSafeRuntimeFileName,
  compareCodeUnits,
} from "./local-ai-runtime-contract.mjs";

export const DEFAULT_VC_RUNTIME_DLLS = Object.freeze([
  "msvcp140.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
]);

export function resolveHostPlatformKey(platform = process.platform, arch = process.arch) {
  const normalizedArch = arch === "x86_64" ? "x64" : arch === "aarch64" ? "arm64" : arch;
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    const config = RUNTIME_PLATFORMS[platformKey];
    if (config.hostPlatform === platform && config.hostArch === normalizedArch) {
      return platformKey;
    }
  }
  throw new Error(`Unsupported host platform for runtime build: ${platform}/${arch}`);
}

export function assertNativeRuntimePlatform(
  platformKey,
  { platform = process.platform, arch = process.arch } = {},
) {
  assertRuntimePlatformKey(platformKey);
  const config = RUNTIME_PLATFORMS[platformKey];
  const normalizedArch = arch === "x86_64" ? "x64" : arch === "aarch64" ? "arm64" : arch;
  if (platform !== config.hostPlatform || normalizedArch !== config.hostArch) {
    throw new Error(
      `Runtime platform ${platformKey} must be built on its native ${config.hostPlatform}/${config.hostArch} runner; current host is ${platform}/${arch}`,
    );
  }
  return config;
}

/** 将目录前置到冒号分隔的环境变量路径（忽略空段、避免重复），不破坏已有条目顺序。 */
export function prependEnvPath(existingValue, directory, delimiter = path.delimiter) {
  if (typeof directory !== "string" || directory.length === 0) {
    throw new Error("prependEnvPath requires a non-empty directory");
  }
  const entries = (existingValue ?? "").split(delimiter).filter(Boolean);
  if (entries.includes(directory)) {
    return entries.join(delimiter);
  }
  return [directory, ...entries].join(delimiter);
}

/**
 * 构造原生探针环境：清空所有 DYLD_*（防宿主库注入），Linux 自行把暂存目录前置到
 * LD_LIBRARY_PATH，同时保留调用方已有的其他路径项。
 */
export function buildProbeEnv({
  platformKey,
  stagingDir,
  baseEnv = process.env,
  delimiter = path.delimiter,
}) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith("DYLD_")) delete env[key];
  }
  if (platformKey.startsWith("linux-")) {
    env.LD_LIBRARY_PATH = prependEnvPath(env.LD_LIBRARY_PATH, stagingDir, delimiter);
  }
  if (platformKey === "windows-x86_64") {
    // 探针在隔离的临时目录中执行：只保留最小 Windows 系统环境变量，
    // 去掉 Visual Studio/VC++/SDK/构建工具环境变量，并把 PATH 收窄为
    // “暂存目录 + 系统 System32”，避免借用 runner 已安装的 VC++ runtime 或工具链目录。
    const allowed =
      /^(?:SystemRoot|SystemDrive|windir|TEMP|TMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES|OS|PROCESSOR_ARCHITECTURE|PROCESSOR_ARCHITEW6432|NUMBER_OF_PROCESSORS|COMSPEC|PATHEXT)$/iu;
    const minimalEnv = {};
    for (const [key, value] of Object.entries(baseEnv)) {
      if (allowed.test(key)) minimalEnv[key] = value;
    }
    const systemRoot = baseEnv.SystemRoot || baseEnv.SYSTEMROOT || baseEnv.windir || "C:\\Windows";
    minimalEnv.PATH = [stagingDir, path.win32.join(systemRoot, "System32")].join(delimiter);
    return minimalEnv;
  }
  return env;
}

function isInsideDirectory(rootRealPath, candidateRealPath) {
  return (
    candidateRealPath === rootRealPath || candidateRealPath.startsWith(`${rootRealPath}${path.sep}`)
  );
}

function readFlatFiles(directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const sourcePath = path.join(directory, entry.name);
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile()) continue;
    files.push({ name: entry.name, sourcePath });
  }
  return files;
}

function resolveFlatSource({ rawRoot, realRoot, fileName, label }) {
  assertSafeRuntimeFileName(fileName);
  const candidate = path.join(rawRoot, fileName);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Missing ${label}: ${fileName}`);
  }
  const realSource = fs.realpathSync(candidate);
  if (!isInsideDirectory(realRoot, realSource)) {
    throw new Error(`${label} escapes extraction root: ${fileName}`);
  }
  if (!fs.statSync(realSource).isFile()) {
    throw new Error(`${label} is not a regular file: ${fileName}`);
  }
  return realSource;
}

/** 解析 `otool -L` 输出中的依赖路径（跳过首行文件标题，保留自身 install name）。 */
export function parseMachODependencies(output) {
  const dependencies = [];
  const lines = String(output).split(/\r?\n/u);
  for (const line of lines) {
    const match = line.match(/^\s+(\S+)\s+\(compatibility version\b/u);
    if (match) {
      dependencies.push(match[1]);
    }
  }
  return dependencies;
}

/** 解析 `readelf -d` 或 `objdump -p` 输出中的 DT_NEEDED 共享库名。 */
export function parseElfNeededOutput(output) {
  const text = String(output);
  const names = [];
  for (const match of text.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/gu)) {
    names.push(match[1]);
  }
  if (names.length === 0) {
    for (const match of text.matchAll(/^\s*NEEDED\s+(\S+)\s*$/gmu)) {
      names.push(match[1]);
    }
  }
  return [...new Set(names)].toSorted(compareCodeUnits);
}

const LINUX_SYSTEM_LIBRARY_PATTERNS = [
  /^libc\.so\.\d+$/u,
  /^libm\.so\.\d+$/u,
  /^libstdc\+\+\.so\.\d+$/u,
  /^libgcc_s\.so\.\d+$/u,
  /^libgomp\.so\.\d+$/u,
  /^libssl\.so\.\d+$/u,
  /^libcrypto\.so\.\d+$/u,
  /^libpthread\.so\.\d+$/u,
  /^libdl\.so\.\d+$/u,
  /^librt\.so\.\d+$/u,
  /^libatomic\.so\.\d+$/u,
  /^libutil\.so\.\d+$/u,
  /^libz\.so\.\d+$/u,
  /^ld-linux-[a-z0-9_-]+\.so\.\d+$/u,
];

export function isAllowedLinuxSystemLibrary(name) {
  return LINUX_SYSTEM_LIBRARY_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * macOS 运行时闭包：llama-server + 全部传递依赖 dylib。
 * 只接受 `@rpath/`、`@loader_path/`、`@executable_path/` 引用（根目录扁平）与系统库路径。
 */
export function resolveMacRuntimeFiles({
  upstreamDir,
  serverName = "llama-server",
  readDependencies,
}) {
  const rawRoot = path.resolve(upstreamDir);
  const realRoot = fs.realpathSync(rawRoot);
  const files = new Map();
  const queue = [];

  const addDependency = (name, referencedBy) => {
    const sourcePath = resolveFlatSource({
      rawRoot,
      realRoot,
      fileName: name,
      label: `macOS runtime dependency referenced by ${referencedBy}`,
    });
    if (!files.has(name)) {
      files.set(name, sourcePath);
      queue.push([name, sourcePath]);
    }
  };

  addDependency(serverName, "runtime entry");
  while (queue.length > 0) {
    const [name, sourcePath] = queue.shift();
    const dependencies = readDependencies(sourcePath);
    for (const dependency of dependencies) {
      let dependencyName;
      if (dependency.startsWith("@rpath/")) {
        dependencyName = dependency.slice("@rpath/".length);
      } else if (dependency.startsWith("@loader_path/")) {
        dependencyName = dependency.slice("@loader_path/".length);
      } else if (dependency.startsWith("@executable_path/")) {
        dependencyName = dependency.slice("@executable_path/".length);
      } else if (dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/")) {
        continue;
      } else {
        throw new Error(
          `Unsupported non-system macOS dependency ${dependency} referenced by ${name}`,
        );
      }
      if (dependencyName.includes("/")) {
        throw new Error(
          `Nested macOS runtime dependency ${dependency} referenced by ${name} is not supported in flat archive`,
        );
      }
      addDependency(dependencyName, name);
    }
  }

  return [...files.entries()]
    .map(([name, sourcePath]) => ({ name, sourcePath }))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
}

/**
 * Linux 运行时文件：llama-server + DT_NEEDED 静态闭包 + 全部 `libggml-cpu-*.so` 动态后端。
 * 符号链接解引用后以 DT_NEEDED / 实际文件名落盘（归档无符号链接）。
 */
export function resolveLinuxRuntimeFiles({
  upstreamDir,
  serverName = "llama-server",
  readNeeded,
  dynamicBackendPattern = /^libggml-cpu-.*\.so$/u,
}) {
  const rawRoot = path.resolve(upstreamDir);
  const realRoot = fs.realpathSync(rawRoot);
  const files = new Map();
  const queue = [];

  const addLocalFile = (name) => {
    const sourcePath = resolveFlatSource({
      rawRoot,
      realRoot,
      fileName: name,
      label: "Linux runtime dependency",
    });
    if (!files.has(name)) {
      files.set(name, sourcePath);
      queue.push([name, sourcePath]);
    }
    return sourcePath;
  };

  addLocalFile(serverName, "runtime entry");

  // 动态后端库（如 libggml-cpu-haswell.so）由 ggml 运行时 dlopen，不在 DT_NEEDED 里，必须显式收入。
  // 必须在 drain 队列前加入，这样后端自身的 DT_NEEDED（可能引用 server 静态闭包之外的本地库）
  // 也会被递归解析并收入归档，避免发布缺依赖的后端。
  const upstreamEntries = fs
    .readdirSync(rawRoot)
    .toSorted(compareCodeUnits)
    .filter((name) => dynamicBackendPattern.test(name));
  for (const backendName of upstreamEntries) {
    if (files.has(backendName)) continue;
    const candidate = path.join(rawRoot, backendName);
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) continue;
    addLocalFile(backendName, "dynamic CPU backend");
  }

  while (queue.length > 0) {
    const [name, sourcePath] = queue.shift();
    const needed = readNeeded(sourcePath);
    for (const dependency of needed) {
      assertSafeRuntimeFileName(dependency);
      if (fs.existsSync(path.join(rawRoot, dependency))) {
        addLocalFile(dependency, name);
        continue;
      }
      if (isAllowedLinuxSystemLibrary(dependency)) continue;
      throw new Error(
        `Unsupported non-system Linux dependency ${dependency} referenced by ${name} is not present in upstream archive`,
      );
    }
  }

  return [...files.entries()]
    .map(([name, sourcePath]) => ({ name, sourcePath }))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
}

function ensurePeRange(buffer, offset, size, label) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > buffer.length) {
    throw new Error(`Malformed PE file: out-of-bounds ${label}`);
  }
}

/**
 * 纯 JS 解析 PE32/PE32+ 导入表 DLL 名（返回小写去重排序），无需 dumpbin / 第三方依赖，
 * 可在任意平台校验 Windows 产物或单元测试。
 */
export function parsePeImports(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error("PE payload must be a Buffer");
  }
  ensurePeRange(buffer, 0, 0x40, "DOS header");
  if (buffer.readUInt16LE(0) !== 0x5a4d) {
    throw new Error("Malformed PE file: missing MZ header");
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  ensurePeRange(buffer, peOffset, 24, "PE signature/COFF header");
  if (buffer.toString("latin1", peOffset, peOffset + 4) !== "PE\0\0") {
    throw new Error("Malformed PE file: missing PE signature");
  }
  const coff = peOffset + 4;
  const numberOfSections = buffer.readUInt16LE(coff + 2);
  const sizeOfOptionalHeader = buffer.readUInt16LE(coff + 16);
  const optionalOffset = peOffset + 24;
  ensurePeRange(buffer, optionalOffset, sizeOfOptionalHeader, "optional header");
  const magic = buffer.readUInt16LE(optionalOffset);
  let dataDirectoryOffset;
  let numberOfRvaOffset;
  if (magic === 0x20b) {
    dataDirectoryOffset = optionalOffset + 112;
    numberOfRvaOffset = optionalOffset + 108;
  } else if (magic === 0x10b) {
    dataDirectoryOffset = optionalOffset + 96;
    numberOfRvaOffset = optionalOffset + 92;
  } else {
    throw new Error(`Unsupported PE optional header magic 0x${magic.toString(16)}`);
  }
  ensurePeRange(buffer, numberOfRvaOffset, 4, "NumberOfRvaAndSizes");
  const numberOfRva = buffer.readUInt32LE(numberOfRvaOffset);
  if (numberOfRva < 2) return [];
  ensurePeRange(buffer, dataDirectoryOffset, 16, "import data directory");
  const importRva = buffer.readUInt32LE(dataDirectoryOffset + 8);
  const importSize = buffer.readUInt32LE(dataDirectoryOffset + 12);
  if (importRva === 0 || importSize === 0) return [];

  const sectionsOffset = optionalOffset + sizeOfOptionalHeader;
  const sections = [];
  for (let index = 0; index < numberOfSections; index += 1) {
    const offset = sectionsOffset + index * 40;
    ensurePeRange(buffer, offset, 40, "section header");
    const virtualSize = buffer.readUInt32LE(offset + 8);
    const virtualAddress = buffer.readUInt32LE(offset + 12);
    const sizeOfRawData = buffer.readUInt32LE(offset + 16);
    const pointerToRawData = buffer.readUInt32LE(offset + 20);
    sections.push({ virtualSize, virtualAddress, sizeOfRawData, pointerToRawData });
  }

  const rvaToOffset = (rva) => {
    for (const section of sections) {
      const span = Math.max(section.virtualSize, section.sizeOfRawData);
      if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
        const offset = section.pointerToRawData + (rva - section.virtualAddress);
        if (offset >= 0 && offset < buffer.length) return offset;
      }
    }
    throw new Error(`Malformed PE file: RVA 0x${rva.toString(16)} is not mapped`);
  };
  const readCStringAt = (offset) => {
    let end = offset;
    while (end < buffer.length && buffer[end] !== 0) end += 1;
    if (end >= buffer.length) {
      throw new Error("Malformed PE file: unterminated import DLL name");
    }
    return buffer.toString("latin1", offset, end);
  };

  const names = new Set();
  let descriptorOffset = rvaToOffset(importRva);
  let guard = 0;
  while (true) {
    ensurePeRange(buffer, descriptorOffset, 20, "import descriptor");
    const originalFirstThunk = buffer.readUInt32LE(descriptorOffset);
    const timeDateStamp = buffer.readUInt32LE(descriptorOffset + 4);
    const forwarderChain = buffer.readUInt32LE(descriptorOffset + 8);
    const nameRva = buffer.readUInt32LE(descriptorOffset + 12);
    const firstThunk = buffer.readUInt32LE(descriptorOffset + 16);
    if (
      originalFirstThunk === 0 &&
      timeDateStamp === 0 &&
      forwarderChain === 0 &&
      nameRva === 0 &&
      firstThunk === 0
    ) {
      break;
    }
    if (nameRva !== 0) {
      names.add(readCStringAt(rvaToOffset(nameRva)).toLowerCase());
    }
    descriptorOffset += 20;
    guard += 1;
    if (guard > 4096) {
      throw new Error("Malformed PE file: excessive import descriptors");
    }
  }
  return [...names].toSorted(compareCodeUnits);
}

const VC_RUNTIME_DLL_NAMES = new Set(RUNTIME_VC_RUNTIME_DLL_NAMES);

const WINDOWS_SYSTEM_DLL_NAMES = new Set([
  "advapi32.dll",
  "bcrypt.dll",
  "cfgmgmt32.dll",
  "cfgmgr32.dll",
  "combase.dll",
  "comctl32.dll",
  "comdlg32.dll",
  "crypt32.dll",
  "d3d11.dll",
  "d3d12.dll",
  "dbghelp.dll",
  "dxgi.dll",
  "dwmapi.dll",
  "gdi32.dll",
  "hid.dll",
  "imm32.dll",
  "iphlpapi.dll",
  "kernel32.dll",
  "mswsock.dll",
  "netapi32.dll",
  "ntdll.dll",
  "ole32.dll",
  "oleaut32.dll",
  "opengl32.dll",
  "pdh.dll",
  "powrprof.dll",
  "psapi.dll",
  "rpcrt4.dll",
  "secur32.dll",
  "setupapi.dll",
  "shell32.dll",
  "shlwapi.dll",
  "ucrtbase.dll",
  "user32.dll",
  "userenv.dll",
  "version.dll",
  "vulkan-1.dll",
  "winmm.dll",
  "wintrust.dll",
  "ws2_32.dll",
  "wtsapi32.dll",
]);

export function isWindowsApiSetDll(name) {
  return /^(?:api|ext)-ms-win-/iu.test(name);
}

export function isWindowsSystemDll(name) {
  return WINDOWS_SYSTEM_DLL_NAMES.has(name.toLowerCase());
}

export function isVcRuntimeDll(name) {
  return VC_RUNTIME_DLL_NAMES.has(name.toLowerCase());
}

/**
 * 递归查找 VC++ 可再分发目录（`<version>/x64/Microsoft.VC*.CRT`）中包含所需运行时 DLL 的目录。
 * 只接受桌面应用的 x64 redist 目录：父目录必须名为 `x64`，排除 `onecore`/`store` 等变体，
 * 并在多个候选目录中优先选择版本号更高的 MSVC redistributable。
 * 返回最佳候选的绝对路径或 null。
 */
const EXCLUDED_VC_REDIST_SEGMENTS = new Set(["onecore", "store"]);
const PENALIZED_VC_REDIST_SEGMENTS = new Set(["spectre"]);

function splitPathSegments(filePath) {
  return path
    .resolve(filePath)
    .split(/[\\/]+/u)
    .filter(Boolean);
}

function isX64RedistDirectory(directory) {
  const resolved = path.resolve(directory);
  if (path.basename(path.dirname(resolved)).toLowerCase() !== "x64") return false;
  if (!/^Microsoft\.VC.*\.CRT$/iu.test(path.basename(resolved))) return false;
  const segments = splitPathSegments(resolved).map((segment) => segment.toLowerCase());
  return !segments.some((segment) => EXCLUDED_VC_REDIST_SEGMENTS.has(segment));
}

function extractMsvcRedistVersion(directory) {
  const segments = splitPathSegments(directory);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (/^\d+(?:\.\d+)+$/u.test(segments[index])) return segments[index];
  }
  return null;
}

function compareVcRuntimeDirectoryPreference(left, right) {
  const leftVersion = extractMsvcRedistVersion(left);
  const rightVersion = extractMsvcRedistVersion(right);
  if (leftVersion && rightVersion) {
    const versionOrder = compareDottedVersions(leftVersion, rightVersion);
    if (versionOrder !== 0) return -versionOrder;
  } else if (leftVersion) {
    return -1;
  } else if (rightVersion) {
    return 1;
  }
  // 同版本下优先标准桌面 redist，而不是 spectre 插桩变体。
  const leftPenalized = splitPathSegments(left).some((segment) =>
    PENALIZED_VC_REDIST_SEGMENTS.has(segment.toLowerCase()),
  );
  const rightPenalized = splitPathSegments(right).some((segment) =>
    PENALIZED_VC_REDIST_SEGMENTS.has(segment.toLowerCase()),
  );
  if (leftPenalized !== rightPenalized) return leftPenalized ? 1 : -1;
  return compareCodeUnits(left, right);
}

export function selectPreferredVcRuntimeDirectory(directories) {
  const unique = [...new Set(directories.filter((directory) => Boolean(directory)))].map((dir) =>
    path.resolve(dir),
  );
  if (unique.length === 0) return null;
  return unique.toSorted(compareVcRuntimeDirectoryPreference)[0];
}

export function findVcRuntimeDllDirectory(
  rootDir,
  requiredNames = DEFAULT_VC_RUNTIME_DLLS,
  maxDepth = 8,
) {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const required = requiredNames.map((name) => name.toLowerCase());
  const matches = [];

  const hasAll = (directory) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const lowerNames = new Set(
      entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()),
    );
    return required.every((name) => lowerNames.has(name));
  };

  const walk = (directory, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    if (isX64RedistDirectory(directory) && hasAll(directory)) {
      matches.push(path.resolve(directory));
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      walk(path.join(directory, entry.name), depth + 1);
    }
  };
  walk(rootDir, 0);
  return selectPreferredVcRuntimeDirectory(matches);
}

function buildVcRuntimeSourceMap(vcRuntimeDir) {
  const map = new Map();
  if (!vcRuntimeDir) return map;
  if (!fs.existsSync(vcRuntimeDir) || !fs.statSync(vcRuntimeDir).isDirectory()) {
    throw new Error(`VC++ runtime directory does not exist: ${vcRuntimeDir}`);
  }
  for (const file of readFlatFiles(vcRuntimeDir)) {
    map.set(file.name.toLowerCase(), file);
  }
  return map;
}

/**
 * Windows 运行时闭包：llama-server.exe + PE 静态导入闭包 + 全部 `ggml-cpu-*.dll` 动态后端。
 *
 * VC++ 运行库策略：
 * - `bundle`（默认）：缺失的 VC++ 运行库 DLL 必须从 `vcRuntimeDir` 取到并随归档打包；
 * - `system`：仅在显式选择时放行，且把依赖记录到 `systemVcRuntimeDlls`（绝不静默）。
 */
export function resolveWindowsRuntimeFiles({
  upstreamDir,
  serverName = "llama-server.exe",
  readImports,
  vcRuntimeMode = "bundle",
  vcRuntimeDir,
}) {
  if (vcRuntimeMode !== "bundle" && vcRuntimeMode !== "system") {
    throw new Error(`Invalid vcRuntimeMode ${JSON.stringify(vcRuntimeMode)}`);
  }
  const rawRoot = path.resolve(upstreamDir);
  const realRoot = fs.realpathSync(rawRoot);
  const upstreamFiles = new Map(
    readFlatFiles(rawRoot).map((file) => [file.name.toLowerCase(), file]),
  );
  const vcRuntimeFiles = buildVcRuntimeSourceMap(vcRuntimeDir);
  const vcRealRoot = vcRuntimeDir ? fs.realpathSync(vcRuntimeDir) : null;

  const files = new Map();
  const queue = [];
  const systemDependencies = new Set();
  const systemVcRuntimeDlls = new Set();

  const addBundledFile = (lowerName) => {
    if (files.has(lowerName)) return true;
    const upstream = upstreamFiles.get(lowerName);
    const fromVc = vcRuntimeFiles.get(lowerName);
    const chosen = upstream ?? fromVc;
    if (!chosen) return false;
    const rawCandidate = path.resolve(chosen.sourcePath);
    const realCandidate = fs.realpathSync(rawCandidate);
    const allowedRoot = upstream ? realRoot : vcRealRoot;
    if (!allowedRoot || !isInsideDirectory(allowedRoot, realCandidate)) {
      throw new Error(`Runtime dependency escapes its source root: ${chosen.name}`);
    }
    assertSafeRuntimeFileName(chosen.name);
    if (!fs.statSync(realCandidate).isFile()) {
      throw new Error(`Runtime dependency is not a regular file: ${chosen.name}`);
    }
    files.set(lowerName, { name: chosen.name, sourcePath: realCandidate });
    queue.push([chosen.name, realCandidate]);
    return true;
  };

  if (!addBundledFile(serverName.toLowerCase())) {
    throw new Error(`Missing Windows runtime entry: ${serverName}`);
  }

  const processQueue = () => {
    while (queue.length > 0) {
      const [name, sourcePath] = queue.shift();
      for (const imported of readImports(sourcePath)) {
        const lowerName = imported.toLowerCase();
        if (isWindowsApiSetDll(lowerName) || files.has(lowerName)) continue;
        if (addBundledFile(lowerName)) continue;
        if (isVcRuntimeDll(lowerName)) {
          if (vcRuntimeMode === "system") {
            systemVcRuntimeDlls.add(lowerName);
            continue;
          }
          throw new Error(
            `Missing VC++ runtime DLL ${lowerName} imported by ${name}: provide --vc-runtime-dir (Visual C++ Redistributable) so the runtime does not depend on host-installed VC++ runtime`,
          );
        }
        if (isWindowsSystemDll(lowerName)) {
          systemDependencies.add(lowerName);
          continue;
        }
        throw new Error(
          `Unsupported non-system Windows DLL dependency ${lowerName} imported by ${name} is not present in upstream archive`,
        );
      }
    }
  };

  processQueue();

  // ggml 的动态 CPU 后端（ggml-cpu-haswell.dll 等）不在静态导入表里，必须全部收入并递归校验其依赖。
  for (const lowerName of [...upstreamFiles.keys()].toSorted(compareCodeUnits)) {
    if (!/^ggml-cpu-.*\.dll$/u.test(lowerName)) continue;
    if (!files.has(lowerName)) addBundledFile(lowerName);
  }
  processQueue();

  const bundledVcRuntimeDlls = [...files.values()]
    .filter((file) => isVcRuntimeDll(file.name))
    .map((file) => file.name.toLowerCase())
    .toSorted(compareCodeUnits);

  return {
    files: [...files.values()].toSorted((left, right) => compareCodeUnits(left.name, right.name)),
    systemDependencies: [...systemDependencies].toSorted(compareCodeUnits),
    vcRuntimeMode,
    bundledVcRuntimeDlls,
    systemVcRuntimeDlls: [...systemVcRuntimeDlls].toSorted(compareCodeUnits),
    vcRuntimeSourceDirectory: vcRuntimeDir ? path.resolve(vcRuntimeDir) : undefined,
    vcRuntimeLicenseFile: RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  };
}

/**
 * 将依赖闭包与许可证复制到暂存目录：所有条目都是普通文件（符号链接已解引用），
 * llama-server 权限 0755，其余文件与许可证 0644。
 */
export function stageRuntimeFiles({
  files,
  stagingDir,
  serverName,
  licenseSourcePath,
  licenseFileName = RUNTIME_LICENSE_FILE_NAME,
  extraFiles = [],
}) {
  fs.mkdirSync(stagingDir, { recursive: true });
  const existing = fs.readdirSync(stagingDir);
  if (existing.length > 0) {
    throw new Error(`Runtime staging directory must be empty: ${stagingDir}`);
  }
  if (!files.some((file) => file.name === serverName)) {
    throw new Error(`Runtime file closure is missing ${serverName}`);
  }
  if (!licenseSourcePath || !fs.existsSync(licenseSourcePath)) {
    throw new Error("Runtime LICENSE.llama.cpp source is required");
  }

  const names = new Set();
  for (const file of files) {
    const name = assertSafeRuntimeFileName(file.name);
    if (names.has(name)) throw new Error(`Duplicate runtime file: ${name}`);
    names.add(name);
    const destination = path.join(stagingDir, name);
    fs.copyFileSync(file.sourcePath, destination);
    fs.chmodSync(destination, name === serverName ? 0o755 : 0o644);
  }
  if (names.has(licenseFileName)) {
    throw new Error(`Runtime file closure unexpectedly contains ${licenseFileName}`);
  }
  const licenseDestination = path.join(stagingDir, licenseFileName);
  fs.copyFileSync(licenseSourcePath, licenseDestination);
  fs.chmodSync(licenseDestination, 0o644);

  const writtenNames = [...names, licenseFileName];
  for (const extraFile of extraFiles) {
    const extraName = assertSafeRuntimeFileName(extraFile.name);
    if (writtenNames.includes(extraName)) {
      throw new Error(`Duplicate runtime staging file: ${extraName}`);
    }
    if (typeof extraFile.content !== "string" || extraFile.content.length === 0) {
      throw new Error(`Extra runtime file ${extraName} must have non-empty text content`);
    }
    const extraDestination = path.join(stagingDir, extraName);
    fs.writeFileSync(extraDestination, extraFile.content, "utf8");
    fs.chmodSync(extraDestination, 0o644);
    writtenNames.push(extraName);
  }

  return {
    executablePaths: new Set([serverName]),
    files: writtenNames.toSorted(compareCodeUnits),
  };
}

/**
 * 生成随 Windows runtime 归档打包的 VC++ runtime 再分发声明文本：
 * 头部记录 runtime 版本、llama.cpp tag、x64 redist 来源目录与各 DLL 的 FileVersion，
 * 主体为仓库内 `scripts/release/LICENSE.vc-runtime.txt` 的声明正文。
 */
export function renderVcRuntimeNotice({
  noticeTemplate,
  runtimeVersion,
  llamaCppTag,
  platformKey,
  vcRuntimeDirectory,
  sourceDescription,
  files,
}) {
  if (typeof noticeTemplate !== "string" || noticeTemplate.trim().length === 0) {
    throw new Error("VC++ runtime notice template is required");
  }
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("VC++ runtime notice requires at least one bundled DLL entry");
  }
  const fileLines = files
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((file) => `  - ${file.name} (FileVersion: ${file.version || "unknown"})`);
  const header = [
    `Local AI runtime: ${runtimeVersion} (llama.cpp ${llamaCppTag}, platform ${platformKey})`,
    `Microsoft Visual C++ Redistributable source: ${sourceDescription}`,
    `Source directory (x64 Microsoft.VC*.CRT): ${vcRuntimeDirectory}`,
    "Packaging: app-local deployment; files copied unmodified into the runtime archive root",
    "Bundled Microsoft runtime DLLs and file versions:",
    ...fileLines,
    `Manifest file listing: every entry below is listed with sizeBytes + sha256 in manifest.json`,
  ].join("\n");
  return `${header}\n\n${noticeTemplate.trimEnd()}\n`;
}

/** 解析 readelf -V / objdump -T 输出中的符号版本 token（如 GLIBC_2.34、GLIBCXX_3.4.30）。 */
export function parseElfVersionTokens(output) {
  const text = String(output);
  const glibc = new Set();
  const glibcxx = new Set();
  const gomp = new Set();
  for (const match of text.matchAll(
    /\b(GLIBC(?:_[A-Z]+)*_\d+(?:\.\d+)*|GLIBCXX_[0-9.]+|GOMP_[0-9.]+)\b/gu,
  )) {
    const token = match[1];
    if (token.startsWith("GLIBCXX_")) {
      glibcxx.add(token);
    } else if (token.startsWith("GOMP_")) {
      gomp.add(token);
    } else if (token.startsWith("GLIBC_")) {
      glibc.add(token);
    }
  }
  return { glibc, glibcxx, gomp };
}

export function compareDottedVersions(left, right) {
  const leftParts = left.split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = right.split(".").map((part) => Number.parseInt(part, 10));
  if (leftParts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    throw new Error(`Invalid version string: ${left}`);
  }
  if (rightParts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    throw new Error(`Invalid version string: ${right}`);
  }
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

export function maxSymbolVersion(tokens, prefix) {
  const versions = [...tokens]
    .filter((token) => token.startsWith(prefix))
    .map((token) => token.slice(prefix.length))
    .filter((version) => /^\d+(?:\.\d+)*$/u.test(version));
  if (versions.length === 0) return null;
  return versions.toSorted(compareDottedVersions).at(-1) ?? null;
}

/**
 * 记录并校验 Linux 最高 GLIBC 符号版本是否不超过平台基线（x64 2.35 / arm64 2.39）。
 * 超基线必须失败退出，绝不静默发布不兼容包。
 */
export function assertGlibcWithinBaseline({ platformKey, glibcTokens, baseline }) {
  assertRuntimePlatformKey(platformKey);
  const configuredBaseline = RUNTIME_PLATFORMS[platformKey].glibcBaseline;
  if (!configuredBaseline) {
    throw new Error(`Platform ${platformKey} has no Linux GLIBC baseline configured`);
  }
  const effectiveBaseline = baseline ?? configuredBaseline;
  const maxGlibc = maxSymbolVersion(glibcTokens, "GLIBC_");
  if (!maxGlibc) {
    throw new Error(`No GLIBC symbol versions found while checking ${platformKey}`);
  }
  if (compareDottedVersions(maxGlibc, effectiveBaseline) > 0) {
    throw new Error(
      `Linux GLIBC baseline exceeded for ${platformKey}: highest imported GLIBC symbol version is ${maxGlibc}, baseline is ${effectiveBaseline}; refusing to publish incompatible runtime`,
    );
  }
  return { maxGlibc, baseline: effectiveBaseline };
}
