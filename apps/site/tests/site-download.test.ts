import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDownloadCatalog } from "../lib/downloads";
import { parseWindowsReleaseDownloads } from "../lib/windows-downloads";
import { getSiteDownloadCopy, resolveSiteDownloadLocale } from "../app/site-download/copy";
import {
  detectDownloadDesktop,
  getArchitectureOptions,
  getPlatformArchitecture,
  parseHighEntropyArchitecture,
} from "../app/site-download/logic";

describe("site-download copy", () => {
  it.each([
    [" zh-CN ", "zh"],
    ["zh-Hant", "zh"],
    [" en-US ", "en"],
    ["ja", "en"],
    ["", "en"],
  ] as const)("uses the appropriate copy for %s", (locale, expected) => {
    expect(resolveSiteDownloadLocale(locale)).toBe(expected);
  });

  it("gives each desktop architecture its device and technical name", () => {
    const en = getSiteDownloadCopy("en");
    expect(en.architecture.x64).toEqual({ device: "Intel / AMD computers", name: "x64" });
    expect(en.architecture.amd64).toEqual({ device: "Intel / AMD computers", name: "x86_64" });
    expect(en.architecture.arm64).toEqual({ device: "ARM computers", name: "ARM64" });
    expect(en.macCompatibility).toContain("Intel Mac");
    expect(getSiteDownloadCopy("zh").architecture.arm64.device).toBe("ARM 电脑");
  });
});

describe("site-download platform and architecture detection", () => {
  it.each([
    [{ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, "windows"],
    [{ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }, "linux"],
    [{ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)", platformHint: "Linux" }, null],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }, "macos"],
    [{ userAgent: "", platformHint: "macOS" }, "macos"],
    [{ userAgent: "", platformHint: "Chrome OS" }, null],
    [{ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile" }, null],
    [{ userAgent: "Mozilla/5.0 (Linux; Android 14)", platformHint: "Linux" }, null],
    [{ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" }, null],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 }, null],
    [{ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Mobile Safari" }, null],
    [{ userAgent: "Mozilla/5.0 (Windows Phone 10.0)" }, null],
    [{ userAgent: "", platformHint: "Android" }, null],
    [{ userAgent: "", platformHint: "iOS" }, null],
    [{ userAgent: "curl/8.7.1" }, null],
    [{ userAgent: "", platformHint: "Unknown" }, null],
  ] as const)("recognizes only desktop devices from %o", (device, expected) => {
    expect(detectDownloadDesktop(device)).toBe(expected);
  });

  it("only trusts 64-bit architecture hints", () => {
    expect(parseHighEntropyArchitecture({ architecture: "arm", bitness: "64" })).toBe("arm64");
    expect(parseHighEntropyArchitecture({ architecture: "x86", bitness: "64" })).toBe("x64");
    expect(parseHighEntropyArchitecture({ architecture: "arm", bitness: "32" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ architecture: "x86", bitness: "32" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ architecture: "arm" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ bitness: "64" })).toBe("unknown");
    expect(parseHighEntropyArchitecture(null)).toBe("unknown");
  });

  it("maps the detected architecture to the architecture names used by each OS", () => {
    expect(getPlatformArchitecture("macos", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("macos", "x64")).toBe("x64");
    expect(getPlatformArchitecture("linux", "x64")).toBe("amd64");
    expect(getPlatformArchitecture("linux", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("windows", "x64")).toBe("x64");
    expect(getPlatformArchitecture("windows", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("macos", "unknown")).toBeNull();
  });
});

describe("site-download real catalog options", () => {
  const version = "0.32.3";
  const x64 = { version, fileName: `Inkpoint_${version}_x64-setup.exe` };
  const arm64 = { version, fileName: `Inkpoint_${version}_arm64-setup.exe` };
  const windowsAssets = parseWindowsReleaseDownloads({
    app: "inkpoint",
    desktop: { version, assets: { windows_x64: x64, windows_arm64: arm64 } },
  });
  const catalog = buildDownloadCatalog(version, "en", undefined, windowsAssets);
  const base = `https://download.jiaqi.im/inkpoint/desktop/${version}`;

  it("lists only the real macOS Apple Silicon build", () => {
    const options = getArchitectureOptions(catalog.macos, "macos");
    expect(options.map((option) => option.id)).toEqual(["arm64"]);
    expect(options[0]?.asset.href).toBe(`${base}/Inkpoint_${version}_aarch64.dmg`);
  });

  it("lists both Linux AppImages directly", () => {
    expect(
      getArchitectureOptions(catalog.linux, "linux").map((option) => option.asset.href),
    ).toEqual([
      `${base}/Inkpoint_${version}_amd64.AppImage`,
      `${base}/Inkpoint_${version}_aarch64.AppImage`,
    ]);
  });

  it("exposes Windows ARM64 only when the verified manifest includes it", () => {
    const windows = getArchitectureOptions(catalog.windows, "windows");
    expect(windows.map((option) => option.asset.href)).toEqual([
      `${base}/${x64.fileName}`,
      `${base}/${arm64.fileName}`,
    ]);

    const x64Only = buildDownloadCatalog(version, "en", undefined, { x64 });
    expect(getArchitectureOptions(x64Only.windows, "windows").map((option) => option.id)).toEqual([
      "x64",
    ]);

    const fallback = buildDownloadCatalog(version, "en");
    const [gateway] = getArchitectureOptions(fallback.windows, "windows");
    expect(gateway?.asset.fileName).toBeUndefined();
    expect(gateway?.asset.href).toBe("https://download.jiaqi.im/inkpoint/desktop/windows/latest");
  });

  it("does not mistake release-list fallbacks for actual builds", () => {
    const fallback = buildDownloadCatalog();
    expect(getArchitectureOptions(fallback.macos, "macos")).toEqual([]);
    expect(getArchitectureOptions(fallback.linux, "linux")).toEqual([]);
    expect(getArchitectureOptions(fallback.windows, "windows")).toEqual([]);
  });
});

it("keeps the home anchor static and the version tied to the desktop changelog", () => {
  const base = new URL("../app/site-download/", import.meta.url);
  const index = readFileSync(new URL("index.tsx", base), "utf8");
  const panel = readFileSync(new URL("SiteDownloadPanel.tsx", base), "utf8");
  expect(index).toContain("getChangelogEntries");
  expect(panel).toContain('id="download"');
  expect(panel).not.toContain("data-draw");
});
