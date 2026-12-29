import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildDownloadCatalog,
  MACOS_QUARANTINE_COMMAND,
  UNIX_INSTALL_COMMAND,
  WINDOWS_INSTALL_COMMAND,
} from "../lib/downloads";
import { RELEASES_PORTAL_URL } from "../lib/site-links";
import { parseWindowsReleaseDownloads } from "../lib/windows-downloads";
import { getSiteDownloadCopy, resolveSiteDownloadLocale } from "../app/site-download/copy";
import {
  detectPlatformFromClientHint,
  detectPlatformFromUserAgent,
  getArchitectureNotice,
  getArchitectureOptions,
  getPlatformArchitecture,
  getMobileFormatDetail,
  getPlatformHistoryUrl,
  getPrimaryDownloadAsset,
  parseHighEntropyArchitecture,
  selectArchitecture,
} from "../app/site-download/logic";

const windowsVersion = "0.32.3";
const x64 = `Inkpoint_${windowsVersion}_x64-setup.exe`;
const arm64 = `Inkpoint_${windowsVersion}_arm64-setup.exe`;

const windowsAssets = parseWindowsReleaseDownloads({
  app: "inkpoint",
  desktop: {
    version: windowsVersion,
    assets: {
      windows_x64: { version: windowsVersion, fileName: x64 },
      windows_arm64: { version: windowsVersion, fileName: arm64 },
    },
  },
});

const x64OnlyAssets = parseWindowsReleaseDownloads({
  app: "inkpoint",
  desktop: {
    version: windowsVersion,
    assets: {
      windows_x64: { version: windowsVersion, fileName: x64 },
    },
  },
});

const moduleDir = new URL("../app/site-download/", import.meta.url);
const indexSource = readFileSync(new URL("index.tsx", moduleDir), "utf8");
const panelSource = readFileSync(new URL("SiteDownloadPanel.tsx", moduleDir), "utf8");
const copyButtonSource = readFileSync(new URL("CopyButton.tsx", moduleDir), "utf8");
const cssSource = readFileSync(new URL("site-download.module.css", moduleDir), "utf8");
const productionSources = [
  ["copy.ts", readFileSync(new URL("copy.ts", moduleDir), "utf8")],
  ["logic.ts", readFileSync(new URL("logic.ts", moduleDir), "utf8")],
  ["index.tsx", indexSource],
  ["SiteDownloadPanel.tsx", panelSource],
  ["CopyButton.tsx", copyButtonSource],
] as const;

describe("site-download copy", () => {
  it("maps zh-prefixed locales to Chinese and everything else to English", () => {
    expect(resolveSiteDownloadLocale("zh")).toBe("zh");
    expect(resolveSiteDownloadLocale("zh-CN")).toBe("zh");
    expect(resolveSiteDownloadLocale("zh-Hant")).toBe("zh");
    expect(resolveSiteDownloadLocale(" en-US ")).toBe("en");
    expect(resolveSiteDownloadLocale("ja")).toBe("en");
    expect(resolveSiteDownloadLocale("")).toBe("en");
  });

  it("uses the direct download heading without a repeated slogan", () => {
    const zh = getSiteDownloadCopy("zh-CN");
    const en = getSiteDownloadCopy("en-US");

    expect(zh.locale).toBe("zh");
    expect(en.locale).toBe("en");
    expect(zh.title).toBe("下载 Inkpoint");
    expect(en.title).toBe("Download Inkpoint");
    expect(zh.downloadButton).toBe("下载");
    expect(en.downloadButton).toBe("Download");
    expect(zh.downloadButton).not.toBe(zh.title);
    expect(en.downloadButton).not.toBe(en.title);
    expect(zh.architectureLabel).toBe("架构");
    expect(en.architectureLabel).toBe("Architecture");
    expect(zh.macCompatibility).toContain("{arch}");
    expect(en.macCompatibility).toContain("{arch}");
    expect(zh).not.toHaveProperty("lead");
    expect(en).not.toHaveProperty("lead");
    expect(zh).not.toHaveProperty("recommended");
    expect(en).not.toHaveProperty("recommended");
    expect(zh).not.toHaveProperty("downloadFor");
    expect(en).not.toHaveProperty("downloadFor");
    expect(zh.mobileHint).not.toContain("{version}");
    expect(en.mobileHint).not.toContain("{version}");
    expect(zh.arch.appleSilicon).toBe("Apple Silicon");
    expect(en.arch.appleSilicon).toBe("Apple Silicon");
  });
});

