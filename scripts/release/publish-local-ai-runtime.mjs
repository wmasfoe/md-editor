/**
 * @file publish-local-ai-runtime.mjs
 * @description 汇总四平台运行时条目 → 生成确定性 manifest.json → 调用 Tauri CLI 签名
 * → 先上传全部平台归档、再上传 manifest.json 与 manifest.json.sig → 触发缓存 purge。
 *
 * 发布前强校验：
 * - 四个平台条目与归档必须齐全，且条目中的 archive/url/version 严格匹配契约；
 * - 每个归档的 size/sha256 与其 manifest 条目一致，并解包核对文件清单、逐文件 sha256、
 *   权限位与根目录扁平结构；
 * - 任一步失败立即非零退出；归档未全部成功上传前不会上传/覆盖 manifest 与签名。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LLAMA_CPP_TAG,
  DEFAULT_RUNTIME_VERSION,
  RUNTIME_DEFAULT_BUCKET,
  RUNTIME_DOWNLOAD_ORIGIN,
  RUNTIME_PLATFORM_KEYS,
  assertLlamaCppTag,
  assertRuntimeBucketName,
  assertRuntimePlatformKey,
  assertRuntimeVersion,
  buildRuntimeManifest,
  buildRuntimeUploadPlan,
  buildTauriSignerArgs,
  compareCodeUnits,
  normalizePlatformManifestEntry,
  runtimeArchiveName,
  runtimeManifestUrl,
  serializeRuntimeManifest,
} from "./local-ai-runtime-contract.mjs";
import { sha256Buffer, verifyRuntimeArchiveFile } from "./local-ai-runtime-tar.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "../..");

export function parsePublishArgs(argv) {
  const options = {
    inputDir: path.resolve("runtime-artifacts"),
    outputDir: path.resolve("dist-local-ai-runtime-publish"),
    runtimeVersion: process.env.RUNTIME_VERSION || DEFAULT_RUNTIME_VERSION,
    llamaCppTag: process.env.LLAMA_CPP_TAG || DEFAULT_LLAMA_CPP_TAG,
    bucket: process.env.R2_BUCKET_NAME || RUNTIME_DEFAULT_BUCKET,
    dryRun: false,
    skipPurge: false,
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
    if (arg === "--input-dir") options.inputDir = path.resolve(readValue(arg));
    else if (arg.startsWith("--input-dir=")) {
      options.inputDir = path.resolve(arg.slice("--input-dir=".length));
    } else if (arg === "--output-dir") options.outputDir = path.resolve(readValue(arg));
    else if (arg.startsWith("--output-dir=")) {
      options.outputDir = path.resolve(arg.slice("--output-dir=".length));
    } else if (arg === "--runtime-version") options.runtimeVersion = readValue(arg);
    else if (arg.startsWith("--runtime-version=")) {
      options.runtimeVersion = arg.slice("--runtime-version=".length);
    } else if (arg === "--llama-cpp-tag") options.llamaCppTag = readValue(arg);
    else if (arg.startsWith("--llama-cpp-tag=")) {
      options.llamaCppTag = arg.slice("--llama-cpp-tag=".length);
    } else if (arg === "--bucket") options.bucket = readValue(arg);
    else if (arg.startsWith("--bucket=")) {
      options.bucket = arg.slice("--bucket=".length);
    } else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--skip-purge") options.skipPurge = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/release/publish-local-ai-runtime.mjs [options]

Options:
  --input-dir <dir>          directory containing downloaded build artifacts (default: runtime-artifacts)
  --output-dir <dir>         manifest output directory (default: dist-local-ai-runtime-publish)
  --runtime-version <ver>    default: env RUNTIME_VERSION or ${DEFAULT_RUNTIME_VERSION}
  --llama-cpp-tag <tag>      default: env LLAMA_CPP_TAG or ${DEFAULT_LLAMA_CPP_TAG}
  --bucket <name>            R2 bucket (default: env R2_BUCKET_NAME or ${RUNTIME_DEFAULT_BUCKET})
  --dry-run                  validate inputs, write manifest.json and print upload plan without signing/uploading/purge
  --skip-purge               skip cache purge after upload
  -h, --help                 show this help`);
}

function log(message) {
  console.log(`[publish-local-ai-runtime] ${message}`);
}

function findPlatformEntryFiles(inputDir) {
  if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
    throw new Error(`Runtime artifacts directory does not exist: ${inputDir}`);
  }
  const matches = new Map();
  const walk = (directory) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .toSorted((left, right) => compareCodeUnits(left.name, right.name))) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      for (const platformKey of RUNTIME_PLATFORM_KEYS) {
        if (entry.name === `${platformKey}.json`) {
          const list = matches.get(platformKey) ?? [];
          list.push(fullPath);
          matches.set(platformKey, list);
        }
      }
    }
  };
  walk(inputDir);
  return matches;
}

/**
 * 加载并严格校验输入目录中的四平台条目与归档，返回规范化 manifest 与文件路径。
 * 不执行网络、签名或上传；可被 CLI 与测试直接调用。
 */
