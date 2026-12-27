import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyMinisignFile } from "./local-ai-runtime-contract.mjs";
import { windowsInstallerName } from "./windows-desktop-artifacts.mjs";

/**
 * 生成 legacy R2 清单和 Homebrew tap 备用清单（Tauri updater 静态 JSON 格式）。
 *
 * 客户端依次配置 `downloads.jiaqi.im`、`download.jiaqi.im` 的同路径 updater.json
 * 和 GitHub raw 上的 tap `md-editor-latest.json`。
 * 两个下载域的稳定清单一致性由发版验收核对。
 *
 * 平台键遵循 tauri-plugin-updater 的查找顺序：先 `{os}-{arch}-{installer}`，再 `{os}-{arch}`。
 * Linux 必须同时写 AppImage 与 deb 的带安装器后缀的键：
 * deb 安装的应用若只能匹配到裸 `linux-x86_64`（AppImage），会拿 AppImage 字节去 `dpkg -i`，安装失败。
 * 因此裸键带 `requires`：只有 deb 条目也解析成功时才写裸键，缺 deb 时宁可让该架构的
 * 未知安装类型客户端「收不到更新」，也不能让 deb 用户拿到错的包。
 */

/**
 * 每个平台条目的产物匹配规则。Windows 使用发布版本和架构的完整文件名。
 */
export const UPDATER_PLATFORMS = [
  // macOS：`.app.tar.gz`。Apple Silicon 的产物历史上没有架构后缀，按「非 x64」识别。
  {
    keys: ["darwin-aarch64", "darwin-aarch64-app"],
    matchers: [(n) => n.endsWith(".app.tar.gz") && !isX64Name(n)],
  },
  {
    keys: ["darwin-x86_64", "darwin-x86_64-app"],
    matchers: [(n) => n.endsWith(".app.tar.gz") && isX64Name(n)],
  },
  // Windows：Tauri v2 的 NSIS 更新产物就是安装器本体；`.nsis.zip` 是旧形态，仍优先识别。
  {
    keys: ["windows-x86_64", "windows-x86_64-nsis"],
    unique: true,
    matchers: [
      (n, v) => [`Inkpoint_${v}_x64.nsis.zip`, `Inkpoint_${v}_x64-setup.nsis.zip`].includes(n),
      (n, v) =>
        [
          `Inkpoint_${v}_x64.zip`,
          `Inkpoint_${v}_x64-setup.zip`,
          `${windowsInstallerName(v, "x64")}.zip`,
        ].includes(n),
      (n, v) => n === windowsInstallerName(v, "x64"),
    ],
  },
  // Linux AppImage：裸键也指向 AppImage（无法识别安装类型时的默认），但仅在 deb 条目齐全时写入。
  {
    keys: ["linux-x86_64-appimage"],
    bareKey: { key: "linux-x86_64", requires: "linux-x86_64-deb" },
    matchers: [(n) => n.endsWith("_amd64.AppImage")],
  },
  {
    keys: ["linux-aarch64-appimage"],
    bareKey: { key: "linux-aarch64", requires: "linux-aarch64-deb" },
    matchers: [(n) => n.endsWith("_aarch64.AppImage")],
  },
  { keys: ["linux-x86_64-deb"], matchers: [(n) => n.endsWith("_amd64.deb")] },
  { keys: ["linux-aarch64-deb"], matchers: [(n) => n.endsWith("_arm64.deb")] },
  {
    keys: ["windows-aarch64", "windows-aarch64-nsis"],
    unique: true,
    matchers: [(n, v) => n === windowsInstallerName(v, "arm64")],
  },
];

function isX64Name(name) {
  return /(?:x64|x86_64|intel)/iu.test(name);
}

function listFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(fullPath);
    return entry.isFile() ? [fullPath] : [];
  });
}

/**
 * 在 `artifactsDir` 中解析每个平台的更新产物与签名。
 * 只有同时存在产物与同名 `.sig` 的平台才会进入清单：没有签名的条目会让客户端校验失败。
 * 裸键（`bareKey`）只在其依赖的条目也解析成功时追加。
 *
 * @returns {Array<{ keys: string[], file: string, name: string, signature: string }>}
 */
