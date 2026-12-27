import {
  fetchLatestRelease,
  findWindowsArm64ReleaseAsset,
} from "../../distribution/github-releases.ts";
import {
  proxyGitHubAsset,
  serveFirstR2BucketObject,
  serveR2BucketObject,
} from "../../distribution/object-responses.ts";
import {
  getMimeType,
  isStableDesktopVersion,
  matchDesktopAsset,
  selectWindowsSetup,
} from "../../distribution/platform-assets.ts";
import type { AppVersionManifest } from "../../types.ts";
import type { RouterContext } from "../context.ts";

function arm64Unavailable(status: 404 | 503): Response {
  return Response.json(
    {
      error:
        status === 404
          ? "Windows ARM64 installer unavailable for the current release"
          : "Windows ARM64 release metadata temporarily unavailable",
      platform: "windows-arm64",
    },
    { status, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } },
  );
}

export async function serveLatestWindowsInstaller(
  { env, request, githubRepo, trackDownload }: RouterContext,
  app: string,
  arch: "x64" | "arm64",
): Promise<Response> {
  const isArm64 = arch === "arm64";
  const contentType = getMimeType("setup.exe");
  const bucket = env.RELEASE_BUCKET;

  if (bucket) {
    let desktop: AppVersionManifest["desktop"];
    try {
      const manifest = await bucket.get(`${app}/version.json`);
      if (manifest) {
        desktop = (JSON.parse(await manifest.text()) as AppVersionManifest | null)?.desktop;
        if (
          isArm64 &&
          (!isStableDesktopVersion(desktop?.version) ||
            !desktop?.assets ||
            typeof desktop.assets !== "object" ||
            Array.isArray(desktop.assets))
        ) {
          return arm64Unavailable(503);
        }
        const asset = selectWindowsSetup(desktop, arch);
        if (asset) {
          const response = await serveR2BucketObject(
            bucket,
            `${app}/desktop/${asset.version}/${asset.fileName}`,
            request,
            {
              customFileName: asset.fileName,
              contentType,
              isImmutable: false,
            },
          );
          if (response) {
            if (response.ok) trackDownload(app, asset.version, asset.fileName);
            if (isArm64) response.headers.set("Cache-Control", "no-store");
            return response;
          }
        }
        // R2 names the current stable release. An older release cannot fill a missing ARM64 slot.
        if (isArm64) return arm64Unavailable(404);
      }
    } catch {
      if (isArm64) return arm64Unavailable(503);
      // Historically published x64 aliases are available independently of version.json.
    }

    if (!isArm64) {
      const hit = await serveFirstR2BucketObject(
        bucket,
        [`${app}/desktop/windows/latest.exe`, `${app}/desktop/latest.exe`],
        request,
        {
          customFileName: `${app}-windows-latest.exe`,
          contentType,
          isImmutable: false,
        },
      );
      if (hit) {
        const asset = selectWindowsSetup(desktop, arch);
        if (hit.response.ok && asset) trackDownload(app, asset.version, asset.fileName);
        return hit.response;
      }
    }
  }

  try {
    const release = await fetchLatestRelease(githubRepo, env);
    if (release) {
      const version = release.tag_name.replace(/^(?:desktop-)?v/, "");
      if (
        isArm64 &&
        (release.stale ||
          release.prerelease ||
          !isStableDesktopVersion(version) ||
          !Array.isArray(release.assets))
      ) {
        return arm64Unavailable(503);
      }
      const matched = isArm64
        ? findWindowsArm64ReleaseAsset(release)
        : matchDesktopAsset(release.assets ?? [], "windows-x64");
      if (matched) {
        const url = "browser_download_url" in matched ? matched.browser_download_url : matched.url;
        const response = await proxyGitHubAsset(url, request, matched.name);
        if (response.ok) trackDownload(app, version, matched.name);
        if (isArm64) {
          if (response.status === 404) return arm64Unavailable(404);
          response.headers.set("Cache-Control", "no-store");
        }
        return response;
      }
      if (isArm64) return arm64Unavailable(404);
      return Response.json(
        { error: "Windows x64 installer unavailable for the current release" },
        { status: 404 },
      );
    }

    if (isArm64) return arm64Unavailable(503);
    const fileName = "Inkpoint_x64-setup.exe";
    return await proxyGitHubAsset(
      `https://github.com/${githubRepo}/releases/latest/download/${fileName}`,
      request,
      fileName,
    );
  } catch {
    if (isArm64) return arm64Unavailable(503);
    return Response.json({ error: "Windows x64 release temporarily unavailable" }, { status: 503 });
  }
}
