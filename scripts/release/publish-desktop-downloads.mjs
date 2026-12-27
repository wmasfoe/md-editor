import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDownloadCenter } from "@jiaqili/downloads";
import { parse, prerelease } from "semver";
import { preflightDesktopDownloads } from "./desktop-download-preflight.mjs";
import { prepareDesktopFiles } from "./desktop-download-files.mjs";
import {
  cargoManifestPath,
  desktopPackagePath,
  readJson,
  tauriConfigPath,
} from "./version-files.mjs";

const targets = {
  production: {
    app: "inkpoint",
    origin: "https://downloads.jiaqi.im",
    publicOrigin: "https://download.jiaqi.im",
  },
  staging: {
    app: "inkpoint-staging",
    origin: "https://downloads-staging.lijq1103.workers.dev",
    publicOrigin: "https://downloads-staging.lijq1103.workers.dev",
  },
};
const category = "desktop";

function getTarget(environment, env) {
  const target = Object.hasOwn(targets, environment) && targets[environment];
  if (!target || env.DOWNLOAD_CENTER_URL !== target.origin) {
    throw new Error(`DOWNLOAD_CENTER_URL must match the approved ${environment} origin`);
  }
  return target;
}

function requireVersion(version) {
  const parsed = parse(version);
  if (!parsed || version !== [parsed.version, parsed.build.join(".")].filter(Boolean).join("+")) {
    throw new Error("Expected a canonical desktop release version");
  }
}

function readReleaseMetadata(env) {
  const version = env.RELEASE_VERSION;
  requireVersion(version);
  const tauri = readJson(tauriConfigPath);
  const packageVersion = readJson(desktopPackagePath).version;
  const cargo = readFileSync(cargoManifestPath, "utf8").match(/^\s*version\s*=\s*"([^"]+)"/mu)?.[1];
  if ([tauri.version, packageVersion, cargo].some((sourceVersion) => sourceVersion !== version)) {
    throw new Error("Release version must match the desktop package, Tauri and Cargo versions");
  }
  if (
    env.GITHUB_REF_TYPE !== "tag" ||
    ![`v${version}`, `desktop-v${version}`].includes(env.GITHUB_REF_NAME) ||
    env.RELEASE_TAG !== env.GITHUB_REF_NAME
  ) {
    throw new Error("Desktop release tag does not match the requested version");
  }
  if (!/^[\w.-]+\/[\w.-]+$/u.test(env.GITHUB_REPOSITORY ?? "")) {
    throw new Error("GITHUB_REPOSITORY is required");
  }
  return {
    version,
    tagName: env.RELEASE_TAG,
    releaseNotesUrl: `https://github.com/${env.GITHUB_REPOSITORY}/releases/tag/${env.RELEASE_TAG}`,
    publicKey: tauri.plugins.updater.pubkey,
    repository: env.GITHUB_REPOSITORY,
  };
}

function guardedSdkFetch(target, version, files, fetchImpl) {
  const publishPath = `/api/publish/${target.app}/releases`;
  const fileNames = new Set(files.map(({ fileName }) => fileName));
  return (input, init) => {
    const url = new URL(input);
    const hasAuthorization = new Headers(init.headers).has("authorization");
    const isPublishApi =
      init.method === "POST" &&
      url.origin === target.origin &&
      !url.search &&
      (url.pathname === publishPath ||
        (url.pathname.startsWith(`${publishPath}/`) && url.pathname.endsWith("/complete"))) &&
      hasAuthorization;
    // SDK uploads go directly to the R2 S3 API, with credentials in the URL.
    // They must stay within this app/category/version and never receive the publish token.
    const keyParts = url.pathname.split("/").slice(1).map(decodeURIComponent);
    const [objectApp, objectCategory, objectVersion, fileName] = keyParts.slice(-4);
    const isR2Upload =
      init.method === "PUT" &&
      url.protocol === "https:" &&
      !url.port &&
      /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/u.test(url.hostname) &&
      keyParts.length <= 5 &&
      objectApp === target.app &&
      objectCategory === category &&
      objectVersion === version &&
      fileNames.has(fileName) &&
      !hasAuthorization;
    if (url.username || url.password || url.hash || (!isPublishApi && !isR2Upload)) {
      throw new Error("Download Center returned an unexpected request destination");
    }
    return fetchImpl(url, { ...init, redirect: "error" });
  };
}

export async function publishDesktopDownloads({
  environment,
  env,
  metadata,
  artifactsDir,
  outputDir,
  fetchImpl = globalThis.fetch,
}) {
  const target = getTarget(environment, env);
  const token = env.DOWNLOAD_CENTER_TOKEN?.trim();
  if (!token) throw new Error("DOWNLOAD_CENTER_TOKEN is required");
  const { version, notes, publicKey, tagName, releaseNotesUrl, repository } = metadata;
  requireVersion(version);
  const channel = prerelease(version) ? "beta" : "stable";
  const { files, probes } = await prepareDesktopFiles({
    artifactsDir,
    outputDir,
    version,
    notes,
    publicKey,
    target,
  });
  await preflightDesktopDownloads({
    target,
    category,
    channel,
    version,
    probes,
    files,
    token,
    repository,
    tagName,
    fetchImpl,
  });

  const center = createDownloadCenter({
    baseUrl: target.origin,
    token,
    fetch: guardedSdkFetch(target, version, files, fetchImpl),
  });
  const { release } = await center.publish({
    app: target.app,
    category,
    channel,
    version,
    notes,
    tagName,
    releaseNotesUrl,
    files,
  });
  if (
    release?.app !== target.app ||
    release.category !== category ||
    release.channel !== channel ||
    release.version !== version ||
    release.status !== "published"
  ) {
    throw new Error("Download Center returned an unexpected completion record");
  }
  return release;
}

async function main(env) {
  getTarget("production", env);
  const metadata = readReleaseMetadata(env);
  metadata.notes = (await fs.readFile(env.RELEASE_NOTES_FILE, "utf8")).trim();
  const release = await publishDesktopDownloads({
    environment: "production",
    env,
    metadata,
    artifactsDir: "release-artifacts",
    outputDir: "dist-desktop",
  });
  console.log(
    `Published ${release.app}/${release.category} ${release.version} (${release.channel})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.env);
}
