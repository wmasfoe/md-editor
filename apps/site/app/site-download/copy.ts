import type { ArchitectureLabelKey } from "./logic";

export type SiteDownloadLocale = "zh" | "en";

export interface SiteDownloadCopy {
  readonly locale: SiteDownloadLocale;
  readonly title: string;
  readonly lead: string;
  readonly platformLabel: string;
  readonly architectureLabel: string;
  readonly choosePlatform: string;
  readonly chooseArchitecture: string;
  readonly architectureHint: string;
  readonly macosIntel: string;
  readonly windowsArmChecking: string;
  readonly windowsArmMissing: string;
  readonly noBuild: string;
  readonly downloadFor: string;
  readonly version: string;
  readonly mobileHint: string;
  readonly mobileGuide: string;
  readonly releaseHistory: string;
  readonly allReleases: string;
  readonly recommended: string;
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
    title: "下一篇，从这里开始。",
    lead: "选择平台与架构，下载 Inkpoint。",
    platformLabel: "选择平台",
    architectureLabel: "选择架构",
    choosePlatform: "请选择平台。",
    chooseArchitecture: "请选择架构。",
    architectureHint: "未能识别设备架构，请手动选择匹配的安装包。",
    macosIntel: "暂未提供 Intel 版安装包。",
    windowsArmChecking: "正在确认 ARM64 安装包…",
    windowsArmMissing: "此版本暂无 ARM64 安装包。",
    noBuild: "当前暂无可用安装包。",
    downloadFor: "下载 {target}",
    version: "v{version}",
    mobileHint: "移动端最后发布版本为 {version}，更新版本需自行编译。",
    mobileGuide: "查看编译方法",
    releaseHistory: "历史版本",
    allReleases: "全部版本",
    recommended: "推荐",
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
    title: "The next page starts here.",
    lead: "Choose a platform and architecture to download Inkpoint.",
    platformLabel: "Choose platform",
    architectureLabel: "Choose architecture",
    choosePlatform: "Choose a platform.",
    chooseArchitecture: "Choose an architecture.",
    architectureHint: "We couldn't identify your device architecture. Choose the matching build.",
    macosIntel: "No Intel build is available yet.",
    windowsArmChecking: "Checking for the ARM64 build…",
    windowsArmMissing: "No ARM64 build is available for this version.",
    noBuild: "No build is available right now.",
    downloadFor: "Download {target}",
    version: "v{version}",
    mobileHint: "The last mobile release is {version}. Newer versions must be built from source.",
    mobileGuide: "Build from source",
    releaseHistory: "Release history",
    allReleases: "All releases",
    recommended: "Recommended",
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
