/**
 * @file classify-pr-changes.mjs
 * @description PR 改动分类器：仅当本次 PR 的 merge-base 完整 diff 全部是常规文档时走轻量 CI。
 *
 * 设计原则（与 CI 优化契约绑定）：
 * 1. 只处理 pull_request；tag、workflow_dispatch 等非 PR 场景一律返回完整检查。
 * 2. 必须使用完整历史的 base/head merge-base diff；缺 SHA、浅克隆、找不到 merge-base
 *    或 git 命令失败时**绝不猜测**，统一回退完整检查（fail-open）。
 * 3. 重命名/复制同时检查旧路径与新路径，删除也保留旧路径，避免把源码/未知路径改名成
 *    文档后绕过分类。
 * 4. 白名单只覆盖常规说明文档（docs Markdown、根目录/包/应用的 README/USAGE/CONTRIBUTING、
 *    .changeset 下的 Markdown 片段），明确排除 fixtures、运行时资源、配置与源码。
 *    不在白名单内的一律按未知路径处理并回退完整检查，不能笼统忽略所有 `.md`。
 *
 * 脚本不依赖 npm 包（只用 Node 内置模块与系统 git），可同时在
 * build-desktop.yml 与 release-utools.yml 中复用。
 */

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MODE_DOCS_ONLY = "docs-only";
export const MODE_FULL = "full";

/** git diff --name-status 的合法状态类型；未知类型按分类失败处理。 */
const ALLOWED_STATUS_KINDS = new Set(["A", "B", "C", "D", "M", "R", "T", "U", "X"]);
const SHA_RE = /^[0-9a-f]{40}$/iu;

/**
 * 明确排除的目录/文件名片段。fixture Markdown 经常长得像普通 README/USAGE，
 * 不能因为扩展名是 `.md` 就当作说明文档跳过 CI。
 */
const EXCLUDED_SEGMENTS = new Set([
  "fixture",
  "fixtures",
  "__fixtures__",
  "testdata",
  "test-data",
  "snapshot",
  "snapshots",
  "__snapshots__",
  "test",
  "tests",
  "__tests__",
]);

/** 白名单：根目录常规说明文档（README.md / README_ZH.md / CONTRIBUTING.md / USAGE.md 等）。 */
const ROOT_DOC_RE = /^(?:README|USAGE|CONTRIBUTING)(?:[._-][A-Za-z0-9-]+)*\.md$/u;
/** 白名单：包/应用根目录的 README/USAGE；嵌套目录（如 src-tauri/binaries/README.md）不算。 */
const PACKAGE_APP_DOC_RE =
  /^(?:packages|apps)\/[^/]+\/(?:README|USAGE)(?:[._-][A-Za-z0-9-]+)*\.md$/u;
/** 白名单：纯 changeset Markdown（.changeset/config.json 等配置不会命中）。 */
const CHANGESET_MD_RE = /^\.changeset\/[^/]+\.md$/u;

/**
 * 校验仓库相对路径本身是否安全、规范。
 * 特殊字符（控制字符、反斜杠、空段、`.`/`..` 段）一律视为未知并回退完整检查。
 */
