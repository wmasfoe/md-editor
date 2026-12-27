import { sha256File } from "@jiaqili/downloads";
import { valid } from "semver";

async function preflightFetch(fetchImpl, url, options) {
  const response = await fetchImpl(url, {
    ...options,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.redirected) throw new Error(`Preflight refused a redirect from ${url}`);
  return response;
}

async function readJSON(fetchImpl, url, options) {
  const response = await preflightFetch(fetchImpl, url, options);
  if (response.status !== 200) {
    throw new Error(`Preflight could not read ${url} (HTTP ${response.status})`);
  }
  return response.json();
}

function checkPublishState(result, { target, category, channel, version }) {
  if (
    result?.app !== target.app ||
    result.category !== category ||
    result.version !== version ||
    result.channel !== channel ||
    !["available", "draft"].includes(result.state)
  ) {
    throw new Error("Invalid Download Center preflight response");
  }
}

const normalizeVersion = (value) => (typeof value === "string" ? value.replace(/^v/u, "") : "");

function checkCatalog(catalog, url, app, version) {
  if (
    catalog?.app !== app ||
    !Array.isArray(catalog.releases) ||
    catalog.total !== catalog.releases.length ||
    !catalog.releases.every(
      (release) =>
        typeof release?.version === "string" && release.version && Array.isArray(release.assets),
    ) ||
    (catalog.latestDesktopVersion !== undefined &&
      catalog.latestDesktopVersion !== "" &&
      !valid(normalizeVersion(catalog.latestDesktopVersion)))
  ) {
    throw new Error(`Invalid release catalog at ${url}`);
  }
  const releases = catalog.releases.filter(
    (release) =>
      normalizeVersion(release.version) === version &&
      release.category !== "android" &&
      release.category !== "ios" &&
      !/^(?:android|ios|mobile)-v/u.test(release.tagName ?? ""),
  );
  return {
    releases,
    seen: releases.length > 0 || normalizeVersion(catalog.latestDesktopVersion) === version,
  };
}

function checkLegacyUpdater(updater, version) {
  const current = normalizeVersion(updater?.version);
  if (
    !valid(current) ||
    !updater.platforms ||
    typeof updater.platforms !== "object" ||
    Array.isArray(updater.platforms) ||
    Object.keys(updater.platforms).length === 0 ||
    !Object.values(updater.platforms).every(
      (entry) =>
        typeof entry?.url === "string" &&
        URL.canParse(entry.url) &&
        new URL(entry.url).protocol === "https:" &&
        typeof entry.signature === "string" &&
        entry.signature.trim(),
    )
  ) {
    throw new Error("Invalid updater manifest at the legacy desktop origin");
  }
  if (current === version) throw new Error(`Desktop version ${version} is already live`);
}

async function verifyGitHubAssets({
  files,
  releases,
  visibleFiles,
  repository,
  tagName,
  channel,
  fetchImpl,
}) {
  if (!tagName || !/^[\w.-]+\/[\w.-]+$/u.test(repository ?? "")) {
    throw new Error("Could not verify an existing desktop version against a GitHub release tag");
  }
  if (releases.some((release) => release.tagName !== tagName)) {
    throw new Error("Existing desktop history refers to a different GitHub release tag");
  }

  // Only a release fetched independently from GitHub can account for an existing public
  // mirror. The Download Center token is used solely for the authenticated preflight.
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tagName)}`;
  const release = await readJSON(fetchImpl, url, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (
    release?.tag_name !== tagName ||
    release.draft !== false ||
    release.prerelease !== (channel === "beta") ||
    !Array.isArray(release.assets)
  ) {
    throw new Error("Invalid GitHub release metadata for the existing desktop version");
  }

  const localFiles = new Map(files.map((file) => [file.fileName, file]));
  const verified = new Set();
  for (const asset of release.assets) {
    const file = localFiles.get(asset?.name);
    if (!file) continue;
    if (asset.state !== "uploaded" || verified.has(asset.name)) {
      throw new Error(`Invalid GitHub asset metadata for ${asset.name}`);
    }
    file.sha256 ??= (await sha256File(file.path)).sha256;
    if (asset.digest !== `sha256:${file.sha256}`) {
      throw new Error(`GitHub asset SHA-256 does not match the local file: ${asset.name}`);
    }
    verified.add(asset.name);
  }
  const catalogFiles = releases.flatMap(({ assets }) => assets.map((asset) => asset?.fileName));
  if (!verified.size || [...visibleFiles, ...catalogFiles].some((name) => !verified.has(name))) {
    throw new Error("Could not verify all visible same-version desktop assets against GitHub");
  }
}

export async function preflightDesktopDownloads(options) {
  const { target, category, channel, version, token, fetchImpl } = options;
  const { app, origin, publicOrigin, publishOrigin } = target;
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    "Cache-Control": "no-store",
  };
  const catalogUrl = `${origin}/api/${app}/releases`;

  if (!publishOrigin) {
    const params = new URLSearchParams({ category, version, channel });
    const state = await readJSON(fetchImpl, `${origin}/api/publish/${app}/preflight?${params}`, {
      headers,
    });
    checkPublishState(state, options);
    const catalog = checkCatalog(await readJSON(fetchImpl, catalogUrl), catalogUrl, app, version);
    if (catalog.seen) throw new Error(`Staging desktop version ${version} is already visible`);
    return;
  }

  // The production service reads the public data through its internal downloads binding.
  // Send original filenames so that the service can encode the public HEAD paths once.
  const probes = new Set(options.probes);
  const result = await readJSON(
    fetchImpl,
    `${publishOrigin}/api/publish/${app}/desktop-preflight`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ version, channel, probes: [...probes] }),
    },
  );
  checkPublishState(result, options);
  const catalog = checkCatalog(result.catalog, catalogUrl, app, version);
  const legacy = checkCatalog(
    result.legacyCatalog,
    `${publicOrigin}/api/${app}/releases`,
    app,
    version,
  );
  checkLegacyUpdater(result.updater, version);
  const { visibleFiles } = result;
  if (
    !Array.isArray(visibleFiles) ||
    !visibleFiles.every((name) => probes.has(name)) ||
    new Set(visibleFiles).size !== visibleFiles.length
  ) {
    throw new Error("Invalid visible files in Download Center preflight response");
  }
  if (catalog.seen || legacy.seen || visibleFiles.length) {
    await verifyGitHubAssets({
      ...options,
      releases: [...catalog.releases, ...legacy.releases],
      visibleFiles,
    });
  }
}
