/**
 * @file local-ai-runtime-contract.mjs
 * @description 本地推理运行时（llama.cpp）按需分发的共享契约：平台常量、公开 URL / R2 key、
 * manifest schema 校验与稳定序列化、以及签名 / R2 上传命令构造。
 *
 * 与桌面端下载器以及 `infra/distribution-worker/src/router/routes/local-ai-runtime.ts`
 * 严格对齐；任何字段、平台 key、路径模式或 R2 前缀的改动必须三处同步。
 *
 * 本模块零第三方依赖，供 build / publish 脚本与单元测试共同导入。
 */

export const DEFAULT_RUNTIME_VERSION = "llama-b9789-r1";
export const DEFAULT_LLAMA_CPP_TAG = "b9789";
export const RUNTIME_MANIFEST_SCHEMA_VERSION = 1;
export const RUNTIME_CLI_CONTRACT_VERSION = 1;
export const RUNTIME_DOWNLOAD_ORIGIN = "https://download.jiaqi.im";
export const RUNTIME_PUBLIC_PREFIX = "/inkpoint/ai/runtime";
export const RUNTIME_R2_PREFIX = "inkpoint/ai/runtime";
export const RUNTIME_LICENSE_FILE_NAME = "LICENSE.llama.cpp";
export const RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME = "LICENSE.vc-runtime.txt";
export const RUNTIME_VC_RUNTIME_DLL_NAMES = Object.freeze([
  "msvcp140.dll",
  "msvcp140_1.dll",
  "msvcp140_2.dll",
  "msvcp140_atomic_wait.dll",
  "msvcp140_codecvt_ids.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "vcruntime140_threads.dll",
  "concrt140.dll",
  "vccorlib140.dll",
  "mfc140u.dll",
]);
export const RUNTIME_DEFAULT_BUCKET = "inkpoint-releases";
export const RUNTIME_LLAMA_CPP_REPO = "ggml-org/llama.cpp";
export const RUNTIME_LLAMA_CPP_RELEASE_BASE_URL = `https://github.com/${RUNTIME_LLAMA_CPP_REPO}/releases/download`;

/** 平台 key 的稳定顺序：manifest 与上传计划都按此顺序输出，保证可复现。 */
export const RUNTIME_PLATFORM_KEYS = Object.freeze([
  "linux-aarch64",
  "linux-x86_64",
  "macos-aarch64",
  "windows-x86_64",
]);

/**
 * 各平台构建与原生校验参数。
 * - `hostPlatform` / `hostArch` 用于强制在对应原生架构 runner 上打包（不允许交叉重打包）。
 * - `serverName` 即归档内 llama-server 文件名，也是唯一 `executable: true` 的条目。
 */
export const RUNTIME_PLATFORMS = Object.freeze({
  "linux-aarch64": Object.freeze({
    hostPlatform: "linux",
    hostArch: "arm64",
    serverName: "llama-server",
    upstreamAssetName: (tag) => `llama-${tag}-bin-ubuntu-arm64.tar.gz`,
    glibcBaseline: "2.39",
  }),
  "linux-x86_64": Object.freeze({
    hostPlatform: "linux",
    hostArch: "x64",
    serverName: "llama-server",
    upstreamAssetName: (tag) => `llama-${tag}-bin-ubuntu-x64.tar.gz`,
    glibcBaseline: "2.35",
  }),
  "macos-aarch64": Object.freeze({
    hostPlatform: "darwin",
    hostArch: "arm64",
    serverName: "llama-server",
    upstreamAssetName: (tag) => `llama-${tag}-bin-macos-arm64.tar.gz`,
  }),
  "windows-x86_64": Object.freeze({
    hostPlatform: "win32",
    hostArch: "x64",
    serverName: "llama-server.exe",
    upstreamAssetName: (tag) => `llama-${tag}-bin-win-cpu-x64.zip`,
  }),
});

const RUNTIME_VERSION_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;
const LLAMA_CPP_TAG_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_FILE_NAME_PATTERN = /^[A-Za-z0-9._+-]+$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const USTAR_NAME_MAX_BYTES = 100;