describe("site-download platform and architecture detection", () => {
  it("preselects known operating systems and leaves unknown agents unselected", () => {
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "windows",
    );
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)")).toBe("linux");
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe(
      "android",
    );
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)")).toBe("ios");
    expect(detectPlatformFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(
      "macos",
    );
    expect(detectPlatformFromUserAgent("")).toBeNull();
    expect(detectPlatformFromUserAgent("curl/8.7.1")).toBeNull();
  });

  it("maps userAgentData platform hints to existing site platforms", () => {
    expect(detectPlatformFromClientHint("macOS")).toBe("macos");
    expect(detectPlatformFromClientHint("Windows")).toBe("windows");
    expect(detectPlatformFromClientHint("Android")).toBe("android");
    expect(detectPlatformFromClientHint("iOS")).toBe("ios");
    expect(detectPlatformFromClientHint("Chrome OS")).toBe("linux");
    expect(detectPlatformFromClientHint("Unknown")).toBeNull();
    expect(detectPlatformFromClientHint()).toBeNull();
  });

  it("only trusts 64-bit userAgentData architecture hints", () => {
    expect(parseHighEntropyArchitecture({ architecture: "arm", bitness: "64" })).toBe("arm64");
    expect(parseHighEntropyArchitecture({ architecture: "x86", bitness: "64" })).toBe("x64");
    expect(parseHighEntropyArchitecture({ architecture: "arm", bitness: "32" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ architecture: "x86", bitness: "32" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ architecture: "arm" })).toBe("unknown");
    expect(parseHighEntropyArchitecture({ bitness: "64" })).toBe("unknown");
    expect(parseHighEntropyArchitecture(null)).toBe("unknown");
  });

  it("maps detected architecture without guessing unavailable macOS Intel builds", () => {
    expect(getPlatformArchitecture("macos", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("macos", "x64")).toBe("x64");
    expect(getPlatformArchitecture("linux", "x64")).toBe("amd64");
    expect(getPlatformArchitecture("linux", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("windows", "x64")).toBe("x64");
    expect(getPlatformArchitecture("windows", "arm64")).toBe("arm64");
    expect(getPlatformArchitecture("macos", "unknown")).toBeNull();
    expect(getPlatformArchitecture("android", "arm64")).toBeNull();
  });
});

describe("site-download format labels", () => {
  it("avoids repeating the platform name in mobile format details", () => {
    expect(getMobileFormatDetail("android", "Android 8.0+ · APK")).toBe("8.0+ · APK");
    expect(getMobileFormatDetail("ios", "iOS 17.0+ · 未签名 IPA")).toBe("17.0+ · 未签名 IPA");
    expect(getMobileFormatDetail("macos", "Apple Silicon · DMG")).toBe("Apple Silicon · DMG");
  });

  it.each([
    ["zh", "未签名 IPA", "签名后才能安装。"],
    ["en", "Unsigned IPA", "Signing is required before installation."],
  ] as const)("describes the iOS signing requirement in %s", (locale, format, reminder) => {
    const { ios } = buildDownloadCatalog(undefined, locale);
    expect(ios.format).toContain(format);
    expect(getSiteDownloadCopy(locale).iosSigningRequired).toBe(reminder);
    expect(ios.primary.fileName).toMatch(/-unsigned\.ipa$/);
  });
});

