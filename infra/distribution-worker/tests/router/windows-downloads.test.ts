import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearReleaseCache } from "../../src/distribution/github-releases.ts";
import { handleRequest } from "../../src/router.ts";
import type { AppVersionManifest, ReleasesManifest } from "../../src/types.ts";

const version = "9.7.4";
const olderVersion = "9.7.3";
const x64 = `Inkpoint_${version}_x64-setup.exe`;
const arm64 = `Inkpoint_${version}_arm64-setup.exe`;
const olderArm64 = `Inkpoint_${olderVersion}_arm64-setup.exe`;
const origin = "https://download.example.test";

function artifact(fileName: string, assetVersion = version) {
  return { version: assetVersion, fileName, downloadUrl: "https://other.example/unused" };
}

function githubAsset(name: string) {
  return { name, browser_download_url: `https://github.example/${name}`, size: 10 };
}

function storage(windowsArm64?: ReturnType<typeof artifact>, files = [x64, arm64]) {
  const contents = new Map([
    ...files.map((fileName) => [`inkpoint/desktop/${version}/${fileName}`, fileName] as const),
    [`inkpoint/desktop/${olderVersion}/${olderArm64}`, olderArm64],
    ["inkpoint/desktop/windows-arm64/latest.exe", x64],
    ["inkpoint/desktop/latest.exe", x64],
    ["inkpoint/desktop/win-arm64/latest.exe", x64],
  ]);
  const manifest = JSON.stringify({
    app: "inkpoint",
    desktop: { version, assets: { windows_x64: artifact(x64), windows_arm64: windowsArm64 } },
  });
  const bucket = {
    get: vi.fn(async (key: string) => {
      const content = key === "inkpoint/version.json" ? manifest : contents.get(key);
      if (content === undefined) return null;
      return {
        body: new Response(content).body,
        text: async () => content,
        httpEtag: '"fixture"',
        writeHttpMetadata() {},
      };
    }),
    head: vi.fn(async (key: string) => (contents.has(key) ? { size: 10 } : null)),
  };
  return { bucket, env: { RELEASE_BUCKET: bucket as unknown as R2Bucket } };
}