/** 不依赖 locale 的字符串比较，确保不同 runner/locale 下排序结果一致。 */
export function compareCodeUnits(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function assertRuntimeVersion(value) {
  if (typeof value !== "string" || !RUNTIME_VERSION_PATTERN.test(value)) {
    throw new Error(
      `Invalid runtimeVersion ${JSON.stringify(value)}: expected pattern ${RUNTIME_VERSION_PATTERN}`,
    );
  }
  return value;
}

export function assertLlamaCppTag(value) {
  if (typeof value !== "string" || !LLAMA_CPP_TAG_PATTERN.test(value)) {
    throw new Error(
      `Invalid llamaCppTag ${JSON.stringify(value)}: expected pattern ${LLAMA_CPP_TAG_PATTERN}`,
    );
  }
  return value;
}

export function assertRuntimePlatformKey(value) {
  if (!Object.hasOwn(RUNTIME_PLATFORMS, value)) {
    throw new Error(
      `Unknown runtime platformKey ${JSON.stringify(value)}; expected one of ${RUNTIME_PLATFORM_KEYS.join(", ")}`,
    );
  }
  return value;
}

export function isVcRuntimeDllName(value) {
  return RUNTIME_VC_RUNTIME_DLL_NAMES.includes(String(value).toLowerCase());
}

/**
 * 归档内文件名必须是单一根目录文件名：禁止目录分隔符、`.`/`..`、反斜杠、NUL、
 * 非安全字符，并限制 ustar name 字段长度。
 */
export function assertSafeRuntimeFileName(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid runtime file path ${JSON.stringify(value)}`);
  }
  if (value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
    throw new Error(`Runtime archive entries must live at archive root: ${JSON.stringify(value)}`);
  }
  if (value.includes("\0") || !SAFE_FILE_NAME_PATTERN.test(value)) {
    throw new Error(`Unsafe runtime file name ${JSON.stringify(value)}`);
  }
  if (Buffer.byteLength(value, "utf8") > USTAR_NAME_MAX_BYTES) {
    throw new Error(`Runtime file name exceeds ${USTAR_NAME_MAX_BYTES} bytes: ${value}`);
  }
  return value;
}

export function assertSafeSha256Hex(value, label = "sha256") {
  if (typeof value !== "string" || !SHA256_HEX_PATTERN.test(value)) {
    throw new Error(`Invalid ${label} (expected 64 lowercase hex chars): ${JSON.stringify(value)}`);
  }
  return value;
}

export function assertSafeNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `Invalid ${label} (expected non-negative safe integer): ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export function assertSafePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${label} (expected positive safe integer): ${JSON.stringify(value)}`);
  }
  return value;
}

export function assertRuntimeBucketName(value) {
  if (typeof value !== "string" || !BUCKET_PATTERN.test(value)) {
    throw new Error(`Invalid R2 bucket name ${JSON.stringify(value)}`);
  }
  return value;
}

function normalizeOrigin(origin) {
  if (typeof origin !== "string" || !/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/u.test(origin)) {
    throw new Error(`Invalid distribution origin ${JSON.stringify(origin)}`);
  }
  return origin.replace(/\/+$/, "");
}

export function runtimeManifestUrl(origin = RUNTIME_DOWNLOAD_ORIGIN) {
  return `${normalizeOrigin(origin)}${RUNTIME_PUBLIC_PREFIX}/manifest.json`;
}

export function runtimeManifestSignatureUrl(origin = RUNTIME_DOWNLOAD_ORIGIN) {
  return `${normalizeOrigin(origin)}${RUNTIME_PUBLIC_PREFIX}/manifest.json.sig`;
}

export function runtimeManifestR2Key() {
  return `${RUNTIME_R2_PREFIX}/manifest.json`;
}

export function runtimeManifestSignatureR2Key() {
  return `${RUNTIME_R2_PREFIX}/manifest.json.sig`;
}

export function runtimeArchiveName(runtimeVersion, platformKey) {
  assertRuntimeVersion(runtimeVersion);
  assertRuntimePlatformKey(platformKey);
  return `${runtimeVersion}-${platformKey}.tar.gz`;
}

export function runtimeArchivePublicPath(runtimeVersion, platformKey) {
  const archive = runtimeArchiveName(runtimeVersion, platformKey);
  return `${RUNTIME_PUBLIC_PREFIX}/${runtimeVersion}/${archive}`;
}

export function runtimeArchiveUrl(runtimeVersion, platformKey, origin = RUNTIME_DOWNLOAD_ORIGIN) {
  return `${normalizeOrigin(origin)}${runtimeArchivePublicPath(runtimeVersion, platformKey)}`;
}

export function runtimeArchiveR2Key(runtimeVersion, platformKey) {
  const archive = runtimeArchiveName(runtimeVersion, platformKey);
  return `${RUNTIME_R2_PREFIX}/${runtimeVersion}/${archive}`;
}

export function runtimeUpstreamArchiveName(llamaCppTag, platformKey) {
  assertLlamaCppTag(llamaCppTag);
  assertRuntimePlatformKey(platformKey);
  return RUNTIME_PLATFORMS[platformKey].upstreamAssetName(llamaCppTag);
}

export function runtimeUpstreamAssetUrl(
  llamaCppTag,
  platformKey,
  releaseBaseUrl = RUNTIME_LLAMA_CPP_RELEASE_BASE_URL,
) {
  return `${releaseBaseUrl.replace(/\/+$/, "")}/${llamaCppTag}/${runtimeUpstreamArchiveName(llamaCppTag, platformKey)}`;
}

export function runtimeLicenseUrl(
  llamaCppTag,
  rawBaseUrl = `https://raw.githubusercontent.com/${RUNTIME_LLAMA_CPP_REPO}`,
) {
  assertLlamaCppTag(llamaCppTag);
  return `${rawBaseUrl.replace(/\/+$/, "")}/${llamaCppTag}/LICENSE`;
}

function normalizeManifestFileEntry(file, platformKey) {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    throw new Error(`Invalid file entry for ${platformKey}`);
  }
  const path = assertSafeRuntimeFileName(file.path);
  const sizeBytes = assertSafeNonNegativeInteger(
    file.sizeBytes,
    `${platformKey}:${path}.sizeBytes`,
  );
  const sha256 = assertSafeSha256Hex(file.sha256, `${platformKey}:${path}.sha256`);
  if (file.executable !== undefined && typeof file.executable !== "boolean") {
    throw new Error(`Invalid executable flag for ${platformKey}:${path}`);
  }
  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  if (file.executable === true && path !== serverName) {
    throw new Error(
      `Only ${serverName} may be marked executable in ${platformKey}; got ${JSON.stringify(path)}`,
    );
  }
  return {
    path,
    sizeBytes,
    sha256,
    ...(file.executable === true ? { executable: true } : {}),
  };
}

