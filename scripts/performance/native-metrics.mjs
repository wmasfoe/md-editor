/**
 * @file native-metrics.mjs
 * @description 按平台/架构记录传入的原生安装包与安装目录实际大小。
 *
 * 任务口径要求：
 * - 安装包与安装目录由调用方按 `<platform>/<arch>=<path>` 传入；
 * - 缺测（未传入、路径不存在、类型不支持）必须显式标记，不能静默当成 0；
 * - 只读测量，不安装、不删除、不修改传入的路径（测试/构建清理由上层负责）。
 */

import { lstatSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

/** 发布工作流覆盖的原生目标；未传入的目标会以 missing 记录。 */
export const DEFAULT_NATIVE_TARGETS = [
  "darwin/arm64",
  "linux/x64",
  "linux/arm64",
  "windows/x64",
  "windows/arm64",
];

const TARGET_PATTERN = /^[a-z0-9]+\/[a-z0-9_]+$/iu;

/** 解析 `platform/arch` 目标标识。 */
export function parsePlatformArch(value) {
  const trimmed = String(value ?? "").trim();
  if (!TARGET_PATTERN.test(trimmed)) {
    throw new Error(`非法平台/架构标识：${value}（期望形如 linux/x64 或 darwin/arm64）`);
  }
  const [platform, arch] = trimmed.toLowerCase().split("/");
  return { target: `${platform}/${arch}`, platform, arch };
}

/** 解析 `target=path` 形式的可重复 CLI 参数。 */
export function parseTargetPathSpec(spec, optionName) {
  const text = String(spec ?? "");
  const separator = text.indexOf("=");
  if (separator <= 0 || separator === text.length - 1) {
    throw new Error(`${optionName} 需要 <platform>/<arch>=<path> 形式，收到：${text}`);
  }
  const { target } = parsePlatformArch(text.slice(0, separator));
  const path = text.slice(separator + 1).trim();
  if (!path) {
    throw new Error(`${optionName} 缺少路径：${text}`);
  }
  return { target, path };
}

/**
 * 测量单个文件或目录。
 * 目录采用递归 lstat（不跟随符号链接，避免越界或循环）：
 * - `bytes`：普通文件表观大小之和；
 * - `allocatedBytes`：Unix 上按 `stat.blocks * 512` 统计的实际占用块；
 * - `symlinks`：目录内符号链接数量（仅计数，不追进链接目标）。
 */
export function measurePathBytes(inputPath) {
  if (!inputPath) {
    return { status: "missing", reason: "not-provided", path: null };
  }
  const resolvedPath = resolve(inputPath);
  let stats;
  try {
    stats = lstatSync(resolvedPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { status: "missing", reason: "path-not-found", path: resolvedPath };
    }
    throw error;
  }

  if (stats.isFile()) {
    return {
      status: "measured",
      kind: "file",
      path: resolvedPath,
      bytes: stats.size,
      allocatedBytes: typeof stats.blocks === "number" ? stats.blocks * 512 : null,
    };
  }
  if (!stats.isDirectory()) {
    return {
      status: "missing",
      reason: "unsupported-path-kind",
      path: resolvedPath,
    };
  }

  let bytes = 0;
  let allocatedBytes = 0;
  let allocatedBytesAvailable = true;
  let files = 0;
  let directories = 0;
  let symlinks = 0;
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = resolve(directory, entry.name);
      const entryStats = lstatSync(entryPath);
      if (entryStats.isSymbolicLink()) {
        symlinks += 1;
        continue;
      }
      if (entryStats.isDirectory()) {
        directories += 1;
        walk(entryPath);
        continue;
      }
      if (entryStats.isFile()) {
        files += 1;
        bytes += entryStats.size;
        if (typeof entryStats.blocks === "number") {
          allocatedBytes += entryStats.blocks * 512;
        } else {
          allocatedBytesAvailable = false;
        }
      }
    }
  };
  walk(resolvedPath);

  return {
    status: "measured",
    kind: "directory",
    path: resolvedPath,
    bytes,
    allocatedBytes: allocatedBytesAvailable ? allocatedBytes : null,
    files,
    directories,
    symlinks,
  };
}

/**
 * 汇总所有目标。
 * @param {{ targets: string[], installers: {target: string, path: string}[], installDirs: {target: string, path: string}[] }} input
 */
export function measureNativeTargets({
  targets = DEFAULT_NATIVE_TARGETS,
  installers = [],
  installDirs = [],
}) {
  const normalizedTargets = new Set(targets.map((value) => parsePlatformArch(value).target));
  for (const item of [...installers, ...installDirs]) {
    normalizedTargets.add(parsePlatformArch(item.target).target);
  }

  const installerMap = new Map();
  for (const item of installers) {
    const { target } = parsePlatformArch(item.target);
    const list = installerMap.get(target) ?? [];
    list.push({ label: item.label ?? null, ...measurePathBytes(item.path) });
    installerMap.set(target, list);
  }
  const installDirMap = new Map();
  for (const item of installDirs) {
    const { target } = parsePlatformArch(item.target);
    const list = installDirMap.get(target) ?? [];
    list.push({ label: item.label ?? null, ...measurePathBytes(item.path) });
    installDirMap.set(target, list);
  }

  const results = [...normalizedTargets].toSorted().map((target) => {
    const { platform, arch } = parsePlatformArch(target);
    const targetInstallers = installerMap.get(target) ?? [];
    const targetInstallDirs = installDirMap.get(target) ?? [];
    const installerMissing = targetInstallers.length === 0;
    const installDirMissing = targetInstallDirs.length === 0;
    const measuredInstaller = targetInstallers.some((item) => item.status === "measured");
    const measuredInstallDir = targetInstallDirs.some((item) => item.status === "measured");
    const status =
      installerMissing && installDirMissing
        ? "missing"
        : measuredInstaller && measuredInstallDir
          ? "measured"
          : "partial";
    const missingParts = [];
    if (installerMissing) missingParts.push("installer");
    if (installDirMissing) missingParts.push("installDir");
    for (const item of targetInstallers.filter((entry) => entry.status !== "measured")) {
      missingParts.push(`installer(${item.reason})`);
    }
    for (const item of targetInstallDirs.filter((entry) => entry.status !== "measured")) {
      missingParts.push(`installDir(${item.reason})`);
    }
    return {
      target,
      platform,
      arch,
      status,
      missingParts,
      installers: targetInstallers,
      installDirs: targetInstallDirs,
    };
  });

  return {
    measurement: {
      definition:
        "installer 记录传入安装包文件实际字节；installDir 记录目录内普通文件字节之和与实际占用块（不跟随符号链接）。",
      targets: [...normalizedTargets].toSorted(),
    },
    results,
    missingTargets: results.filter((item) => item.status !== "measured").map((item) => item.target),
  };
}
