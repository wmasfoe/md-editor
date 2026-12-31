/**
 * @file toolchain.mjs
 * @description 采集测量环境、工具链版本与 Git 状态，供结果复现与跨机器对照。
 *
 * 「固定工具链」意味着：Node / pnpm / Playwright / Chromium / Vite / TypeScript
 * 的版本与 lockfile 指纹都随结果落盘；对比两份结果时直接比较这些字段，
 * 不同工具链的差值会被标记为不可直接比较。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";

function safeExec(command, args, cwd) {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return stdout;
  } catch {
    return null;
  }
}

function safeSpawnVersion(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000 });
    if (result.status !== 0 || !result.stdout) return null;
    return result.stdout.trim().split("\n")[0];
  } catch {
    return null;
  }
}

function sha256File(filePath) {
  if (!existsSync(filePath)) return null;
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/** 解析指定 workspace 实际安装的包版本（优先各 workspace 的 node_modules 链接）。 */
export function findInstalledPackageVersion(repoRoot, packageName) {
  const searchRoots = [
    join(repoRoot, "apps/web"),
    join(repoRoot, "apps/desktop"),
    join(repoRoot, "apps/site"),
    repoRoot,
  ];
  for (const searchRoot of searchRoots) {
    const manifestPath = join(searchRoot, "node_modules", packageName, "package.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.version === "string") return manifest.version;
    } catch {
      // 继续尝试下一个 workspace 根
    }
  }
  // 回退：pnpm 虚拟 store 中可能存在多个版本，取修改时间最新的安装目录。
  const pnpmDir = join(repoRoot, "node_modules", ".pnpm");
  if (!existsSync(pnpmDir)) return null;
  const encodedName = packageName.replace("/", "+");
  const prefix = `${encodedName}@`;
  try {
    const candidates = readdirSync(pnpmDir)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => ({
        entry,
        mtime: statSync(join(pnpmDir, entry)).mtimeMs,
      }))
      .toSorted((left, right) => right.mtime - left.mtime);
    for (const { entry } of candidates) {
      const manifestPath = join(pnpmDir, entry, "node_modules", packageName, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.version === "string") return manifest.version;
    }
  } catch {
    return null;
  }
  return null;
}

/** 采集 Git 状态（当前提交、分支、脏工作区、直接上游提交）。 */
export function collectGitState(repoRoot, upstreamRef = "origin/main") {
  const head = safeExec("git", ["rev-parse", "HEAD"], repoRoot);
  const branch = safeExec("git", ["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
  const status = safeExec("git", ["status", "--porcelain"], repoRoot);
  let upstreamCommit = null;
  try {
    upstreamCommit = safeExec("git", ["rev-parse", upstreamRef], repoRoot);
  } catch {
    upstreamCommit = null;
  }
  let changedFilesVsUpstream = null;
  if (head && upstreamCommit) {
    const diffNames = safeExec("git", ["diff", "--name-only", `${upstreamRef}...HEAD`], repoRoot);
    changedFilesVsUpstream = diffNames ? diffNames.split("\n").filter(Boolean) : [];
  }
  return {
    commit: head,
    branch,
    dirty: Boolean(status && status.length > 0),
    upstreamRef,
    upstreamCommit,
    changedFilesVsUpstream,
  };
}

/** 读取 Linux /proc/cpuinfo 的 CPU 型号；其它平台退回 os.cpus()。 */
function detectCpuModel() {
  try {
    const info = readFileSync("/proc/cpuinfo", "utf8");
    const match = /^model name\s*:\s*(.+)$/mu.exec(info);
    if (match) return match[1].trim();
  } catch {
    // 非 Linux 或容器无 /proc/cpuinfo 时回退 os.cpus()
  }
  return os.cpus()?.[0]?.model ?? null;
}

/** 采集运行环境与机器信息。 */
export function collectEnvironment() {
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    kernel: os.type(),
    cpuModel: detectCpuModel(),
    cpuCount: os.availableParallelism?.() ?? os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: os.loadavg().map((value) => Math.round(value * 100) / 100),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    locale: process.env.LC_ALL || process.env.LANG || null,
    nodeOptions: process.env.NODE_OPTIONS || null,
    ci: process.env.CI || null,
  };
}

/** 采集固定工具链版本与 lockfile 指纹。 */
export function collectToolchain(repoRoot) {
  const rootPackage = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
  const nodeVersionFile = existsSync(resolve(repoRoot, ".node-version"))
    ? readFileSync(resolve(repoRoot, ".node-version"), "utf8").trim()
    : null;
  const userAgent = process.env.npm_config_user_agent ?? "";
  const pnpmFromAgent = /pnpm\/([0-9.]+)/u.exec(userAgent)?.[1] ?? null;
  const declaredPackageManager = rootPackage.packageManager ?? null;
  const pnpmDeclared = /pnpm@([0-9.]+)/u.exec(declaredPackageManager ?? "")?.[1] ?? null;
  return {
    node: process.version,
    nodeVersionFile,
    v8: process.versions.v8 ?? null,
    pnpm: pnpmFromAgent ?? pnpmDeclared,
    declaredPackageManager,
    playwright: findInstalledPackageVersion(repoRoot, "@playwright/test"),
    chromium: null,
    vite: findInstalledPackageVersion(repoRoot, "vite"),
    typescript: findInstalledPackageVersion(repoRoot, "typescript"),
    react: findInstalledPackageVersion(repoRoot, "react"),
    reactDom: findInstalledPackageVersion(repoRoot, "react-dom"),
    codemirrorState: findInstalledPackageVersion(repoRoot, "@codemirror/state"),
    codemirrorView: findInstalledPackageVersion(repoRoot, "@codemirror/view"),
    lezerMarkdown: findInstalledPackageVersion(repoRoot, "@lezer/markdown"),
    rustc: safeSpawnVersion("rustc", ["--version"]),
    cargo: safeSpawnVersion("cargo", ["--version"]),
    lockfileSha256: sha256File(resolve(repoRoot, "pnpm-lock.yaml")),
  };
}
