import type { ArchitectureLabelKey } from "./logic";

export type SiteDownloadLocale = "zh" | "en";

export interface SiteDownloadCopy {
  readonly locale: SiteDownloadLocale;
  readonly title: string;
  readonly platformLabel: string;
  readonly architectureLabel: string;
  readonly choosePlatform: string;
  readonly chooseArchitecture: string;
  readonly architectureHint: string;
  readonly macosIntel: string;
  readonly windowsArmChecking: string;
  readonly windowsArmMissing: string;
  readonly noBuild: string;
  readonly downloadButton: string;
  readonly confirmCompatibility: string;
  readonly macCompatibility: string;
  readonly version: string;
  readonly iosSigningRequired: string;
  readonly mobileHint: string;
  readonly mobileGuide: string;
  readonly releaseHistory: string;
  readonly allReleases: string;
  readonly copy: string;
  readonly copied: string;
  readonly copyFailed: string;
  readonly copyCommandAria: string;
  readonly copiedAnnounce: string;
  readonly copyFailedAnnounce: string;
  readonly arch: Readonly<Record<ArchitectureLabelKey, string>>;
}

/** 仅中英文；中文包含 zh-Hant 等 zh 前缀，其余语言统一走英文。 */
export function resolveSiteDownloadLocale(locale: string): SiteDownloadLocale {
  return locale.trim().toLowerCase().startsWith("zh") ? "zh" : "en";
}

const COPY: Readonly<Record<SiteDownloadLocale, SiteDownloadCopy>> = {
  zh: {
    locale: "zh",
    title: "下载 Inkpoint",
    platformLabel: "选择平台",
    architectureLabel: "架构",
    choosePlatform: "请选择平台。",
    chooseArchitecture: "请选择架构。",
    architectureHint: "未能识别设备架构，请确认下方版本与设备兼容。",
    macosIntel: "暂未提供 Intel 版安装包。",
    windowsArmChecking: "正在确认 ARM64 安装包…",
    windowsArmMissing: "此版本暂无 ARM64 安装包。",
    noBuild: "当前暂无可用安装包。",
    downloadButton: "下载",
    confirmCompatibility: "确认兼容并继续",
    macCompatibility: "仅支持 {arch}",
    version: "v{version}",
    iosSigningRequired: "签名后才能安装。",
    mobileHint: "更新版本需自行编译。",
    mobileGuide: "编译方法",
    releaseHistory: "历史版本",
    allReleases: "全部版本",
    copy: "复制",
    copied: "已复制",
    copyFailed: "复制失败",
    copyCommandAria: "复制命令：{title}",
    copiedAnnounce: "命令已复制到剪贴板",
    copyFailedAnnounce: "复制失败，请手动选择命令",
    arch: {
      appleSilicon: "Apple Silicon",
      arm64: "ARM64",
      x64: "x64",
      amd64: "x86_64",
    },
  },
  en: {
    locale: "en",
    title: "Download Inkpoint",
    platformLabel: "Choose platform",
    architectureLabel: "Architecture",
    choosePlatform: "Choose a platform.",
    chooseArchitecture: "Choose an architecture.",
    architectureHint:
      "We couldn't identify your device architecture. Check the compatibility note below before continuing.",
    macosIntel: "No Intel build is available yet.",
    windowsArmChecking: "Checking for the ARM64 build…",
    windowsArmMissing: "No ARM64 build is available for this version.",
    noBuild: "No build is available right now.",
    downloadButton: "Download",
    confirmCompatibility: "Confirm compatibility",
    macCompatibility: "{arch} only",
    version: "v{version}",
    iosSigningRequired: "Signing is required before installation.",
    mobileHint: "Newer versions require building from source.",
    mobileGuide: "Build guide",
    releaseHistory: "Release history",
    allReleases: "All releases",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Copy failed",
    copyCommandAria: "Copy command: {title}",
    copiedAnnounce: "Command copied to clipboard",
    copyFailedAnnounce: "Copy failed. Select the command and copy it manually.",
    arch: {
      appleSilicon: "Apple Silicon",
      arm64: "ARM64",
      x64: "x64",
      amd64: "x86_64",
    },
  },
};

export function getSiteDownloadCopy(locale: string): SiteDownloadCopy {
  return COPY[resolveSiteDownloadLocale(locale)];
}