export function resolveUpdaterArtifacts(artifactsDir, version) {
  const files = listFiles(artifactsDir);
  const normalizedVersion = version.replace(/^v/u, "");
  const resolved = [];
  for (const platform of UPDATER_PLATFORMS) {
    const candidates = platform.matchers
      .map((match) =>
        files.filter((candidate) => match(path.basename(candidate), normalizedVersion)),
      )
      .find((matches) => matches.length);
    if (platform.unique && candidates?.length > 1) {
      throw new Error(
        `Ambiguous updater artifacts for ${platform.keys[0]}: ${candidates.join(", ")}`,
      );
    }
    const file = candidates?.[0];
    if (!file || !files.includes(`${file}.sig`)) continue;
    const signature = fs.readFileSync(`${file}.sig`, "utf8").trim();
    if (!signature) continue;
    resolved.push({
      platform,
      keys: [...platform.keys],
      file,
      name: path.basename(file),
      signature,
    });
  }

  const resolvedKeys = new Set(resolved.flatMap((artifact) => artifact.keys));
  for (const artifact of resolved) {
    const bareKey = artifact.platform.bareKey;
    if (bareKey && resolvedKeys.has(bareKey.requires)) {
      artifact.keys.unshift(bareKey.key);
    }
  }
  return resolved.map(({ platform: _platform, ...artifact }) => artifact);
}

/**
 * 返回缺失的平台主键（每个平台条目的第一个键）。
 * CI 用 `REQUIRED_UPDATER_PLATFORMS` 声明必备平台，缺任何一个就让发版失败，
 * 而不是只打 warning 让某个平台静默失去应用内更新。
 */
export function findMissingPlatforms(artifacts, requiredKeys) {
  const resolvedKeys = new Set(artifacts.flatMap((artifact) => artifact.keys));
  return requiredKeys.filter((key) => !resolvedKeys.has(key));
}