function hasControlCharacters(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isSafeRepoPath(path) {
  if (typeof path !== "string" || path.length === 0) return false;
  if (hasControlCharacters(path) || path.includes("\\")) return false;
  if (path.startsWith("/") || path.endsWith("/") || path.includes("//")) return false;
  const segments = path.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * 判断一个路径是否属于允许跳过重型 CI 的常规文档。
 * 该函数只做路径分类；changeset 内容合法性仍由 `check-changeset.mjs --strict` 校验。
 */
export function isDocumentationPath(path) {
  if (!isSafeRepoPath(path)) return false;

  // .changeset 目录本身以点开头；这里单独放行，并拒绝隐藏的 changeset 文件名。
  if (CHANGESET_MD_RE.test(path)) {
    const basename = path.slice(".changeset/".length);
    return !basename.startsWith(".");
  }

  if (ROOT_DOC_RE.test(path)) return true;

  if (PACKAGE_APP_DOC_RE.test(path)) {
    const segments = path.split("/");
    return !segments.some((segment) => segment.startsWith("."));
  }

  if (path.startsWith("docs/") && path.endsWith(".md")) {
    const segments = path.split("/").slice(1);
    if (segments.length === 0) return false;
    return segments.every(
      (segment) => !segment.startsWith(".") && !EXCLUDED_SEGMENTS.has(segment.toLowerCase()),
    );
  }

  return false;
}

/**
 * 解析 `git diff --name-status -z -M` 的输出。
 * `-z` 保证空格、Tab、换行、Unicode 等特殊路径不会被 git 加引号或切错字段。
 */
export function parseNameStatusZ(output) {
  if (typeof output !== "string") {
    throw new TypeError("git diff output must be a string");
  }
  if (output === "") return [];

  const tokens = output.split("\0");
  if (tokens.at(-1) === "") tokens.pop();

  const entries = [];
  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index++];
    const match = /^([A-Z])(\d*)$/u.exec(status ?? "");
    if (!match || !ALLOWED_STATUS_KINDS.has(match[1])) {
      throw new Error(`Unsupported git diff status: ${JSON.stringify(status)}`);
    }
    const kind = match[1];
    if (kind === "R" || kind === "C") {
      const previousPath = tokens[index++];
      const path = tokens[index++];
      if (!previousPath || !path) {
        throw new Error(`Truncated rename/copy entry for status ${status}`);
      }
      entries.push({ status, previousPath, path });
    } else {
      const path = tokens[index++];
      if (!path) {
        throw new Error(`Truncated path entry for status ${status}`);
      }
      entries.push({ status, path });
    }
  }
  return entries;
}

/** 把字符串或对象形式的改动列表归一化为 `{ status, path, previousPath? }`。 */
export function normalizeChangeEntries(changes) {
  if (!Array.isArray(changes)) {
    throw new TypeError("changes must be an array");
  }
  return changes.map((change) => {
    if (typeof change === "string") {
      return { status: "M", path: change };
    }
    if (!change || typeof change !== "object" || typeof change.path !== "string") {
      throw new TypeError("each change must be a path string or an object with a string path");
    }
    const status = change.status ?? "M";
    if (typeof status !== "string") throw new TypeError("change.status must be a string");
    return {
      status,
      path: change.path,
      ...(change.previousPath === undefined ? {} : { previousPath: change.previousPath }),
    };
  });
}

function affectedPathsOf(entry) {
  const kind = /^([A-Z])/u.exec(entry.status)?.[1];
  if (!kind || !ALLOWED_STATUS_KINDS.has(kind)) {
    throw new Error(`Unsupported status: ${entry.status}`);
  }
  if (kind === "R" || kind === "C") {
    if (typeof entry.previousPath !== "string" || entry.previousPath.length === 0) {
      throw new Error(`Missing previousPath for status ${entry.status}`);
    }
    return [entry.previousPath, entry.path];
  }
  return [entry.path];
}

function resultOf(mode, reason, entries = [], extra = {}) {
  const changedFiles = [];
  for (const entry of entries) {
    try {
      changedFiles.push(...affectedPathsOf(entry));
    } catch {
      // 解析失败的 entry 不应在这里静默展开；上层会因 classificationError 回退 full。
    }
  }
  return {
    mode,
    docsOnly: mode === MODE_DOCS_ONLY,
    reason,
    changedFiles: [...new Set(changedFiles)],
    disallowedPaths: [],
    ...extra,
  };
}

/**
 * 纯函数：根据改动条目判定是否纯文档。
 * 任何非文档路径、非法路径、未知状态或空改动都返回 `full`。
 */
