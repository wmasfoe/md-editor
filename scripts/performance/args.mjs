/**
 * @file args.mjs
 * @description 性能测量工具的命令行参数解析（纯函数，便于单测）。
 *
 * 约定：所有布尔开关只接受 `--flag`；带值参数支持 `--key value` 与 `--key=value`；
 * 可重复参数（native 安装包/目录、doc）用数组收集。未知参数直接报错，避免拼写错误
 * 导致静默跑成默认值。
 */

const BOOLEAN_FLAGS = new Set([
  "help",
  "skip-web-static",
  "skip-desktop-static",
  "skip-bundle-probe",
  "skip-browser",
]);

const VALUE_OPTIONS = new Set([
  "repo-root",
  "out",
  "label",
  "compare",
  "upstream-ref",
  "dist-web",
  "dist-desktop",
  "base-path",
  "base-url",
  "chromium-executable",
  "startup-conditions",
  "startup-samples",
  "latency-ms",
  "interaction-conditions",
  "cpu-throttle",
  "settle-ms",
  "docs",
  "input-samples",
  "native-targets",
  "native-installer",
  "native-install-dir",
  "bundle-probe-output",
]);

const REPEATABLE_OPTIONS = new Set(["native-installer", "native-install-dir"]);

const DEFAULTS = {
  out: "scratch/performance/editor-performance-metrics.json",
  label: "current",
  upstreamRef: "origin/main",
  distWeb: "apps/web/dist",
  distDesktop: "apps/desktop/dist",
  basePath: null,
  baseUrl: null,
  chromiumExecutable: null,
  startupConditions: "cold,warm,cold-latency",
  startupSamples: 2,
  latencyMs: 150,
  interactionConditions: "warm,cold,cpu4x",
  cpuThrottle: 4,
  settleMs: 600,
  docs: "short,mixed-3k,mixed-long",
  inputSamples: 24,
  nativeTargets: null,
  nativeInstallers: [],
  nativeInstallDirs: [],
  bundleProbeOutput: null,
  compare: null,
  skipWebStatic: false,
  skipDesktopStatic: false,
  skipBundleProbe: false,
  skipBrowser: false,
};