export function readRequiredUpdaterPlatforms(value = "") {
  return value
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

/**
 * 生成 manifest。
 *
 * @param {object} options
 * @param {string} options.version 发布版本（允许 `v` 前缀）
 * @param {string} [options.notes] 更新内容（CHANGELOG 版本区块）
 * @param {ReturnType<typeof resolveUpdaterArtifacts>} options.artifacts
 * @param {(name: string, version: string) => string} options.urlFor 产物文件名 → 下载地址
 */
export function generateUpdaterManifest({ version, notes, artifacts, urlFor }) {
  if (!version) {
    throw new Error("Missing version");
  }

  const normalizedVersion = version.replace(/^v/u, "");
  const platforms = {};
  for (const artifact of artifacts) {
    const entry = { signature: artifact.signature, url: urlFor(artifact.name, normalizedVersion) };
    for (const key of artifact.keys) {
      platforms[key] = entry;
    }
  }

  return {
    version: normalizedVersion,
    notes: notes || `Inkpoint ${normalizedVersion}`,
    platforms,
  };
}

/** R2 版本目录下的下载地址。 */
export function r2UrlFor(distributionUrl, appName) {
  return (name, version) => `${distributionUrl}/${appName}/desktop/${version}/${name}`;
}

/** Homebrew tap GitHub Release 的下载地址（R2 不可用时的备用 endpoint）。 */
export function tapUrlFor(repository, tag) {
  return (name) =>
    `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}`;
}

function readNotes() {
  // 更新内容由 scripts/release/changelog-section.mjs 从 CHANGELOG 抽取后写入文件；
  // 缺省时 manifest 只能退化为 `Inkpoint <version>` 占位，客户端将无法展示本次更新内容。
  const notesFile = process.env.RELEASE_NOTES_FILE?.trim();
  const notes = notesFile
    ? fs.readFileSync(notesFile, "utf8").trim()
    : process.env.RELEASE_NOTES?.trim();
  if (!notes) {
    console.warn(
      "⚠️ 未提供 RELEASE_NOTES_FILE / RELEASE_NOTES：manifest notes 将退化为版本号占位（CI 发版必须提供）",
    );
  }
  return notes;
}

/**
 * CLI：
 * - 默认写 R2 清单（`OUTPUT_PATH`，默认 `dist-desktop/updater.json`）；
 * - 设置 `TAP_REPOSITORY` + `TAP_RELEASE_TAG` + `TAP_OUTPUT_PATH` 时额外写 tap 清单。
 */
export async function runCli() {
  const version = process.env.RELEASE_VERSION;
  if (!version) {
    console.error("RELEASE_VERSION is required");
    process.exit(1);
  }

  const artifactsDir = process.env.ARTIFACTS_DIR || "release-artifacts";
  const outputPath = process.env.OUTPUT_PATH || "dist-desktop/updater.json";
  // 与 Tauri updater 首选 endpoint 保持同域：清单与二进制同域，避免客户端跨域下载
  // 命中代理分流慢路径（如 `.cn → DIRECT`）。CI 如需覆盖可显式设置 DISTRIBUTION_URL。
  const distributionUrl = process.env.DISTRIBUTION_URL || "https://download.jiaqi.im";
  const appName = process.env.APP_NAME || "inkpoint";
  const notes = readNotes();
  const artifacts = resolveUpdaterArtifacts(artifactsDir, version);

  const missing = findMissingPlatforms(
    artifacts,
    UPDATER_PLATFORMS.map((platform) => platform.keys[0]),
  );
  for (const key of missing) {
    console.warn(`⚠️ 未找到 ${key} 的更新产物或签名：该平台用户收不到应用内更新`);
  }
  // 必备平台缺失时让发版失败：静默缺失是 Windows（2026-10）与 Linux（2026-11）两次事故的共同根因。
  const required = readRequiredUpdaterPlatforms(process.env.REQUIRED_UPDATER_PLATFORMS);
  const missingRequired = findMissingPlatforms(artifacts, required);
  if (missingRequired.length > 0) {
    console.error(`❌ 缺少必备平台的更新产物或签名：${missingRequired.join(", ")}`);
    process.exit(1);
  }

  const windowsArm64 = artifacts.find(({ keys }) => keys.includes("windows-aarch64"));
  if (windowsArm64) {
    // Validate both Windows payloads before generating either manifest for a dual release.
    const windowsX64 = artifacts.find(({ keys }) => keys.includes("windows-x86_64"));
    if (!windowsX64) throw new Error("Missing updater artifacts or signatures: windows-x86_64");
    const config = JSON.parse(fs.readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
    for (const { file, name, signature } of [windowsX64, windowsArm64]) {
      try {
        await verifyMinisignFile(file, signature, config.plugins.updater.pubkey);
      } catch (error) {
        throw new Error(`Signature verification failed for ${name}: ${error.message}`, {
          cause: error,
        });
      }
    }
  }

  const outputs = [{ path: outputPath, urlFor: r2UrlFor(distributionUrl, appName) }];
  const tapRepository = process.env.TAP_REPOSITORY?.trim();
  const tapTag = process.env.TAP_RELEASE_TAG?.trim();
  const tapOutputPath = process.env.TAP_OUTPUT_PATH?.trim();
  if (tapRepository && tapTag && tapOutputPath) {
    outputs.push({ path: tapOutputPath, urlFor: tapUrlFor(tapRepository, tapTag) });
  }

  for (const output of outputs) {
    const manifest = generateUpdaterManifest({ version, notes, artifacts, urlFor: output.urlFor });
    fs.mkdirSync(path.dirname(output.path), { recursive: true });
    fs.writeFileSync(output.path, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(
      `✓ Generated updater manifest: ${output.path} (platforms: ${Object.keys(manifest.platforms).join(", ") || "none"})`,
    );
  }
}

const isDirectRun =
  process.argv[1] &&
  (import.meta.url.endsWith(process.argv[1]) ||
    fileURLToPath(import.meta.url) === path.resolve(process.argv[1]));

if (isDirectRun) {
  await runCli();
}