export function loadRuntimePublishInputs({
  inputDir,
  runtimeVersion,
  llamaCppTag,
  origin = RUNTIME_DOWNLOAD_ORIGIN,
}) {
  assertRuntimeVersion(runtimeVersion);
  assertLlamaCppTag(llamaCppTag);
  const found = findPlatformEntryFiles(inputDir);
  const missing = RUNTIME_PLATFORM_KEYS.filter((key) => !found.has(key));
  if (missing.length > 0) {
    throw new Error(
      `Incomplete runtime artifacts: missing platform entries for ${missing.join(", ")}`,
    );
  }

  const platforms = {};
  const archivePathsByPlatform = {};
  const entryPaths = {};
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    assertRuntimePlatformKey(platformKey);
    const paths = found.get(platformKey) ?? [];
    if (paths.length !== 1) {
      throw new Error(
        `Expected exactly one ${platformKey}.json entry, found ${paths.length}: ${paths.join(", ")}`,
      );
    }
    const entryPath = paths[0];
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(entryPath, "utf8"));
    } catch (error) {
      throw new Error(
        `Failed to parse ${entryPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const entry = normalizePlatformManifestEntry(raw, {
      platformKey,
      runtimeVersion,
      origin,
    });
    const archivePath = path.join(path.dirname(entryPath), entry.archive);
    if (!fs.existsSync(archivePath)) {
      throw new Error(
        `Missing runtime archive for ${platformKey}: ${archivePath} (expected ${runtimeArchiveName(runtimeVersion, platformKey)})`,
      );
    }
    const stat = fs.lstatSync(archivePath);
    if (!stat.isFile()) {
      throw new Error(`Runtime archive is not a regular file: ${archivePath}`);
    }
    verifyRuntimeArchiveFile({ archivePath, entry, platformKey });
    platforms[platformKey] = entry;
    archivePathsByPlatform[platformKey] = archivePath;
    entryPaths[platformKey] = entryPath;
    log(
      `Validated ${platformKey}: ${entry.archive} size=${entry.sizeBytes} sha256=${entry.sha256} files=${entry.files.length}`,
    );
  }

  const manifest = buildRuntimeManifest({
    runtimeVersion,
    llamaCppTag,
    platforms,
    origin,
  });
  const manifestText = serializeRuntimeManifest(manifest);
  return {
    manifest,
    manifestText,
    manifestSha256: sha256Buffer(Buffer.from(manifestText, "utf8")),
    platforms,
    archivePathsByPlatform,
    entryPaths,
  };
}

export function validateTauriSignatureText(signatureText) {
  if (typeof signatureText !== "string" || signatureText.trim().length === 0) {
    throw new Error("manifest.json.sig is empty");
  }
  const decoded = Buffer.from(signatureText.trim(), "base64").toString("utf8");
  if (!decoded.includes("file:manifest.json")) {
    throw new Error(
      "manifest.json.sig does not look like a Tauri minisign signature for manifest.json",
    );
  }
  return signatureText;
}

function requireEnvValue(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Required environment variable ${name} is missing or empty`);
  }
  return value;
}

function nativeCommandName(command) {
  if (process.platform === "win32" && (command === "pnpm" || command === "npx")) {
    return `${command}.cmd`;
  }
  return command;
}

export function signRuntimeManifest({ manifestPath, env = process.env }) {
  requireEnvValue(env, "TAURI_SIGNING_PRIVATE_KEY");
  const signaturePath = `${manifestPath}.sig`;
  fs.rmSync(signaturePath, { force: true });
  log("Signing manifest.json with Tauri CLI (minisign key shared with updater)");
  const result = spawnSync(nativeCommandName("pnpm"), buildTauriSignerArgs(manifestPath), {
    cwd: repoRoot,
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`Failed to run tauri signer: ${result.error.message}`);
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`tauri signer sign failed with exit code ${result.status ?? "signal"}`);
  }
  if (!fs.existsSync(signaturePath)) {
    throw new Error(`Tauri signer did not produce ${signaturePath}`);
  }
  const signatureText = fs.readFileSync(signaturePath, "utf8");
  validateTauriSignatureText(signatureText);
  log(`Signature written: ${signaturePath} (${Buffer.byteLength(signatureText, "utf8")} bytes)`);
  return { signaturePath, signatureText };
}

