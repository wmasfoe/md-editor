import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateReleaseHistoryShrink,
  matchPlatform,
  transformGitHubReleases,
} from "./sync-r2-releases-manifest.mjs";

function desktopEntry(version, fileName = `Inkpoint_${version}_aarch64.dmg`) {
  return {
    version,
    tagName: `v${version}`,
    publishedAt: "2026-10-01T12:00:00Z",
    isLatest: false,
    isPrerelease: false,
    category: "desktop",
    releaseNotesUrl: `https://github.com/wmasfoe/md-editor/releases/tag/v${version}`,
    assets: [
      {
        platform: "macos-arm64",
        platformLabel: "macOS (Apple Silicon) · DMG",
        fileName,
        downloadUrl: `https://download.jiaqi.im/inkpoint/${version}/${fileName}`,
        sizeBytes: 30000000,
        formattedSize: "29 MB",
        isR2Cached: false,
      },
    ],
  };
}

function rawGitHubRelease(version, assetName = `Inkpoint_${version}_aarch64.dmg`) {
  return {
    tag_name: `v${version}`,
    published_at: "2026-10-17T09:51:15Z",
    prerelease: false,
    html_url: `https://github.com/wmasfoe/md-editor/releases/tag/v${version}`,
    assets: [{ name: assetName, size: 30961854 }],
  };
}

function iosReleaseEntry(version, publishedAt) {
  return {
    version,
    tagName: `ios-ipa-v${version}`,
    publishedAt,
    isLatest: false,
    isPrerelease: true,
    category: "ios",
    releaseNotesUrl: `https://github.com/wmasfoe/md-editor/releases/tag/ios-ipa-v${version}`,
    assets: [
      {
        platform: "ios",
        platformLabel: "iOS · 未签名 IPA（自签安装）",
        fileName: `Inkpoint-${version}-unsigned.ipa`,
        downloadUrl: `https://download.jiaqi.im/inkpoint/ios/${version}/Inkpoint-${version}-unsigned.ipa`,
        sizeBytes: 4300000,
        formattedSize: "4.1 MB",
        isR2Cached: true,
      },
    ],
  };
}

const windowsInstallerAsset = (version, arch) => ({
  name: `Inkpoint_${version}_${arch}-setup.exe`,
  size: 42,
});