describe("Windows architecture download routes", () => {
  beforeEach(() => {
    clearReleaseCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["windows-arm64", "win-arm64", "windows-aarch64", "win-aarch64"])(
    "serves the current ARM64 installer for %s independently of old alias objects",
    async (platform) => {
      const { env } = storage(artifact(arm64));
      const response = await handleRequest(
        new Request(`${origin}/inkpoint/desktop/${platform}/latest`),
        env,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toBe(`attachment; filename="${arm64}"`);
      expect(await response.text()).toBe(arm64);
    },
  );

  it.each([
    ["missing slot", undefined],
    ["older slot", artifact(olderArm64, olderVersion)],
    ["older filename", artifact(olderArm64)],
    ["wrong architecture", artifact(x64)],
    ["missing file", artifact(arm64)],
  ])("returns 404 with a %s and keeps x64 and explicit history working", async (_, slot) => {
    const { env, bucket } = storage(slot, [x64]);
    const response = await handleRequest(
      new Request(`${origin}/desktop/windows-arm64/latest`),
      env,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ platform: "windows-arm64" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(bucket.get.mock.calls.flat()).not.toContain("inkpoint/desktop/windows-arm64/latest.exe");
    expect(fetch).not.toHaveBeenCalled();

    const x64Response = await handleRequest(new Request(`${origin}/desktop/windows/latest`), env);
    expect(await x64Response.text()).toBe(x64);
    expect(x64Response.headers.get("Content-Disposition")).toBe(`attachment; filename="${x64}"`);

    const history = await handleRequest(
      new Request(`${origin}/inkpoint/desktop/${olderVersion}/${olderArm64}`),
      env,
    );
    expect(await history.text()).toBe(olderArm64);
  });

  it("blocks a directly requested legacy ARM64 alias object when its current slot is missing", async () => {
    const { env, bucket } = storage(undefined, [x64]);
    const response = await handleRequest(
      new Request(`${origin}/inkpoint/desktop/windows-arm64/latest.exe`),
      env,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ platform: "windows-arm64" });
    expect(bucket.get.mock.calls.flat()).not.toContain("inkpoint/desktop/windows-arm64/latest.exe");
  });

  it("does not let an existing cache entry for ARM64 latest return an x64 response", async () => {
    const { env } = storage(artifact(arm64));
    const match = vi.fn(async () => new Response(x64));
    vi.stubGlobal("caches", { default: { match } });
    const response = await handleRequest(
      new Request(`${origin}/inkpoint/desktop/windows-arm64/latest`),
      env,
    );
    expect(await response.text()).toBe(arm64);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(match).not.toHaveBeenCalled();
  });

  it("returns 503 for missing R2 and GitHub metadata without guessing an installer URL", async () => {
    const response = await handleRequest(new Request(`${origin}/desktop/windows-arm64/latest`), {});
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(([input]) => String(input))
        .every((url) => url.startsWith("https://api.github.com/")),
    ).toBe(true);
  });

  it.each([true, false])(
    "exposes the ARM64 manifest slot only when its versioned object exists (%s)",
    async (available) => {
      const { env } = storage(artifact(arm64), available ? [x64, arm64] : [x64]);
      const response = await handleRequest(new Request(`${origin}/api/inkpoint/version.json`), env);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as AppVersionManifest;
      expect(payload.desktop?.assets.windows_x64).toEqual(artifact(x64));
      expect(payload.desktop?.assets.windows_arm64).toEqual(
        available ? artifact(arm64) : undefined,
      );

      const releasesResponse = await handleRequest(
        new Request(`${origin}/api/inkpoint/desktop/releases`),
        env,
      );
      const releases = (await releasesResponse.json()) as ReleasesManifest;
      const installer = releases.releases
        .find((release) => release.version === version)
        ?.assets.find((asset) => asset.platform === "windows-arm64");
      expect(installer?.downloadUrl).toBe(
        available ? `${origin}/inkpoint/desktop/${version}/${arm64}` : undefined,
      );
    },
  );

  it.each([true, false])(
    "uses GitHub's current release asset list without R2 (%s)",
    async (includeArm64) => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith("https://api.github.com/")) {
          return Response.json({
            tag_name: `v${version}`,
            assets: [
              githubAsset(olderArm64),
              githubAsset(x64),
              ...(includeArm64 ? [githubAsset(arm64)] : []),
            ],
          });
        }
        return new Response(arm64);
      });
      vi.stubGlobal("fetch", fetchMock);
      const response = await handleRequest(
        new Request(`${origin}/desktop/windows-arm64/latest`),
        {},
      );
      expect(response.status).toBe(includeArm64 ? 200 : 404);
      expect(response.headers.get("Content-Disposition")).toBe(
        includeArm64 ? `attachment; filename="${arm64}"` : null,
      );
      const body = includeArm64
        ? await response.text()
        : ((await response.json()) as { platform: string }).platform;
      expect(body).toBe(includeArm64 ? arm64 : "windows-arm64");
      expect(fetchMock).toHaveBeenCalledTimes(includeArm64 ? 2 : 1);
    },
  );

  it("does not reuse a cached GitHub ARM64 installer when current release metadata is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          tag_name: `v${version}`,
          assets: [githubAsset(arm64)],
        }),
      ),
    );
    const manifestRequest = new Request(`${origin}/api/inkpoint/version.json`);
    const current = (await (await handleRequest(manifestRequest, {})).json()) as AppVersionManifest;
    expect(current.desktop?.assets.windows_arm64?.fileName).toBe(arm64);
    const unavailable = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", unavailable);

    const latest = await handleRequest(new Request(`${origin}/desktop/windows-arm64/latest`), {});
    expect(latest.status).toBe(503);
    const stale = (await (await handleRequest(manifestRequest, {})).json()) as AppVersionManifest;
    expect(stale.desktop?.assets.windows_arm64).toBeUndefined();
    expect(unavailable.mock.calls).toHaveLength(4);
  });

  it.each(["", ".sig"])(
    "serves encoded build metadata in the versioned installer%s route",
    async (suffix) => {
      const buildVersion = "9.7.4+fixture.1";
      const fileName = `Inkpoint_${buildVersion}_arm64-setup.exe${suffix}`;
      const key = `inkpoint/desktop/${buildVersion}/${fileName}`;
      const bucket = {
        get: vi.fn(async (candidate: string) =>
          candidate === key
            ? {
                body: new Response(fileName).body,
                httpEtag: '"fixture"',
                writeHttpMetadata() {},
              }
            : null,
        ),
      };
      const response = await handleRequest(
        new Request(
          `${origin}/inkpoint/desktop/${encodeURIComponent(buildVersion)}/${encodeURIComponent(fileName)}`,
        ),
        { RELEASE_BUCKET: bucket as unknown as R2Bucket },
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(fileName);
    },
  );
});