/**
 * 校验并规范化单个平台 manifest 条目（固定字段顺序、files 按路径排序）。
 */
export function normalizePlatformManifestEntry(
  entry,
  { platformKey, runtimeVersion, origin = RUNTIME_DOWNLOAD_ORIGIN },
) {
  assertRuntimePlatformKey(platformKey);
  assertRuntimeVersion(runtimeVersion);
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`Invalid manifest entry for ${platformKey}`);
  }

  const expectedArchive = runtimeArchiveName(runtimeVersion, platformKey);
  const expectedUrl = runtimeArchiveUrl(runtimeVersion, platformKey, origin);
  if (entry.archive !== expectedArchive) {
    throw new Error(
      `Manifest entry ${platformKey} archive mismatch: expected ${expectedArchive}, got ${JSON.stringify(entry.archive)}`,
    );
  }
  if (entry.url !== expectedUrl) {
    throw new Error(
      `Manifest entry ${platformKey} url mismatch: expected ${expectedUrl}, got ${JSON.stringify(entry.url)}`,
    );
  }
  const sizeBytes = assertSafePositiveInteger(entry.sizeBytes, `${platformKey}.sizeBytes`);
  const sha256 = assertSafeSha256Hex(entry.sha256, `${platformKey}.sha256`);

  if (!Array.isArray(entry.files) || entry.files.length === 0) {
    throw new Error(`Manifest entry ${platformKey} must list runtime files`);
  }
  const files = entry.files
    .map((file) => normalizeManifestFileEntry(file, platformKey))
    .toSorted((left, right) => compareCodeUnits(left.path, right.path));

  const seen = new Set();
  for (const file of files) {
    if (seen.has(file.path)) {
      throw new Error(`Duplicate file entry in ${platformKey}: ${file.path}`);
    }
    seen.add(file.path);
  }

  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  const server = files.find((file) => file.path === serverName);
  if (!server) {
    throw new Error(`Manifest entry ${platformKey} is missing ${serverName}`);
  }
  if (server.executable !== true) {
    throw new Error(`Manifest entry ${platformKey} must mark ${serverName} executable`);
  }
  if (!seen.has(RUNTIME_LICENSE_FILE_NAME)) {
    throw new Error(`Manifest entry ${platformKey} must include ${RUNTIME_LICENSE_FILE_NAME}`);
  }
  // Windows 归档若包含随包的 Microsoft VC++ 运行库 DLL，必须同时携带再分发声明文件。
  if (
    files.some((file) => isVcRuntimeDllName(file.path)) &&
    !seen.has(RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME)
  ) {
    throw new Error(
      `Manifest entry ${platformKey} bundles Microsoft VC++ runtime DLLs but is missing ${RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME}`,
    );
  }

  return {
    archive: expectedArchive,
    url: expectedUrl,
    sizeBytes,
    sha256,
    files,
  };
}