export function executeUploadPlan(plan, { env = process.env, cwd = repoRoot } = {}) {
  for (const step of plan) {
    log(
      `Uploading ${step.kind}${step.platformKey ? ` (${step.platformKey})` : ""} -> ${step.r2Key}`,
    );
    const result = spawnSync(nativeCommandName(step.command), step.args, {
      cwd,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error) {
      throw new Error(`Failed to upload ${step.r2Key}: ${result.error.message}`);
    }
    if ((result.status ?? 1) !== 0) {
      throw new Error(
        `Upload failed for ${step.r2Key} (exit code ${result.status ?? "signal"}); publish aborted`,
      );
    }
  }
}

export function renderRuntimeJobSummary({ manifest, manifestSha256, manifestUrl }) {
  const lines = [
    "## Local AI Runtime published",
    "",
    `- Manifest: ${manifestUrl}`,
    `- runtimeVersion: \`${manifest.runtimeVersion}\``,
    `- llamaCppTag: \`${manifest.llamaCppTag}\``,
    `- cliContractVersion: \`${manifest.cliContractVersion}\``,
    `- manifest.json sha256: \`${manifestSha256}\``,
    "",
    "| Platform | Archive | Size (bytes) | sha256 | Files |",
    "| :--- | :--- | ---: | :--- | ---: |",
  ];
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    const entry = manifest.platforms[platformKey];
    lines.push(
      `| ${platformKey} | ${entry.archive} | ${entry.sizeBytes} | \`${entry.sha256}\` | ${entry.files.length} |`,
    );
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function appendJobSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, markdown, "utf8");
  log(`Wrote job summary to ${summaryPath}`);
}

export async function main(argv = process.argv.slice(2)) {
  const options = parsePublishArgs(argv);
  if (options.help) {
    printHelp();
    return;
  }
  assertRuntimeVersion(options.runtimeVersion);
  assertLlamaCppTag(options.llamaCppTag);
  assertRuntimeBucketName(options.bucket);

  const inputs = loadRuntimePublishInputs({
    inputDir: options.inputDir,
    runtimeVersion: options.runtimeVersion,
    llamaCppTag: options.llamaCppTag,
  });

  fs.mkdirSync(options.outputDir, { recursive: true });
  const manifestPath = path.join(options.outputDir, "manifest.json");
  const signaturePath = `${manifestPath}.sig`;
  fs.rmSync(signaturePath, { force: true });
  fs.writeFileSync(manifestPath, inputs.manifestText, "utf8");
  log(`Manifest written: ${manifestPath}`);
  log(`Manifest sha256: ${inputs.manifestSha256}`);
  log(`Manifest URL: ${runtimeManifestUrl()}`);

  const summary = renderRuntimeJobSummary({
    manifest: inputs.manifest,
    manifestSha256: inputs.manifestSha256,
    manifestUrl: runtimeManifestUrl(),
  });
  appendJobSummary(summary);

  if (options.dryRun) {
    const plan = buildRuntimeUploadPlan({
      bucket: options.bucket,
      runtimeVersion: options.runtimeVersion,
      manifestPath,
      manifestSignaturePath: signaturePath,
      archivePathsByPlatform: inputs.archivePathsByPlatform,
    });
    for (const step of plan) {
      log(`would run: ${step.display}`);
    }
    log("dry-run: skipping signing, R2 upload and cache purge");
    return;
  }

  requireEnvValue(process.env, "TAURI_SIGNING_PRIVATE_KEY");
  requireEnvValue(process.env, "CLOUDFLARE_API_TOKEN");
  requireEnvValue(process.env, "CLOUDFLARE_ACCOUNT_ID");

  const signed = signRuntimeManifest({ manifestPath, env: process.env });

  const plan = buildRuntimeUploadPlan({
    bucket: options.bucket,
    runtimeVersion: options.runtimeVersion,
    manifestPath,
    manifestSignaturePath: signed.signaturePath,
    archivePathsByPlatform: inputs.archivePathsByPlatform,
  });
  if (
    plan.length !== RUNTIME_PLATFORM_KEYS.length + 2 ||
    plan.at(-2)?.kind !== "manifest" ||
    plan.at(-1)?.kind !== "manifest-signature"
  ) {
    throw new Error("Runtime upload plan ordering invariant violated");
  }
  executeUploadPlan(plan, { env: process.env });
  log("All runtime archives, manifest.json and manifest.json.sig uploaded successfully");

  if (!options.skipPurge) {
    log("Running download edge cache purge script");
    const purgeResult = spawnSync(
      process.execPath,
      [path.join(repoRoot, "scripts/release/purge-download-cache.mjs")],
      {
        cwd: repoRoot,
        env: process.env,
        stdio: "inherit",
        windowsHide: true,
      },
    );
    if (purgeResult.error) {
      throw new Error(`Failed to run purge-download-cache.mjs: ${purgeResult.error.message}`);
    }
    if ((purgeResult.status ?? 1) !== 0) {
      throw new Error(`purge-download-cache.mjs exited with ${purgeResult.status ?? "signal"}`);
    }
  }
  log(`Local AI runtime ${options.runtimeVersion} published`);
}

const isDirectRun =
  process.argv[1] &&
  (import.meta.url.endsWith(process.argv[1]) ||
    fileURLToPath(import.meta.url) === path.resolve(process.argv[1]));

if (isDirectRun) {
  main().catch((error) => {
    console.error(
      `[publish-local-ai-runtime] ERROR: ${error instanceof Error ? error.stack || error.message : String(error)}`,
    );
    process.exit(1);
  });
}
