import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { sha256File } from "@jiaqili/downloads";
import { createTauriManifest } from "@jiaqili/downloads/tauri";
import { readZsyncFilename } from "./appimage-catalog.mjs";
import { parseMinisignPublicKey, verifyMinisignFile } from "./local-ai-runtime-contract.mjs";
import { windowsInstallerArch, windowsInstallerName } from "./windows-desktop-artifacts.mjs";
import { generateInstallScript } from "./write-install-script.mjs";
import { generateWindowsInstallScript } from "./write-install-script-windows.mjs";
import { findMissingPlatforms, resolveUpdaterArtifacts } from "./write-r2-updater-manifest.mjs";

const baseRequiredPlatforms = [
  "darwin-aarch64",
  "darwin-aarch64-app",
  "windows-x86_64",
  "windows-x86_64-nsis",
  "linux-x86_64",
  "linux-x86_64-appimage",
  "linux-x86_64-deb",
  "linux-aarch64",
  "linux-aarch64-appimage",
  "linux-aarch64-deb",
];

const INSTALLER_ALIASES = {
  "install.sh": "install-md-editor.sh",
  "install.ps1": "install-md-editor.ps1",
};

const bundleName = /(?:\.dmg|\.app\.tar\.gz|\.exe|\.zip|\.AppImage|\.deb)(?:\.sig|\.zsync)?$/u;
const appBundleName = /^Inkpoint(?:_[A-Za-z0-9_.+-]+)?\.app\.tar\.gz$/u;

export function sdkDesktopAssetUrl(target, version, fileName) {
  const segments = [target.app, "desktop", version, fileName].map(encodeURIComponent);
  return `${target.publicOrigin.replace(/\/+$/u, "")}/${segments.join("/")}`;
}

async function collectBundles(artifactsDir, version) {
  const bundles = new Map();
  const entries = await fs.readdir(artifactsDir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`Unexpected artifact symlink: ${entry.name}`);
    if (!entry.isFile() || !bundleName.test(entry.name)) continue;
    const name = entry.name;
    const payloadName = name.replace(/\.(?:sig|zsync)$/u, "");
    if (
      !/^[A-Za-z0-9_.+-]+$/u.test(name) ||
      (!appBundleName.test(payloadName) && !payloadName.startsWith(`Inkpoint_${version}_`))
    ) {
      throw new Error(`Artifact version or filename does not match ${version}: ${name}`);
    }
    if (appBundleName.test(payloadName)) {
      const [, versionOrArch] = payloadName.slice(0, -".app.tar.gz".length).split("_");
      if (/^\d/u.test(versionOrArch ?? "") && versionOrArch !== version) {
        throw new Error(`Artifact version does not match ${version}: ${name}`);
      }
    }
    if (payloadName.endsWith(".exe") && !windowsInstallerArch(payloadName)) {
      throw new Error(`Unexpected Windows installer filename: ${payloadName}`);
    }
    if (bundles.has(name)) throw new Error(`Duplicate artifact filename: ${name}`);
    const file = path.join(entry.parentPath, name);
    if ((await fs.stat(file)).size === 0) throw new Error(`Empty desktop artifact: ${name}`);
    bundles.set(name, file);
  }
  return bundles;
}

function requireBundle(bundles, regex, label) {
  const name = [...bundles.keys()].find((candidate) => regex.test(candidate));
  if (!name) throw new Error(`Missing ${label} desktop artifact`);
  return name;
}