/**
 * 组装完整 manifest（必须四平台齐全；平台与文件顺序固定，保证可复现）。
 */
export function buildRuntimeManifest({
  runtimeVersion,
  llamaCppTag,
  platforms,
  cliContractVersion = RUNTIME_CLI_CONTRACT_VERSION,
  origin = RUNTIME_DOWNLOAD_ORIGIN,
}) {
  assertRuntimeVersion(runtimeVersion);
  assertLlamaCppTag(llamaCppTag);
  if (cliContractVersion !== RUNTIME_CLI_CONTRACT_VERSION) {
    throw new Error(
      `Unsupported cliContractVersion ${JSON.stringify(cliContractVersion)}; expected ${RUNTIME_CLI_CONTRACT_VERSION}`,
    );
  }
  if (!platforms || typeof platforms !== "object" || Array.isArray(platforms)) {
    throw new Error("Runtime manifest platforms must be an object");
  }
  const providedKeys = Object.keys(platforms);
  const unknown = providedKeys.filter((key) => !RUNTIME_PLATFORM_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown runtime platform keys: ${unknown.join(", ")}`);
  }
  const missing = RUNTIME_PLATFORM_KEYS.filter((key) => !Object.hasOwn(platforms, key));
  if (missing.length > 0) {
    throw new Error(`Runtime manifest is missing platforms: ${missing.join(", ")}`);
  }

  const normalizedPlatforms = {};
  for (const key of RUNTIME_PLATFORM_KEYS) {
    normalizedPlatforms[key] = normalizePlatformManifestEntry(platforms[key], {
      platformKey: key,
      runtimeVersion,
      origin,
    });
  }

  return {
    schemaVersion: RUNTIME_MANIFEST_SCHEMA_VERSION,
    runtimeVersion,
    llamaCppTag,
    cliContractVersion,
    platforms: normalizedPlatforms,
  };
}

export function normalizeRuntimeManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Runtime manifest must be an object");
  }
  if (manifest.schemaVersion !== RUNTIME_MANIFEST_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported manifest schemaVersion ${JSON.stringify(manifest.schemaVersion)}; expected ${RUNTIME_MANIFEST_SCHEMA_VERSION}`,
    );
  }
  return buildRuntimeManifest({
    runtimeVersion: manifest.runtimeVersion,
    llamaCppTag: manifest.llamaCppTag,
    platforms: manifest.platforms,
    cliContractVersion: manifest.cliContractVersion,
  });
}

