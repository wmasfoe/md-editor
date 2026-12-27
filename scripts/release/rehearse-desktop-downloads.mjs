import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { publishDesktopDownloads } from "./publish-desktop-downloads.mjs";

const desktopRequire = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));

export async function createRehearsalArtifacts(
  root,
  version,
  { nsisZip = false, appVersion = version, windowsArm64 = false } = {},
) {
  const artifactRoot = path.join(root, "release-artifacts");
  const appContents = path.join(root, "Inkpoint.app", "Contents");
  const tempKey = path.join(root, "minisign.key");
  await fs.mkdir(appContents, { recursive: true });
  await fs.writeFile(
    path.join(appContents, "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${appVersion}</string></dict></plist>\n`,
  );
  const installerPrefix = `Inkpoint_${version}_`;
  const mac = "Inkpoint.app.tar.gz";
  const dmg = `${installerPrefix}aarch64.dmg`;
  const exe = `${installerPrefix}x64-setup.exe`;
  const armExe = `${installerPrefix}arm64-setup.exe`;
  const winUpdater = nsisZip ? `${installerPrefix}x64-setup.nsis.zip` : exe;
  const x64Image = `${installerPrefix}amd64.AppImage`;
  const armImage = `${installerPrefix}aarch64.AppImage`;
  const x64Deb = `${installerPrefix}amd64.deb`;
  const armDeb = `${installerPrefix}arm64.deb`;
  const groups = {
    "artifacts-macos": [dmg, mac],
    "artifacts-windows-x64": [...new Set([exe, winUpdater])],
    ...(windowsArm64 && { "artifacts-windows-arm64": [armExe] }),
    "artifacts-linux-x64": [x64Image, x64Deb, `${x64Image}.zsync`],
    "artifacts-linux-arm64": [armImage, armDeb, `${armImage}.zsync`],
  };
  const pathByName = {};
  for (const [group, names] of Object.entries(groups)) {
    const dir = path.join(artifactRoot, group);
    await fs.mkdir(dir, { recursive: true });
    for (const name of names) {
      const file = path.join(dir, name);
      pathByName[name] = file;
      if (name === mac) {
        execFileSync("tar", ["-czf", file, "Inkpoint.app"], { cwd: root, stdio: "pipe" });
      } else {
        const header = name.endsWith(".zsync") ? `Filename: ${name.slice(0, -6)}\n\n` : "";
        await fs.writeFile(file, `${header}Synthetic Inkpoint rehearsal asset: ${name}\n`);
      }
    }
  }

  const cli = path.join(
    path.dirname(desktopRequire.resolve("@tauri-apps/cli/package.json")),
    "tauri.js",
  );
  function signer(...args) {
    // Supply a fresh key path on the command line and give the signer an empty environment.
    // In particular it cannot inherit production Tauri signing settings.
    execFileSync(process.execPath, [cli, "signer", ...args], {
      cwd: root,
      env: {},
      stdio: "pipe",
    });
  }
  try {
    signer("generate", "--ci", "--password", "", "--write-keys", tempKey);
    const signedFiles = [mac, winUpdater, x64Image, armImage, x64Deb, armDeb];
    if (windowsArm64) signedFiles.push(armExe);
    for (const name of signedFiles) {
      signer("sign", "--password", "", "--private-key-path", tempKey, pathByName[name]);
    }
  } finally {
    await fs.rm(tempKey, { force: true });
  }

  return {
    artifactsDir: artifactRoot,
    publicKey: await fs.readFile(`${tempKey}.pub`, "utf8"),
    pathByName,
  };
}

async function main(env) {
  const { GITHUB_RUN_NUMBER: run, GITHUB_RUN_ATTEMPT: attempt, REHEARSAL_CHANNEL: channel } = env;
  if (!/^[1-9]\d*$/u.test(run ?? "") || !/^[1-9]\d*$/u.test(attempt ?? "")) {
    throw new Error("The staging rehearsal requires a GitHub Actions run number and attempt");
  }
  if (!["stable", "beta"].includes(channel)) throw new Error("Select the stable or beta channel");
  const version = `0.${run}.${attempt}${channel === "beta" ? "-beta.rehearsal" : ""}`;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "inkpoint-downloads-rehearsal-"));
  try {
    const { artifactsDir, publicKey } = await createRehearsalArtifacts(root, version, {
      windowsArm64: true,
    });
    const release = await publishDesktopDownloads({
      environment: "staging",
      env: { ...env, REQUIRED_UPDATER_PLATFORMS: "windows-aarch64,windows-aarch64-nsis" },
      metadata: { version, notes: "Synthetic desktop release rehearsal", publicKey },
      artifactsDir,
      outputDir: path.join(root, "output"),
    });
    console.log(
      `Published staging rehearsal ${release.app}/${release.category} ${release.version} (${release.channel})`,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.env);
}