function parsePositiveNumber(value, optionName) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${optionName} 需要正数，收到：${value}`);
  }
  return parsed;
}

function parsePositiveInteger(value, optionName) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`--${optionName} 需要正整数，收到：${value}`);
  }
  return parsed;
}

function parseCsv(value) {
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 解析 argv（不含 node 与脚本路径）。 */
export function parseArgs(argv) {
  const options = {
    ...DEFAULTS,
    nativeInstallers: [],
    nativeInstallDirs: [],
  };
  const provided = new Set();

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith("--")) {
      throw new Error(`无法识别的参数：${raw}`);
    }
    const withoutPrefix = raw.slice(2);
    const separator = withoutPrefix.indexOf("=");
    const key = separator >= 0 ? withoutPrefix.slice(0, separator) : withoutPrefix;
    const inlineValue = separator >= 0 ? withoutPrefix.slice(separator + 1) : null;

    if (BOOLEAN_FLAGS.has(key)) {
      if (inlineValue !== null) {
        throw new Error(`--${key} 不接受取值`);
      }
      if (key === "help") options.help = true;
      if (key === "skip-web-static") options.skipWebStatic = true;
      if (key === "skip-desktop-static") options.skipDesktopStatic = true;
      if (key === "skip-bundle-probe") options.skipBundleProbe = true;
      if (key === "skip-browser") options.skipBrowser = true;
      provided.add(key);
      continue;
    }

    if (!VALUE_OPTIONS.has(key)) {
      throw new Error(`未知参数：--${key}（使用 --help 查看支持的参数）`);
    }

    let value = inlineValue;
    if (value === null) {
      if (index + 1 >= argv.length) {
        throw new Error(`--${key} 缺少取值`);
      }
      index += 1;
      value = argv[index];
    }
    if (value === "" && !REPEATABLE_OPTIONS.has(key)) {
      throw new Error(`--${key} 取值为空`);
    }
    provided.add(key);

    if (REPEATABLE_OPTIONS.has(key)) {
      if (key === "native-installer") options.nativeInstallers.push(value);
      else options.nativeInstallDirs.push(value);
      continue;
    }

    switch (key) {
      case "repo-root":
        options.repoRoot = value;
        break;
      case "out":
        options.out = value;
        break;
      case "label":
        options.label = value;
        break;
      case "compare":
        options.compare = value;
        break;
      case "upstream-ref":
        options.upstreamRef = value;
        break;
      case "dist-web":
        options.distWeb = value;
        break;
      case "dist-desktop":
        options.distDesktop = value;
        break;
      case "base-path":
        options.basePath = value;
        break;
      case "base-url":
        options.baseUrl = value.replace(/\/+$/u, "");
        break;
      case "chromium-executable":
        options.chromiumExecutable = value;
        break;
      case "startup-conditions":
        options.startupConditions = value;
        break;
      case "startup-samples":
        options.startupSamples = parsePositiveInteger(value, key);
        break;
      case "latency-ms":
        options.latencyMs = parsePositiveNumber(value, key);
        break;
      case "interaction-conditions":
        options.interactionConditions = value;
        break;
      case "cpu-throttle":
        options.cpuThrottle = parsePositiveNumber(value, key);
        break;
      case "settle-ms":
        options.settleMs = parsePositiveInteger(value, key);
        break;
      case "docs":
        options.docs = value;
        break;
      case "input-samples":
        options.inputSamples = parsePositiveInteger(value, key);
        break;
      case "native-targets":
        options.nativeTargets = parseCsv(value);
        break;
      case "bundle-probe-output":
        options.bundleProbeOutput = value;
        break;
      default:
        throw new Error(`未处理的参数：--${key}`);
    }
  }

  // 归一化 CSV 选项，便于下游直接消费。
  options.startupConditionList = parseCsv(options.startupConditions);
  options.interactionConditionList = parseCsv(options.interactionConditions);
  options.docList = parseCsv(options.docs);
  options.provided = provided;
  if (!options.chromiumExecutable && process.env.PERF_CHROMIUM_EXECUTABLE) {
    options.chromiumExecutable = process.env.PERF_CHROMIUM_EXECUTABLE;
  }
  return options;
}

/** 用法文本（--help 输出）。 */
export const USAGE = `用法：
  node scripts/performance/measure.mjs [options]

常用选项：
  --repo-root <dir>                 被测仓库根（默认当前脚本所在仓库）
  --out <file>                      机器可读 JSON 输出路径
  --label <name>                    结果标签（默认 current）
  --compare <baseline.json>         与另一份同工具链结果对比并写入 comparison.deltas
  --upstream-ref <ref>              直接上游引用（默认 origin/main）
  --dist-web <dir>                  Web 生产构建目录（默认 apps/web/dist）
  --dist-desktop <dir>              桌面端 Vite 生产构建目录（默认 apps/desktop/dist）
  --skip-web-static                 跳过 Web 静态资源分析
  --skip-desktop-static             跳过桌面端静态资源与既有 bundle 探针
  --skip-bundle-probe               只分析 desktop dist，不运行既有 bundle 探针
  --bundle-probe-output <file>      复用已运行既有探针的 stdout 文件
  --skip-browser                    跳过生产浏览器冷启动与输入测量
  --base-path <path>                静态服务器挂载 base（默认从 index.html 推断）
  --base-url <url>                  使用已有服务器，不自行启动静态服务器
  --chromium-executable <path>      Chromium/Chrome 可执行文件（或 PERF_CHROMIUM_EXECUTABLE）
  --startup-conditions <csv>        cold,warm,cold-latency,warm-latency
  --startup-samples <n>             每个启动条件的测量次数
  --latency-ms <n>                  网络延迟注入毫秒数
  --interaction-conditions <csv>    warm,cold,cpu4x
  --cpu-throttle <n>                cpu4x 的 CPU 降速倍数
  --settle-ms <n>                   加载后预热等待毫秒数
  --docs <csv>                      文档夹具：short,mixed-3k,mixed-long
  --input-samples <n>               每个位置的真实输入字符数（从内置混合字符循环截取）
  --native-targets <csv>            期望的原生平台/架构目标列表
  --native-installer <target=path>  原生安装包文件（可重复）
  --native-install-dir <target=dir> 已安装目录（可重复）
  --help                            显示本帮助
`;