async function validateCompanions(bundles, version, publicKey) {
  const key = parseMinisignPublicKey(publicKey);
  for (const [name, file] of bundles) {
    if (name.endsWith(".sig")) {
      const payloadName = name.slice(0, -4);
      const payload = bundles.get(payloadName);
      if (!payload || path.dirname(payload) !== path.dirname(file)) {
        throw new Error(`Orphaned updater signature: ${name}`);
      }
      try {
        await verifyMinisignFile(payload, await fs.readFile(file, "utf8"), key);
      } catch (error) {
        throw new Error(`Signature verification failed for ${payloadName}: ${error.message}`, {
          cause: error,
        });
      }
    }

    if (name.endsWith(".AppImage")) {
      const sidecar = bundles.get(`${name}.zsync`);
      if (!sidecar || readZsyncFilename(sidecar) !== name) {
        throw new Error(`Missing or mismatched zsync for ${name}`);
      }
    }
    if (name.endsWith(".zsync") && !bundles.has(name.slice(0, -6))) {
      throw new Error(`Orphaned zsync artifact: ${name}`);
    }
  }

  // Tauri's macOS updater archive may have no version in its filename.
  // Read the version from the signed archive without unpacking its contents to disk.
  for (const [name, file] of bundles) {
    if (!appBundleName.test(name)) continue;
    if (!bundles.has(`${name}.sig`)) throw new Error(`Missing updater signature for ${name}`);
    const plist = execFileSync("tar", ["-xOzf", file, "Inkpoint.app/Contents/Info.plist"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const embeddedVersion = plist.match(
      /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u,
    )?.[1];
    if (embeddedVersion !== version) {
      throw new Error(`Version mismatch in ${name}: expected ${version}, got ${embeddedVersion}`);
    }
  }
}

export async function prepareDesktopFiles({
  artifactsDir,
  outputDir,
  version,
  notes,
  publicKey,
  target,
  requiredUpdaterPlatforms = [],
}) {
  if (!notes.trim()) throw new Error("Release notes are required");
  const bundles = await collectBundles(artifactsDir, version);
  const resolved = resolveUpdaterArtifacts(artifactsDir, version);
  const winArm64Name = windowsInstallerName(version, "arm64");
  const winArm64 = bundles.has(winArm64Name) ? winArm64Name : undefined;
  const required = new Set([...baseRequiredPlatforms, ...requiredUpdaterPlatforms]);
  if (winArm64) required.add("windows-aarch64");
  const missing = findMissingPlatforms(resolved, [...required]);
  if (missing.length)
    throw new Error(`Missing updater artifacts or signatures: ${missing.join(", ")}`);

  const dmg = requireBundle(bundles, /_(?:aarch64|arm64|universal)\.dmg$/u, "Apple Silicon DMG");
  const winX64 = windowsInstallerName(version, "x64");
  if (!bundles.has(winX64)) throw new Error("Missing Windows x64 installer desktop artifact");
  const appImageFor = (key) => resolved.find((artifact) => artifact.keys.includes(key)).name;

  await validateCompanions(bundles, version, publicKey);
  const manifest = createTauriManifest({
    app: target.app,
    baseUrl: target.publicOrigin,
    version,
    notes,
    artifacts: resolved.map(({ name, signature, keys }) => ({
      fileName: name,
      signature,
      platforms: keys,
    })),
  });
  // Retain the existing JSON field order so the ordinary signed releases regenerate byte-for-byte.
  manifest.platforms = Object.fromEntries(
    Object.entries(manifest.platforms).map(([key, { signature, url }]) => [
      key,
      { signature, url },
    ]),
  );
  const installerHashes = new Map();
  async function installerAsset(name) {
    if (!name) return { url: "", sha256: "" };
    const { sha256 } = await sha256File(bundles.get(name));
    installerHashes.set(name, sha256);
    return { url: sdkDesktopAssetUrl(target, version, name), sha256 };
  }

  const [mac, linuxX64, linuxArm64, windowsX64, windowsArm64] = await Promise.all([
    installerAsset(dmg),
    installerAsset(appImageFor("linux-x86_64-appimage")),
    installerAsset(appImageFor("linux-aarch64-appimage")),
    installerAsset(winX64),
    installerAsset(winArm64),
  ]);
  const rendered = {
    "updater.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "install.sh": generateInstallScript({
      version,
      dmgUrl: mac.url,
      dmgSha256: mac.sha256,
      linuxX64Url: linuxX64.url,
      linuxX64Sha256: linuxX64.sha256,
      linuxArm64Url: linuxArm64.url,
      linuxArm64Sha256: linuxArm64.sha256,
    }),
    "install.ps1": generateWindowsInstallScript({
      version,
      winX64Url: windowsX64.url,
      winX64Sha256: windowsX64.sha256,
      winArm64Url: windowsArm64.url,
      winArm64Sha256: windowsArm64.sha256,
    }),
  };

  await fs.mkdir(outputDir, { recursive: true });
  const files = [...bundles].map(([fileName, file]) => {
    // SDK inference scans the whole filename. The installer suffix identifies its architecture
    // even when a SemVer prerelease or build identifier contains an architecture marker.
    const arch = windowsInstallerArch(fileName);
    return {
      fileName,
      path: file,
      sha256: installerHashes.get(fileName),
      ...(arch && { arch, platform: `windows-${arch}` }),
    };
  });
  for (const [fileName, content] of Object.entries(rendered)) {
    const file = path.join(outputDir, INSTALLER_ALIASES[fileName] ?? fileName);
    await fs.writeFile(file, content, { mode: fileName === "install.sh" ? 0o755 : 0o644 });
    files.push({ fileName, path: file });
  }
  return { files, probes: [dmg, winX64, ...resolved.map(({ name }) => name)] };
}
