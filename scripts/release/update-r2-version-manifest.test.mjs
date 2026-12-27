import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mergeVersionManifest } from "./update-r2-version-manifest.mjs";

describe("mergeVersionManifest", () => {
  it("preserves android and ios when merging desktop", () => {
    const existing = {
      app: "inkpoint",
      updatedAt: "2026-09-16T10:00:00Z",
      android: {
        version: "0.1.0",
        apk: {
          version: "0.1.0",
          fileName: "Inkpoint_0.1.0.apk",
          downloadUrl: "https://download.jiaqi.im/inkpoint/android/latest",
        },
      },
      ios: {
        version: "0.1.0",
        testFlightUrl: "https://testflight.apple.com/placeholder",
      },
    };

    const desktopData = {
      desktop: {
        version: "0.10.2",
        releaseNotesUrl: "https://github.com/wmasfoe/md-editor/releases/tag/v0.10.2",
        assets: {
          macos_arm64: {
            version: "0.10.2",
            fileName: "Inkpoint_0.10.2_aarch64.dmg",
            downloadUrl: "https://download.jiaqi.im/inkpoint/desktop/macos/latest",
          },
        },
      },
    };

    const merged = mergeVersionManifest(existing, desktopData);
    assert.equal(merged.app, "inkpoint");
    assert.ok(merged.updatedAt);
    assert.equal(merged.android.version, "0.1.0");
    assert.equal(merged.ios.version, "0.1.0");
    assert.equal(merged.desktop.version, "0.10.2");
    assert.equal(
      merged.desktop.assets.macos_arm64.downloadUrl,
      "https://download.jiaqi.im/inkpoint/desktop/macos/latest",
    );
  });

  it("keeps the published mobile nodes when only desktop data is merged", () => {
    const existing = {
      app: "inkpoint",
      updatedAt: "2026-09-16T10:00:00Z",
      desktop: { version: "0.10.2", assets: {} },
      android: { version: "0.2.1" },
      ios: { version: "0.2.1" },
    };

    const merged = mergeVersionManifest(existing, {
      desktop: { version: "0.10.3", assets: {} },
    });
    assert.equal(merged.desktop.version, "0.10.3");
    assert.equal(merged.android.version, "0.2.1");
    assert.equal(merged.ios.version, "0.2.1");
  });
});

describe("runCli desktop arch slots", () => {
  it("assigns Linux and Windows x64 and ARM64 slots independently based on actual files", async (t) => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { runCli } = await import("./update-r2-version-manifest.mjs");

    const dir = mkdtempSync(join(tmpdir(), "inkpoint-artifacts-"));
    const outDir = mkdtempSync(join(tmpdir(), "inkpoint-manifest-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    t.after(() => rmSync(outDir, { recursive: true, force: true }));
    // ARM 构建刻意先写入，旧代码按 readdir 首个命中会把 ARM 包塞进 x64 槽位。
    const files = [
      "Inkpoint_0.12.1_aarch64.AppImage",
      "Inkpoint_0.12.1_arm64.deb",
      "Inkpoint_0.12.1_amd64.AppImage",
      "Inkpoint_0.12.1_amd64.deb",
      "Inkpoint_0.12.1_aarch64.dmg",
    ];
    for (const name of files) {
      writeFileSync(join(dir, name), `fake-${name}`);
    }
    const x64 = "Inkpoint_0.12.1_x64-setup.exe";
    const arm64 = "Inkpoint_0.12.1_arm64-setup.exe";
    writeFileSync(join(dir, "Inkpoint_0.12.0_arm64-setup.exe"), "old arm64 payload");
    writeFileSync(join(dir, "Inkpoint_0.12.1_x64_arm64-setup.exe"), "misleading name");
    const armDir = join(dir, "00-arm64-first");
    mkdirSync(armDir);
    writeFileSync(join(armDir, arm64), "arm64 bytes");
    writeFileSync(join(dir, x64), "x64 bytes");

    const savedEnv = { ...process.env };
    process.env.RELEASE_VERSION = "0.12.1";
    process.env.RELEASE_PLATFORM = "desktop";
    process.env.ARTIFACTS_DIR = dir;
    process.env.OUTPUT_PATH = join(outDir, "version.json");
    // 指向关闭端口，使远端清单拉取快速失败，走本地基线。
    process.env.DISTRIBUTION_URL = "http://127.0.0.1:9";
    process.env.APP_NAME = "inkpoint";
    t.after(() => {
      process.env = savedEnv;
    });
    const readAssets = async () => {
      await runCli();
      return JSON.parse(readFileSync(join(outDir, "version.json"), "utf8")).desktop.assets;
    };
    const assets = await readAssets();
    assert.equal(assets.linux_appimage.fileName, "Inkpoint_0.12.1_amd64.AppImage");
    assert.equal(assets.linux_appimage_arm64.fileName, "Inkpoint_0.12.1_aarch64.AppImage");
    assert.equal(assets.linux_deb.fileName, "Inkpoint_0.12.1_amd64.deb");
    assert.equal(assets.linux_deb_arm64.fileName, "Inkpoint_0.12.1_arm64.deb");
    assert.equal(
      assets.linux_appimage_arm64.downloadUrl,
      "http://127.0.0.1:9/inkpoint/desktop/linux-arm64/latest",
    );
    assert.equal(
      assets.linux_deb_arm64.downloadUrl,
      "http://127.0.0.1:9/inkpoint/desktop/linux-deb-arm64/latest",
    );

    for (const [slot, fileName, slug, content] of [
      ["windows_x64", x64, "windows", "x64 bytes"],
      ["windows_arm64", arm64, "windows-arm64", "arm64 bytes"],
    ]) {
      assert.deepEqual(assets[slot], {
        version: "0.12.1",
        fileName,
        downloadUrl: `http://127.0.0.1:9/inkpoint/desktop/${slug}/latest`,
        sizeBytes: Buffer.byteLength(content),
        sha256: createHash("sha256").update(content).digest("hex"),
      });
    }

    rmSync(join(armDir, arm64));
    const legacy = await readAssets();
    assert.deepEqual(legacy.windows_x64, assets.windows_x64);
    assert.equal(legacy.windows_arm64, undefined);
    rmSync(join(dir, x64));
    assert.equal((await readAssets()).windows_x64, undefined);
  });
});