describe("site-download real catalog options", () => {
  const catalog = buildDownloadCatalog(windowsVersion, "zh", undefined, windowsAssets);

  it("lists only the real macOS Apple Silicon build", () => {
    const options = getArchitectureOptions(catalog.macos, "macos");
    expect(options.map((option) => option.id)).toEqual(["arm64"]);
    expect(options[0]?.asset.href).toBe(
      `https://download.jiaqi.im/inkpoint/desktop/${windowsVersion}/Inkpoint_${windowsVersion}_aarch64.dmg`,
    );
    expect(options[0]?.asset.fileName).toBe(`Inkpoint_${windowsVersion}_aarch64.dmg`);
  });

  it("lists both Linux AppImage builds from the existing catalog", () => {
    const options = getArchitectureOptions(catalog.linux, "linux");
    expect(options.map((option) => option.id)).toEqual(["amd64", "arm64"]);
    expect(options[0]?.asset.fileName).toBe(`Inkpoint_${windowsVersion}_amd64.AppImage`);
    expect(options[1]?.asset.href).toBe(
      `https://download.jiaqi.im/inkpoint/desktop/${windowsVersion}/Inkpoint_${windowsVersion}_aarch64.AppImage`,
    );
  });

  it("exposes Windows ARM64 only when the verified manifest includes it", () => {
    const withArm = getArchitectureOptions(catalog.windows, "windows");
    expect(withArm.map((option) => option.id)).toEqual(["x64", "arm64"]);
    expect(withArm[1]?.asset.href).toBe(
      `https://download.jiaqi.im/inkpoint/desktop/${encodeURIComponent(windowsVersion)}/${encodeURIComponent(arm64)}`,
    );

    const withoutArm = buildDownloadCatalog(windowsVersion, "zh", undefined, x64OnlyAssets);
    const options = getArchitectureOptions(withoutArm.windows, "windows");
    expect(options.map((option) => option.id)).toEqual(["x64"]);
  });

  it("never treats release-list fallbacks as downloadable builds", () => {
    const fallback = buildDownloadCatalog();
    expect(fallback.macos.primary.href).toBe("https://github.com/wmasfoe/homebrew-tap/releases");
    expect(getArchitectureOptions(fallback.macos, "macos")).toEqual([]);
    expect(getArchitectureOptions(fallback.linux, "linux")).toEqual([]);
    expect(getArchitectureOptions(fallback.windows, "windows")).toEqual([]);
    expect(getArchitectureOptions(catalog.android, "android")).toEqual([]);
    expect(getArchitectureOptions(catalog.ios, "ios")).toEqual([]);
  });

  it("reuses real install commands and platform history links", () => {
    expect(MACOS_QUARANTINE_COMMAND).toContain("xattr -dr com.apple.quarantine");
    expect(UNIX_INSTALL_COMMAND).toContain("install.sh");
    expect(WINDOWS_INSTALL_COMMAND).toContain("install.ps1");
    expect(getPlatformHistoryUrl(catalog, "macos")).toBe(catalog.desktopPackagesUrl);
    expect(getPlatformHistoryUrl(catalog, "windows")).toBe(catalog.desktopPackagesUrl);
    expect(getPlatformHistoryUrl(catalog, "android")).toBe(catalog.androidPackagesUrl);
    expect(getPlatformHistoryUrl(catalog, "ios")).toBe(catalog.iosPackagesUrl);
    expect(catalog.allPackagesUrl).toBe(RELEASES_PORTAL_URL);
  });
});

describe("site-download selection safety", () => {
  const catalog = buildDownloadCatalog(windowsVersion, "zh", undefined, windowsAssets);
  const macOptions = getArchitectureOptions(catalog.macos, "macos");
  const linuxOptions = getArchitectureOptions(catalog.linux, "linux");
  const windowsOptions = getArchitectureOptions(catalog.windows, "windows");
  const windowsWithoutArm = getArchitectureOptions(
    buildDownloadCatalog(windowsVersion, "zh", undefined, x64OnlyAssets).windows,
    "windows",
  );

  it("requires an explicit choice when architecture is unknown", () => {
    expect(selectArchitecture("linux", "unknown", linuxOptions)).toBeNull();
    expect(selectArchitecture("windows", "unknown", windowsOptions)).toBeNull();
    expect(selectArchitecture("macos", "unknown", macOptions)).toBeNull();
  });

  it("never falls back to another architecture when the matching build is absent", () => {
    expect(selectArchitecture("macos", "x64", macOptions)).toBeNull();
    expect(selectArchitecture("windows", "arm64", windowsWithoutArm)).toBeNull();
    expect(selectArchitecture("windows", "arm64", windowsOptions)?.id).toBe("arm64");
    expect(selectArchitecture("linux", "x64", linuxOptions)?.id).toBe("amd64");
  });

  it("lets an explicit user choice win without hiding unavailable states", () => {
    expect(selectArchitecture("windows", "arm64", windowsWithoutArm, "x64")?.id).toBe("x64");
    expect(selectArchitecture("linux", "arm64", linuxOptions, "amd64")?.id).toBe("amd64");
  });

  it("explains gated states for unknown, Intel macOS, and Windows ARM64", () => {
    expect(
      getArchitectureNotice({
        platform: "linux",
        detected: "unknown",
        options: linuxOptions,
        selected: null,
        windowsChecked: true,
      }),
    ).toBe("choose");
    expect(
      getArchitectureNotice({
        platform: "macos",
        detected: "x64",
        options: macOptions,
        selected: null,
        windowsChecked: true,
      }),
    ).toBe("macosIntel");
    expect(
      getArchitectureNotice({
        platform: "windows",
        detected: "arm64",
        options: windowsWithoutArm,
        selected: null,
        windowsChecked: false,
      }),
    ).toBe("windowsArmChecking");
    expect(
      getArchitectureNotice({
        platform: "windows",
        detected: "arm64",
        options: windowsWithoutArm,
        selected: null,
        windowsChecked: true,
      }),
    ).toBe("windowsArmMissing");
    expect(
      getArchitectureNotice({
        platform: "windows",
        detected: "arm64",
        options: windowsOptions,
        selected: windowsOptions[1] ?? null,
        windowsChecked: true,
      }),
    ).toBeNull();
  });

  it("returns a direct asset only for mobile or an explicitly selected desktop architecture", () => {
    expect(getPrimaryDownloadAsset(catalog.android, "android", null)?.fileName).toBe(
      "Inkpoint_0.2.1.apk",
    );
    expect(getPrimaryDownloadAsset(catalog.windows, "windows", null)).toBeNull();
    expect(
      getPrimaryDownloadAsset(catalog.windows, "windows", windowsOptions[1] ?? null)?.fileName,
    ).toBe(arm64);
  });
});

