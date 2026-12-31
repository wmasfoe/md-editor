/**
 * @file run-base-pr-classifier.mjs
 * @description 从 PR base SHA 提取并执行分类器，避免 PR 通过篡改分类脚本跳过重型 CI。
 *
 * 安全边界：
 * 1. 分类器源码只从 `git show "$PR_BASE_SHA:scripts/ci/classify-pr-changes.mjs"` 提取，
 *    不执行当前 PR 检出（head）里的分类脚本，防止 PR 同时修改脚本与改动路径实现自证。
 * 2. base 尚无该脚本（首次引入分类器的 PR）、提取失败、执行非 0 退出或输出格式/一致性
 *    无效时，一律输出 `docs_only=false` / `mode=full`，走原有完整检查。
 * 3. 分类器输出先写入临时文件，经严格校验后才追加到真实 `GITHUB_OUTPUT`，
 *    避免失败脚本向 GitHub Actions 注入半截或重复 outputs。
 *
 * 依赖仅为 Node 内置模块与系统 git，供 build-desktop.yml 与 release-utools.yml 共用。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** base 分类器固定从该仓库相对路径提取。 */
export const BASE_CLASSIFIER_PATH = "scripts/ci/classify-pr-changes.mjs";

const SHA_RE = /^[0-9a-f]{40}$/iu;
const REASON_RE = /^[a-z0-9][a-z0-9-]{0,79}$/u;

/** git 环境变量若从父进程泄漏（例如 linked worktree 的 hook），会覆盖 -C 指定的仓库。 */
const GIT_OVERRIDE_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
];

export const BASE_CLASSIFIER_REASONS = {
  missing: "base-classifier-missing",
  extractFailed: "base-classifier-extract-failed",
  execFailed: "base-classifier-exec-failed",
  invalidOutput: "base-classifier-invalid-output",
  error: "base-classifier-error",
};

function fullResult(reason) {
  return { docsOnly: false, mode: "full", reason };
}

function cleanGitEnv(env = process.env) {
  const next = { ...env };
  for (const key of GIT_OVERRIDE_ENV_KEYS) delete next[key];
  return next;
}

/**
 * 严格解析并校验 base 分类器写出的 GITHUB_OUTPUT 文本。
 * 只允许恰好三个规范键，且 docs_only 与 mode 必须一致；任何异常返回 null。
 */
export function parseClassifierOutputs(text) {
  if (typeof text !== "string") return null;
  const values = new Map();
  for (const line of text.split(/\r?\n/u)) {
    if (line === "") continue;
    const match = /^(docs_only|mode|reason)=(.*)$/u.exec(line);
    if (!match) return null;
    const [, key, value] = match;
    if (values.has(key)) return null;
    values.set(key, value);
  }
  if (values.size !== 3) return null;

  const docsOnly = values.get("docs_only");
  const mode = values.get("mode");
  const reason = values.get("reason");
  if (docsOnly !== "true" && docsOnly !== "false") return null;
  if (mode !== "docs-only" && mode !== "full") return null;
  if ((docsOnly === "true") !== (mode === "docs-only")) return null;
  if (!REASON_RE.test(reason)) return null;
  return { docsOnly: docsOnly === "true", mode, reason };
}

function defaultGitRunner(root, args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: cleanGitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function defaultRunNode(scriptPath, { cwd, env }) {
  return spawnSync(process.execPath, [scriptPath], {
    cwd,
    env,
    encoding: "utf8",
  });
}

/**
 * 使用 base SHA 中的分类器判定 PR 是否纯文档。
 * 所有缺失/提取/执行/输出异常都返回 full，确保不确定时执行原有完整检查。
 */
export function classifyWithBaseClassifier({
  root = process.cwd(),
  eventName = "",
  baseSha = "",
  headSha = "",
  gitRunner = defaultGitRunner,
  runNode = defaultRunNode,
} = {}) {
  if (eventName !== "pull_request") return fullResult("not-pull-request");
  if (!SHA_RE.test(baseSha) || !SHA_RE.test(headSha)) return fullResult("missing-pr-shas");

  const cwd = resolve(root);
  let tempDir;
  try {
    try {
      tempDir = mkdtempSync(join(tmpdir(), "base-pr-classifier-"));
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.error);
    }

    let baseType;
    try {
      baseType = String(
        gitRunner(cwd, ["cat-file", "-t", `${baseSha}:${BASE_CLASSIFIER_PATH}`]),
      ).trim();
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.missing);
    }
    if (baseType !== "blob") return fullResult(BASE_CLASSIFIER_REASONS.missing);

    let source;
    try {
      source = String(gitRunner(cwd, ["show", `${baseSha}:${BASE_CLASSIFIER_PATH}`]));
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.extractFailed);
    }

    const scriptPath = join(tempDir, "classify-pr-changes.mjs");
    const outputPath = join(tempDir, "github-output.txt");
    try {
      writeFileSync(scriptPath, source);
      writeFileSync(outputPath, "");
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.extractFailed);
    }

    let execution;
    try {
      execution = runNode(scriptPath, {
        cwd,
        env: {
          ...cleanGitEnv(),
          GITHUB_EVENT_NAME: eventName,
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: headSha,
          PR_CLASSIFIER_ROOT: cwd,
          GITHUB_OUTPUT: outputPath,
        },
      });
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.execFailed);
    }
    if (!execution || execution.status !== 0) {
      return fullResult(BASE_CLASSIFIER_REASONS.execFailed);
    }

    let outputText;
    try {
      outputText = readFileSync(outputPath, "utf8");
    } catch {
      return fullResult(BASE_CLASSIFIER_REASONS.invalidOutput);
    }
    const parsed = parseClassifierOutputs(outputText);
    if (!parsed) return fullResult(BASE_CLASSIFIER_REASONS.invalidOutput);
    return parsed;
  } catch {
    return fullResult(BASE_CLASSIFIER_REASONS.error);
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

function writeOutputs(result, outputPath) {
  if (!outputPath) return;
  appendFileSync(
    outputPath,
    [
      `docs_only=${result.docsOnly ? "true" : "false"}`,
      `mode=${result.mode}`,
      `reason=${result.reason}`,
      "",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (
      arg === "--event-name" ||
      arg === "--base" ||
      arg === "--head" ||
      arg === "--root" ||
      arg === "--github-output"
    ) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      index += 1;
      const key = {
        "--event-name": "eventName",
        "--base": "baseSha",
        "--head": "headSha",
        "--root": "root",
        "--github-output": "githubOutput",
      }[arg];
      options[key] = value;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[run-base-pr-classifier] ${error.message}`);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(
      "Usage: node scripts/ci/run-base-pr-classifier.mjs " +
        "[--event-name <name>] [--base <sha>] [--head <sha>] " +
        "[--root <repo>] [--github-output <file>]",
    );
    return;
  }

  const result = classifyWithBaseClassifier({
    root:
      options.root ??
      process.env.PR_CLASSIFIER_ROOT ??
      process.env.GITHUB_WORKSPACE ??
      process.cwd(),
    eventName: options.eventName ?? process.env.GITHUB_EVENT_NAME ?? "",
    baseSha: options.baseSha ?? process.env.PR_BASE_SHA ?? "",
    headSha: options.headSha ?? process.env.PR_HEAD_SHA ?? "",
  });
  writeOutputs(result, options.githubOutput ?? process.env.GITHUB_OUTPUT ?? "");
  console.log(
    `[run-base-pr-classifier] mode=${result.mode} reason=${result.reason}` +
      ` docs_only=${result.docsOnly ? "true" : "false"}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
