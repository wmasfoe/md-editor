/**
 * @file measure.mjs
 * @description 编辑器性能指标采样 CLI：静态构建资源 + 既有桌面 bundle 探针 +
 * 生产浏览器冷启动/请求去重/真实输入 + 原生安装包大小 + 与直接上游结果差值。
 *
 * 只做测量与记录，不修改产品逻辑、不改既有基线或阈值、不设置新的硬阈值。
 * 所有启动的本地服务器与浏览器均在 finally 中关闭；不安装/不删除外部应用。
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs, USAGE } from "./args.mjs";
import { measureBrowser, detectDistBasePath } from "./browser-metrics.mjs";
import { analyzeDist, parseBundleProbeOutput } from "./dist-metrics.mjs";
import { selectFixtures } from "./fixtures.mjs";
import {
  DEFAULT_NATIVE_TARGETS,
  measureNativeTargets,
  parseTargetPathSpec,
} from "./native-metrics.mjs";
import { compareReports, formatSummary } from "./report.mjs";
import { startStaticServer } from "./server.mjs";
import { collectEnvironment, collectGitState, collectToolchain } from "./toolchain.mjs";

const scriptRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function resolveMaybeRelative(baseDir, pathValue) {
  return isAbsolute(pathValue) ? pathValue : resolve(baseDir, pathValue);
}

function runExistingBundleProbe({ repoRoot, bundleProbeOutput }) {
  if (bundleProbeOutput) {
    const outputPath = resolve(process.cwd(), bundleProbeOutput);
    if (!existsSync(outputPath)) {
      throw new Error(`--bundle-probe-output 文件不存在：${outputPath}`);
    }
    const stdout = readFileSync(outputPath, "utf8");
    return {
      source: "bundle-probe-output",
      sourceFile: outputPath,
      exitCode: null,
      ...parseBundleProbeOutput(stdout),
    };
  }
  const scriptPath = resolve(repoRoot, "apps/desktop/scripts/code-language-bundle-probe.mjs");
  if (!existsSync(scriptPath)) {
    throw new Error(`找不到既有桌面 bundle 探针：${scriptPath}`);
  }
  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: process.env,
  });
  if (result.error) throw result.error;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (!stdout.trim()) {
    throw new Error(
      `既有桌面 bundle 探针没有输出（exit=${result.status}）：${stderr.slice(0, 1000)}`,
    );
  }
  return {
    source: "existing-script",
    command: "node apps/desktop/scripts/code-language-bundle-probe.mjs",
    exitCode: result.status,
    stderr: stderr.trim() ? stderr.slice(-2000) : null,
    ...parseBundleProbeOutput(stdout),
  };
}

function log(message) {
  process.stderr.write(`${message}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }

  const repoRoot = resolveMaybeRelative(process.cwd(), options.repoRoot ?? scriptRepoRoot);
  if (!existsSync(resolve(repoRoot, "package.json"))) {
    throw new Error(`--repo-root 不是有效仓库根：${repoRoot}`);
  }
  const webDist = resolveMaybeRelative(repoRoot, options.distWeb);
  const desktopDist = resolveMaybeRelative(repoRoot, options.distDesktop);
  const outPath = resolve(process.cwd(), options.out);
  const comparePath = options.compare ? resolve(process.cwd(), options.compare) : null;
  if (comparePath && !existsSync(comparePath)) {
    throw new Error(`--compare 文件不存在：${comparePath}`);
  }

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    tool: {
      name: "editor-performance-metrics",
      path: "scripts/performance/measure.mjs",
    },
    label: options.label,
    target: {
      repoRoot,
      git: collectGitState(repoRoot, options.upstreamRef),
    },
    toolchain: collectToolchain(repoRoot),
    environment: collectEnvironment(),
    measurement: {
      definitions: {
        staticStartupJs:
          "Web 为 index.html module script/modulepreload 种子与静态相对 import 的 gzip 字节；桌面端另含既有 bundle 探针 bootJavaScriptGzipBytes。",
        browserStartup:
          "生产构建在 Chromium 中从导航开始到 .cm-content[contenteditable=true] 出现的时间；cold 为全新上下文，warm 为同上下文热缓存重载，latency 为 CDP 网络延迟注入。",
        requestDedup: "按完整 URL 去重；同时保留总请求次数、重复 URL 列表与 Resource Timing 字节。",
        interaction:
          "真实键盘输入（ASCII keyboard.type，CJK/emoji keyboard.insertText）在首/中/尾位置的 event-to-next-frame 延迟、同步处理耗时与 >50ms 慢帧。",
        native: "按平台/架构传入的安装包文件字节与安装目录普通文件字节/占用块；缺测显式标记。",
        diff: "对比两份同工具链结果的标量数值，输出 current-baseline 绝对差与百分比。",
      },
      sampling: {
        startupConditions: options.startupConditionList,
        startupSamples: options.startupSamples,
        latencyMs: options.latencyMs,
        interactionConditions: options.interactionConditionList,
        cpuThrottle: options.cpuThrottle,
        settleMs: options.settleMs,
        docs: options.docList,
        inputSamples: options.inputSamples,
        slowFrameThresholdMs: 50,
        headless: true,
        viewport: { width: 1280, height: 720 },
        locale: "zh-CN",
        compression: "gzip for text assets in measurement static server",
      },
    },
    static: {},
    browser: null,
    native: null,
    comparison: null,
  };

  let server = null;
  try {
    if (!options.skipWebStatic) {
      log(`[static] analyzing web dist: ${webDist}`);
      if (!existsSync(resolve(webDist, "index.html"))) {
        throw new Error(`Web 生产构建不存在：${webDist}（先运行 pnpm build:web）`);
      }
      report.static.web = analyzeDist(webDist);
    }

    if (!options.skipDesktopStatic) {
      log(`[static] analyzing desktop dist: ${desktopDist}`);
      if (!existsSync(resolve(desktopDist, "index.html"))) {
        throw new Error(
          `桌面端生产构建不存在：${desktopDist}（先运行 pnpm --filter @md-editor/desktop exec vite build）`,
        );
      }
      const desktopDistMetrics = analyzeDist(desktopDist);
      let bundleProbe = { skipped: true };
      if (!options.skipBundleProbe) {
        log("[static] running existing desktop bundle probe");
        bundleProbe = runExistingBundleProbe({
          repoRoot,
          bundleProbeOutput: options.bundleProbeOutput,
        });
        const budgetChecks = bundleProbe.checks ?? [];
        bundleProbe.existingBudget = {
          status:
            budgetChecks.length === 0
              ? "unknown"
              : budgetChecks.every((check) => check.ok)
                ? "pass"
                : "fail",
          checks: budgetChecks,
        };
      }
      report.static.desktop = { dist: desktopDistMetrics, bundleProbe };
    }

    if (!options.skipBrowser) {
      let serverUrl = null;
      if (options.baseUrl) {
        serverUrl = options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`;
        log(`[browser] using existing base URL: ${serverUrl}`);
      } else {
        if (!existsSync(resolve(webDist, "index.html"))) {
          throw new Error(`Web 生产构建不存在：${webDist}（先运行 pnpm build:web）`);
        }
        const basePath =
          options.basePath ?? report.static.web?.basePath ?? detectDistBasePath(webDist);
        log(`[browser] starting static server for ${webDist} at base ${basePath}`);
        server = await startStaticServer({ root: webDist, basePath });
        serverUrl = server.url;
      }
      const fixtures = selectFixtures(options.docList);
      report.browser = await measureBrowser({
        repoRoot,
        serverUrl,
        options,
        fixtures,
        log,
      });
      report.toolchain.chromium = report.browser.browserVersion;
    }

    const installers = options.nativeInstallers.map((spec) => {
      const parsed = parseTargetPathSpec(spec, "--native-installer");
      return { ...parsed, path: resolve(process.cwd(), parsed.path) };
    });
    const installDirs = options.nativeInstallDirs.map((spec) => {
      const parsed = parseTargetPathSpec(spec, "--native-install-dir");
      return { ...parsed, path: resolve(process.cwd(), parsed.path) };
    });
    report.native = measureNativeTargets({
      targets: options.nativeTargets ?? DEFAULT_NATIVE_TARGETS,
      installers,
      installDirs,
    });
  } finally {
    if (server) {
      log("[browser] stopping static server");
      await server.close().catch(() => {});
    }
  }

  if (comparePath) {
    log(`[compare] loading baseline: ${comparePath}`);
    const baselineReport = JSON.parse(readFileSync(comparePath, "utf8"));
    report.comparison = compareReports(report, baselineReport);
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${formatSummary(report)}\n`);
  process.stdout.write(`\nJSON: ${outPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