export function classifyChangedPaths(changes) {
  let entries;
  try {
    entries = normalizeChangeEntries(changes);
  } catch (error) {
    return resultOf(MODE_FULL, "classifier-error", [], {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (entries.length === 0) {
    return resultOf(MODE_FULL, "no-changed-files", entries);
  }

  const disallowedPaths = [];
  for (const entry of entries) {
    let paths;
    try {
      paths = affectedPathsOf(entry);
    } catch (error) {
      return resultOf(MODE_FULL, "classifier-error", entries, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    for (const path of paths) {
      if (!isDocumentationPath(path)) {
        disallowedPaths.push(path);
      }
    }
  }

  if (disallowedPaths.length > 0) {
    return resultOf(MODE_FULL, "non-documentation-path", entries, {
      disallowedPaths: [...new Set(disallowedPaths)],
    });
  }

  return resultOf(MODE_DOCS_ONLY, "docs-only", entries);
}

function defaultGitRunner(root, args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * 读取仓库的完整 base/head merge-base diff 并分类。
 * 所有 git/解析异常都转换为 `full`（fail-open），绝不因分类器失败阻塞原有完整 CI。
 */
export function classifyRepositoryChanges({
  root = process.cwd(),
  eventName = "",
  baseSha = "",
  headSha = "",
  gitRunner = defaultGitRunner,
} = {}) {
  if (eventName !== "pull_request") {
    return resultOf(MODE_FULL, "not-pull-request");
  }
  if (!SHA_RE.test(baseSha) || !SHA_RE.test(headSha)) {
    return resultOf(MODE_FULL, "missing-pr-shas");
  }

  const cwd = resolve(root);

  let shallow;
  try {
    shallow = String(gitRunner(cwd, ["rev-parse", "--is-shallow-repository"])).trim();
  } catch (error) {
    return resultOf(MODE_FULL, "classifier-error", [], {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (shallow === "true") {
    return resultOf(MODE_FULL, "incomplete-history");
  }
  if (shallow !== "false") {
    return resultOf(MODE_FULL, "incomplete-history");
  }

  for (const sha of [baseSha, headSha]) {
    try {
      gitRunner(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
    } catch {
      return resultOf(MODE_FULL, "missing-base-or-head");
    }
  }

  let mergeBase;
  try {
    mergeBase = String(gitRunner(cwd, ["merge-base", baseSha, headSha])).trim();
  } catch {
    return resultOf(MODE_FULL, "no-merge-base");
  }
  if (!SHA_RE.test(mergeBase)) {
    return resultOf(MODE_FULL, "no-merge-base");
  }

  let output;
  try {
    output = String(
      gitRunner(cwd, [
        "diff",
        "--name-status",
        "-z",
        "-M",
        "--no-ext-diff",
        "--no-textconv",
        mergeBase,
        headSha,
        "--",
      ]),
    );
  } catch (error) {
    return resultOf(MODE_FULL, "classifier-error", [], {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  let entries;
  try {
    entries = parseNameStatusZ(output);
  } catch (error) {
    return resultOf(MODE_FULL, "classifier-error", [], {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return classifyChangedPaths(entries);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function writeOutputs(result, githubOutput) {
  if (!githubOutput) return;
  appendFileSync(
    githubOutput,
    [
      `docs_only=${result.docsOnly ? "true" : "false"}`,
      `mode=${result.mode}`,
      `reason=${result.reason}`,
      "",
    ].join("\n"),
  );
}

function summarize(result) {
  const lines = [
    `[classify-pr-changes] mode=${result.mode} reason=${result.reason}` +
      (result.changedFiles.length > 0 ? ` files=${result.changedFiles.length}` : ""),
  ];
  if (result.disallowedPaths.length > 0) {
    lines.push(`[classify-pr-changes] non-doc paths: ${result.disallowedPaths.join(", ")}`);
  }
  if (result.error) {
    lines.push(`[classify-pr-changes] fallback detail: ${result.error.replace(/\s+/gu, " ")}`);
  }
  return lines.join("\n");
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[classify-pr-changes] ${error.message}`);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(
      "Usage: node scripts/ci/classify-pr-changes.mjs " +
        "[--event-name <name>] [--base <sha>] [--head <sha>] " +
        "[--root <repo>] [--github-output <file>]",
    );
    return;
  }

  const result = classifyRepositoryChanges({
    root: options.root ?? process.env.PR_CLASSIFIER_ROOT ?? process.cwd(),
    eventName: options.eventName ?? process.env.GITHUB_EVENT_NAME ?? "",
    baseSha: options.baseSha ?? process.env.PR_BASE_SHA ?? "",
    headSha: options.headSha ?? process.env.PR_HEAD_SHA ?? "",
  });

  writeOutputs(result, options.githubOutput ?? process.env.GITHUB_OUTPUT ?? "");
  console.log(summarize(result));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