function runSyncCliFixture(t, { snapshot, github, remote }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "inkpoint-release-history-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const releaseDir = path.join(cwd, "scripts", "release");
  fs.mkdirSync(releaseDir, { recursive: true });
  for (const file of ["sync-r2-releases-manifest.mjs", "windows-desktop-artifacts.mjs"]) {
    fs.copyFileSync(new URL(file, import.meta.url), path.join(releaseDir, file));
  }

  const snapshotPath = path.join(releaseDir, "fallback-releases.json");
  if (snapshot !== undefined) fs.writeFileSync(snapshotPath, snapshot);

  // Feed the actual CLI both upstream responses without credentials or network access.
  const fetchStub = `
    const responses = new Map(${JSON.stringify([
      ["https://api.github.com/repos/example/fixture/releases?per_page=100&page=1", github],
      ["https://downloads.example.invalid/api/inkpoint/releases", remote],
    ])});
    globalThis.fetch = async (url) => {
      if (!responses.has(url)) {
        console.error("Unexpected URL: " + url);
        process.exit(1);
      }
      const response = responses.get(url);
      return typeof response === "number"
        ? new Response(null, { status: response })
        : Response.json(response);
    };
  `;
  execFileSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(fetchStub)}`,
      path.join(releaseDir, "sync-r2-releases-manifest.mjs"),
    ],
    {
      cwd,
      env: {
        ...process.env,
        APP_NAME: "inkpoint",
        GITHUB_REPO: "example/fixture",
        GITHUB_TOKEN: "offline-fixture",
        DISTRIBUTION_URL: "https://downloads.example.invalid",
        UPLOAD_TO_R2: "false",
        ALLOW_RELEASE_HISTORY_SHRINK: "false",
      },
      stdio: "pipe",
    },
  );

  assert.equal(fs.existsSync(path.join(cwd, "infra")), false);
  return JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
}

describe("release history snapshot CLI", () => {
  it("keeps desktop and mobile history when both upstream sources are unavailable", (t) => {
    const desktop = desktopEntry("0.12.1");
    const ios = iosReleaseEntry("0.2.1", "2026-10-07T12:57:53Z");
    const result = runSyncCliFixture(t, {
      snapshot: JSON.stringify({ releases: [desktop, ios] }),
      github: 403,
      remote: 404,
    });

    assert.deepEqual(result.releases, [
      { ...desktop, isLatest: true },
      { ...ios, isLatest: true },
    ]);
  });

  it("merges the snapshot, live history and GitHub releases and writes back the result", (t) => {
    const cached = desktopEntry("0.12.1");
    const live = desktopEntry("0.12.0");
    const cachedIos = iosReleaseEntry("0.2.1", "2026-10-07T12:57:53Z");
    const liveIos = { ...cachedIos, publishedAt: "2026-10-08T12:57:53Z" };
    const result = runSyncCliFixture(t, {
      snapshot: JSON.stringify({ releases: [desktopEntry("0.13.0"), cached, cachedIos] }),
      github: [rawGitHubRelease("0.13.0", "Inkpoint_0.13.0_signed_aarch64.dmg")],
      remote: { releases: [desktopEntry("0.12.1", "remote.dmg"), live, liveIos] },
    });

    assert.equal(result.latestDesktopVersion, "0.13.0");
    assert.equal(result.releases[0].assets[0].fileName, "Inkpoint_0.13.0_signed_aarch64.dmg");
    assert.deepEqual(result.releases.slice(1), [cached, live, { ...liveIos, isLatest: true }]);
  });

  for (const [name, snapshot] of [
    ["missing", undefined],
    ["unreadable JSON", "{"],
  ]) {
    it(`rebuilds a ${name} snapshot from the live history`, (t) => {
      const live = desktopEntry("0.12.0");
      const result = runSyncCliFixture(t, {
        snapshot,
        github: 403,
        remote: { releases: [live] },
      });

      assert.deepEqual(result.releases, [{ ...live, isLatest: true }]);
    });
  }
});

describe("sync-r2-releases-manifest", () => {
  it("matches various platform file extensions accurately", () => {
    assert.equal(matchPlatform("Inkpoint_0.10.2_aarch64.dmg").platform, "macos-arm64");
    assert.equal(matchPlatform("Inkpoint_0.10.2_x64.dmg").platform, "macos-x64");
    assert.equal(matchPlatform("Inkpoint_0.10.2_x64-setup.exe").platform, "windows-x64");
    assert.equal(
      matchPlatform("Markdown.Editor_0.4.2-beta.sha89d3769_x64-setup.exe").platform,
      "windows-x64",
    );
    assert.equal(matchPlatform("Inkpoint_0.10.2_arm64-setup.exe").platform, "windows-arm64");
    assert.equal(matchPlatform("Inkpoint_0.10.2-beta.arm64_x64-setup.exe").platform, "windows-x64");
    assert.equal(matchPlatform("Inkpoint_0.10.2_x64_arm64-setup.exe").platform, "other");
    assert.equal(matchPlatform("Inkpoint_0.10.2_arm64-setup.exe.sig").platform, "updater");
    assert.equal(matchPlatform("inkpoint_0.10.2_amd64.AppImage").platform, "linux-appimage");
    assert.equal(matchPlatform("inkpoint_0.10.2_amd64.deb").platform, "linux-deb");
    assert.equal(matchPlatform("Inkpoint_0.1.0.apk").platform, "android");
    assert.equal(matchPlatform("Inkpoint-0.2.1-unsigned.ipa").platform, "ios");
    assert.equal(matchPlatform("Inkpoint.app.tar.gz.sig").platform, "updater");
    assert.equal(matchPlatform("unknown.txt").platform, "other");
  });

  it("lists only the Windows installers attached to each release", () => {
    const releases = transformGitHubReleases(
      [
        {
          tag_name: "v0.10.1",
          published_at: "2026-09-14T12:00:00Z",
          assets: [windowsInstallerAsset("0.10.1", "x64")],
        },
        {
          tag_name: "v0.10.2",
          published_at: "2026-09-15T12:00:00Z",
          assets: [
            windowsInstallerAsset("0.10.2", "arm64"),
            windowsInstallerAsset("0.10.2", "x64"),
          ],
        },
      ],
      "inkpoint",
      "https://downloads.example.invalid",
    ).releases;
    const dual = releases.find(({ version }) => version === "0.10.2");
    const historical = releases.find(({ version }) => version === "0.10.1");
    assert.deepEqual(
      dual.assets.map(({ platform }) => platform),
      ["windows-arm64", "windows-x64"],
    );
    assert.equal(
      dual.assets[0].downloadUrl,
      "https://downloads.example.invalid/inkpoint/0.10.2/Inkpoint_0.10.2_arm64-setup.exe",
    );
    assert.deepEqual(
      historical.assets.map(({ platform }) => platform),
      ["windows-x64"],
    );
  });

  it("transforms raw GitHub releases into ReleasesManifest schema", () => {
    const rawMock = [
      {
        tag_name: "v0.10.2",
        published_at: "2026-09-15T12:00:00Z",
        prerelease: false,
        html_url: "https://github.com/wmasfoe/md-editor/releases/tag/v0.10.2",
        assets: [
          {
            name: "Inkpoint_0.10.2_aarch64.dmg",
            size: 10485760,
          },
          {
            name: "Inkpoint_0.10.2_x64-setup.exe",
            size: 20971520,
          },
        ],
      },
      {
        tag_name: "android-v0.1.0",
        published_at: "2026-09-14T12:00:00Z",
        prerelease: false,
        html_url: "https://github.com/wmasfoe/md-editor/releases/tag/android-v0.1.0",
        assets: [
          {
            name: "Inkpoint_0.1.0.apk",
            size: 45000000,
          },
        ],
      },
    ];

    const manifest = transformGitHubReleases(rawMock, "inkpoint", "https://download.jiaqi.im");

    assert.equal(manifest.app, "inkpoint");
    assert.equal(manifest.total, 2);
    assert.equal(manifest.latestDesktopVersion, "0.10.2");
    assert.equal(manifest.latestAndroidVersion, "0.1.0");
    assert.equal(manifest.releases.length, 2);

    const desktop = manifest.releases[0];
    assert.equal(desktop.version, "0.10.2");
    assert.equal(desktop.category, "desktop");
    assert.equal(desktop.isLatest, true);
    assert.equal(desktop.assets.length, 2);
    assert.equal(desktop.assets[0].platform, "macos-arm64");

    const android = manifest.releases[1];
    assert.equal(android.version, "0.1.0");
    assert.equal(android.category, "android");
    assert.equal(android.assets[0].platform, "android");
  });
});

describe("已发布的移动端历史条目", () => {
  const desktopRaw = [
    {
      tag_name: "v0.13.0",
      published_at: "2026-09-20T12:00:00Z",
      prerelease: false,
      html_url: "https://github.com/wmasfoe/md-editor/releases/tag/v0.13.0",
      assets: [{ name: "Inkpoint_0.13.0_aarch64.dmg", size: 10000000 }],
    },
  ];

  it("maps .apk and .ipa artifacts to their own platforms", () => {
    assert.equal(matchPlatform("Inkpoint_0.1.0.apk").platform, "android");
    const ipa = matchPlatform("Inkpoint-0.2.1-unsigned.ipa");
    assert.equal(ipa.platform, "ios");
    assert.match(ipa.platformLabel, /未签名 IPA/);
  });

  it("carries Android and iOS entries from the live manifest over unchanged", () => {
    const manifest = transformGitHubReleases(desktopRaw, "inkpoint", "https://download.jiaqi.im", {
      existingReleases: [
        iosReleaseEntry("0.2.1", "2026-10-07T12:57:53Z"),
        {
          ...iosReleaseEntry("0.2.1", "2026-10-07T12:57:53Z"),
          version: "0.2.1",
          tagName: "android-v0.2.1",
          category: "android",
          assets: [
            {
              platform: "android",
              platformLabel: "Android · APK",
              fileName: "Inkpoint_0.2.1.apk",
              downloadUrl: "https://download.jiaqi.im/inkpoint/android/0.2.1/Inkpoint_0.2.1.apk",
              sizeBytes: 45000000,
              formattedSize: "43 MB",
              isR2Cached: true,
            },
          ],
        },
      ],
    });

    assert.equal(manifest.latestAndroidVersion, "0.2.1");
    assert.equal(manifest.latestIosVersion, "0.2.1");
    assert.equal(manifest.latestReleases.ios.fileName, "Inkpoint-0.2.1-unsigned.ipa");
    assert.equal(manifest.releases.filter((r) => r.category === "android").length, 1);
    assert.equal(manifest.releases.filter((r) => r.category === "ios").length, 1);
    // 移动端条目不影响桌面端 Latest 判定
    assert.equal(manifest.latestDesktopVersion, "0.13.0");
  });

  it("no longer invents mobile entries when the live manifest has none", () => {
    const manifest = transformGitHubReleases(desktopRaw, "inkpoint", "https://download.jiaqi.im");

    assert.equal(manifest.latestIosVersion, "");
    assert.equal(manifest.releases.length, 1);
    assert.equal(
      manifest.releases.some((r) => r.category === "android" || r.category === "ios"),
      false,
    );
  });
});

describe("matchPlatform linux arch labels", () => {
  it("labels aarch64 artifacts as ARM64 (aarch64 contains no arm64 substring)", () => {
    assert.equal(
      matchPlatform("Inkpoint_0.12.1_aarch64.AppImage").platformLabel,
      "Linux (ARM64) · AppImage",
    );
    assert.equal(matchPlatform("Inkpoint_0.12.1_arm64.deb").platformLabel, "Linux (ARM64) · DEB");
    assert.equal(
      matchPlatform("Inkpoint_0.12.1_amd64.AppImage").platformLabel,
      "Linux (x86_64) · AppImage",
    );
    assert.equal(matchPlatform("Inkpoint_0.12.1_amd64.deb").platformLabel, "Linux (x86_64) · DEB");
  });
});

describe("历史桌面端版本保留（回归：发布时 GitHub 403 曾清空下载中心）", () => {
  it("GitHub 返回 0 条时仍保留线上/fallback 的桌面端历史", () => {
    const existing = [
      desktopEntry("0.13.0"),
      desktopEntry("0.12.1"),
      desktopEntry("0.12.0"),
      {
        version: "0.2.1",
        tagName: "android-v0.2.1",
        publishedAt: "2026-10-01T00:00:00Z",
        isLatest: true,
        isPrerelease: true,
        category: "android",
        releaseNotesUrl: "https://github.com/wmasfoe/md-editor/releases/tag/android-v0.2.1",
        assets: [
          {
            platform: "android",
            platformLabel: "Android · APK (Beta)",
            fileName: "Inkpoint_0.2.1.apk",
            downloadUrl: "https://download.jiaqi.im/inkpoint/android/0.2.1/Inkpoint_0.2.1.apk",
            sizeBytes: 45000000,
            formattedSize: "43 MB",
            isR2Cached: true,
          },
        ],
      },
    ];

    const manifest = transformGitHubReleases([], "inkpoint", "https://download.jiaqi.im", {
      existingReleases: existing,
    });

    const desktop = manifest.releases.filter((r) => r.category === "desktop");
    assert.deepEqual(
      desktop.map((r) => r.version),
      ["0.13.0", "0.12.1", "0.12.0"],
    );
    assert.equal(desktop[0].isLatest, true);
    assert.equal(desktop[1].isLatest, false);
    assert.equal(manifest.latestDesktopVersion, "0.13.0");
    // 移动端历史同样不得丢
    assert.equal(manifest.latestAndroidVersion, "0.2.1");
  });

  it("同一版本以 GitHub 的新数据为准，且不产生重复条目", () => {
    const manifest = transformGitHubReleases(
      [rawGitHubRelease("0.13.1", "Inkpoint_0.13.1_aarch64-fresh.dmg")],
      "inkpoint",
      "https://download.jiaqi.im",
      {
        existingReleases: [
          desktopEntry("0.13.1", "Inkpoint_0.13.1_stale.dmg"),
          desktopEntry("0.13.0"),
        ],
      },
    );

    const desktop = manifest.releases.filter((r) => r.category === "desktop");
    assert.deepEqual(
      desktop.map((r) => r.version),
      ["0.13.1", "0.13.0"],
    );
    assert.equal(desktop[0].assets[0].fileName, "Inkpoint_0.13.1_aarch64-fresh.dmg");
    assert.equal(desktop[0].isLatest, true);
  });
});

describe("evaluateReleaseHistoryShrink", () => {
  const baseline = [desktopEntry("0.13.0"), desktopEntry("0.12.1")];
  const android = {
    version: "0.2.1",
    category: "android",
    assets: [],
  };

  it("放行历史增长与持平", () => {
    const grown = evaluateReleaseHistoryShrink({
      baselineReleases: baseline,
      nextManifest: { releases: [desktopEntry("0.13.1"), ...baseline, android] },
    });
    assert.equal(grown.ok, true);
    assert.equal(grown.next.desktop, 3);

    const equal = evaluateReleaseHistoryShrink({
      baselineReleases: baseline,
      nextManifest: { releases: baseline },
    });
    assert.equal(equal.ok, true);
    assert.equal(equal.shrinkages.length, 0);
  });

  it("拦截桌面端历史收缩（本次线上事故形态）", () => {
    const guarded = evaluateReleaseHistoryShrink({
      baselineReleases: baseline,
      nextManifest: { releases: [android] },
    });
    assert.equal(guarded.ok, false);
    assert.deepEqual(
      guarded.shrinkages.map((s) => `${s.group} ${s.from}->${s.to}`),
      ["desktop 2->0"],
    );
  });

  it("拦截移动端历史收缩", () => {
    const guarded = evaluateReleaseHistoryShrink({
      baselineReleases: [android, { ...android, version: "0.2.0" }],
      nextManifest: { releases: [desktopEntry("0.13.1")] },
    });
    assert.equal(guarded.ok, false);
    assert.deepEqual(
      guarded.shrinkages.map((s) => s.group),
      ["mobile"],
    );
  });

  it("基线按去重版本计数：线上清单与仓库 fallback 重叠不产生误报", () => {
    const guarded = evaluateReleaseHistoryShrink({
      baselineReleases: [...baseline, ...baseline],
      nextManifest: { releases: baseline },
    });
    assert.equal(guarded.ok, true);
    assert.equal(guarded.baseline.desktop, 2);
  });

  it("基线中的非版本号脏条目不计入历史（清洗脏数据不算收缩）", () => {
    const junk = { version: "utools-v0.1.1", category: "desktop", assets: [] };
    const guarded = evaluateReleaseHistoryShrink({
      baselineReleases: [...baseline, junk],
      nextManifest: { releases: baseline },
    });
    assert.equal(guarded.ok, true);
    assert.equal(guarded.baseline.desktop, 2);
  });

  it("显式 allowShrink 放行主动下架", () => {
    const guarded = evaluateReleaseHistoryShrink({
      baselineReleases: baseline,
      nextManifest: { releases: [] },
      allowShrink: true,
    });
    assert.equal(guarded.ok, true);
    assert.equal(guarded.allowShrink, true);
  });
});