describe("site-download module guards", () => {
  it("default-exports SiteDownload({ locale }) and renders root section id=download", () => {
    expect(indexSource).toContain(
      "export default function SiteDownload({ locale }: { locale: string })",
    );
    expect(indexSource).toContain("getChangelogEntries");
    expect(panelSource).toContain('id="download"');
  });

  it("reuses shared download, manifest, install, and history logic", () => {
    expect(panelSource).toContain("buildDownloadCatalog");
    expect(panelSource).toContain("fetchWindowsReleaseDownloads");
    expect(panelSource).toContain("getPlatformInstall");
    expect(panelSource).toContain("getPlatformHistoryUrl");
    expect(panelSource).toContain("<details");
    expect(panelSource).toContain("<summary");
    expect(panelSource).toContain("install.extra");
    expect(panelSource).toContain("styles.commandBar");
    expect(panelSource.indexOf("install.command")).toBeLessThan(panelSource.indexOf("<details"));
    expect(copyButtonSource).toContain("navigator.clipboard?.writeText");
  });

  it("keeps the single-architecture macOS path explicit and multi-arch compact", () => {
    expect(panelSource).toContain("macCompatibilityOption");
    expect(panelSource).toContain("showArchitectureSwitch");
    expect(panelSource).toContain("copy.macCompatibility");
    expect(panelSource).toContain("copy.confirmCompatibility");
    expect(panelSource).not.toContain("radioMark");
    expect(cssSource).toContain(".archOptions");
    expect(cssSource).not.toContain(".archDetail");
  });

  it("omits the repeated slogan and decorative brand icons", () => {
    expect(panelSource).not.toContain("copy.lead");
    expect(panelSource).not.toContain("copy.recommended");
    expect(panelSource).not.toContain("react-icons");
    expect(panelSource).not.toContain("PlatformGlyph");
    expect(cssSource).not.toContain(".lead");
    expect(cssSource).not.toContain(".badge");
    expect(cssSource).not.toContain(".tabIcon");
  });

  it("keeps the dark primary download button warm-white with charcoal text", () => {
    expect(cssSource).toMatch(
      /:global\(html\[data-theme="dark"\]\) \.primary \{\n  background: var\(--sd-ink\);\n  color: var\(--sd-bg\);\n\}/,
    );
    expect(cssSource).toMatch(
      /:global\(html\[data-theme="dark"\]\) \.primary:hover \{\n    background: color-mix\(in srgb, var\(--sd-ink\) 88%, var\(--sd-bg\)\);\n  \}/,
    );
    expect(cssSource).toContain(':global(html[data-theme="dark"]) .primary:focus-visible');
    // 下载区保持静态，不参与现场绘制场景标记。
    expect(panelSource).not.toContain("data-draw");
    expect(cssSource).not.toContain("data-draw");
  });

  it("keeps copy and version sources real instead of hardcoding builds", () => {
    for (const [, source] of productionSources) {
      expect(source).not.toMatch(/0\.32\.3|0\.2\.1/u);
    }
  });

  it("consumes shell tokens, supports light/dark themes, and covers phone/keyboard states", () => {
    for (const token of [
      "--site-bg",
      "--site-surface",
      "--site-ink",
      "--site-accent",
      "--site-muted",
      "--site-line",
    ]) {
      expect(cssSource).toContain(token);
    }
    expect(cssSource).not.toMatch(/--site-(bg|surface|ink|accent|muted|line)\s*:/u);
    expect(cssSource).toContain('html[data-theme="light"]');
    expect(cssSource).toContain('html[data-theme="dark"]');
    expect(cssSource).toContain("focus-visible");
    expect(cssSource).toContain("@media (max-width: 479px)");
    expect(cssSource).toContain("prefers-reduced-motion");
    expect(panelSource).toContain('role="tablist"');
    expect(panelSource).toContain('role="tab"');
    expect(panelSource).toContain('role="tabpanel"');
    expect(panelSource).toContain('type="radio"');
    expect(panelSource).toContain("ArrowRight");
    expect(panelSource).toContain("ArrowLeft");
  });
});