/** 确定性序列化：固定键序、2 空格缩进、末尾换行；签名覆盖的即此精确字节。 */
export function serializeRuntimeManifest(manifest) {
  const normalized = normalizeRuntimeManifest(manifest);
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

export function assertRuntimeR2Key(key) {
  if (
    typeof key !== "string" ||
    !key.startsWith(`${RUNTIME_R2_PREFIX}/`) ||
    key.includes("..") ||
    key.includes("\\") ||
    key.includes("\0") ||
    key.includes("//")
  ) {
    throw new Error(`Invalid runtime R2 key ${JSON.stringify(key)}`);
  }
  return key;
}

/**
 * 构造 `npx wrangler r2 object put` 调用参数（数组形式，不经过 shell 拼接）。
 */
export function buildWranglerUploadCommand({ bucket, key, filePath, contentType }) {
  assertRuntimeBucketName(bucket);
  assertRuntimeR2Key(key);
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new Error("Upload filePath is required");
  }
  const args = ["wrangler", "r2", "object", "put", `${bucket}/${key}`, "--file", filePath];
  if (contentType) {
    args.push("--content-type", contentType);
  }
  args.push("--remote");
  return {
    command: "npx",
    args,
    display: `npx ${args.map((arg) => JSON.stringify(arg)).join(" ")}`,
  };
}

/**
 * 构造完整上传顺序：先四个平台归档，再 manifest.json，最后 manifest.json.sig。
 * 调用方在生成计划前必须已经校验四平台齐全与本地完整性；这里再次强制 key 集合完整。
 */
export function buildRuntimeUploadPlan({
  bucket = RUNTIME_DEFAULT_BUCKET,
  runtimeVersion,
  manifestPath,
  manifestSignaturePath,
  archivePathsByPlatform,
}) {
  assertRuntimeBucketName(bucket);
  assertRuntimeVersion(runtimeVersion);
  if (!archivePathsByPlatform || typeof archivePathsByPlatform !== "object") {
    throw new Error("archivePathsByPlatform is required");
  }
  const provided = Object.keys(archivePathsByPlatform);
  const unknown = provided.filter((key) => !RUNTIME_PLATFORM_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown archive platform keys: ${unknown.join(", ")}`);
  }
  const missing = RUNTIME_PLATFORM_KEYS.filter(
    (key) => typeof archivePathsByPlatform[key] !== "string" || !archivePathsByPlatform[key],
  );
  if (missing.length > 0) {
    throw new Error(`Missing archive paths for platforms: ${missing.join(", ")}`);
  }

  const steps = [];
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    steps.push({
      kind: "archive",
      platformKey,
      archive: runtimeArchiveName(runtimeVersion, platformKey),
      r2Key: runtimeArchiveR2Key(runtimeVersion, platformKey),
      ...buildWranglerUploadCommand({
        bucket,
        key: runtimeArchiveR2Key(runtimeVersion, platformKey),
        filePath: archivePathsByPlatform[platformKey],
        contentType: "application/gzip",
      }),
    });
  }
  steps.push({
    kind: "manifest",
    r2Key: runtimeManifestR2Key(),
    ...buildWranglerUploadCommand({
      bucket,
      key: runtimeManifestR2Key(),
      filePath: manifestPath,
      contentType: "application/json",
    }),
  });
  steps.push({
    kind: "manifest-signature",
    r2Key: runtimeManifestSignatureR2Key(),
    ...buildWranglerUploadCommand({
      bucket,
      key: runtimeManifestSignatureR2Key(),
      filePath: manifestSignaturePath,
      contentType: "text/plain",
    }),
  });
  return steps;
}

/**
 * Tauri CLI 的签名会把公钥/签名/时间戳/文件名写进 .sig，文件名必须保持 manifest.json
 * 才能与线上静态文件名一致。
 */
export function buildTauriSignerArgs(manifestPath) {
  if (typeof manifestPath !== "string" || pathBasename(manifestPath) !== "manifest.json") {
    throw new Error(
      `Tauri signer expects a file named manifest.json, got ${JSON.stringify(manifestPath)}`,
    );
  }
  return ["--filter", "@md-editor/desktop", "exec", "tauri", "signer", "sign", manifestPath];
}

function pathBasename(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  return index === -1 ? normalized : normalized.slice(index + 1);
}
