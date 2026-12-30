import type { ArchitectureId } from "./logic";

export type SiteDownloadLocale = "zh" | "en";

export interface SiteDownloadCopy {
  readonly locale: SiteDownloadLocale;
  readonly title: string;
  readonly platformLabel: string;
  readonly choosePlatform: string;
  readonly noBuild: string;
  readonly downloadMac: string;
  readonly macCompatibility: string;
  readonly windowsArmChecking: string;
  readonly windowsArmMissing: string;
  readonly windowsArchitectureHelp: string;
  readonly linuxArchitectureHelp: string;
  readonly forThisDevice: string;
  readonly version: string;
  readonly latest: string;
  readonly releaseHistory: string;
  readonly allReleases: string;
  readonly copy: string;
  readonly copied: string;
  readonly copyFailed: string;
  readonly copyCommandAria: string;
  readonly copiedAnnounce: string;
  readonly copyFailedAnnounce: string;
  readonly architecture: Readonly<Record<ArchitectureId, { device: string; name: string }>>;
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
    choosePlatform: "请选择平台。",
    noBuild: "当前暂无可用安装包。",
    downloadMac: "下载 macOS 版",
    macCompatibility: "适用于搭载 Apple 芯片的 Mac。Intel Mac 暂无安装包。",
    windowsArmChecking: "正在确认 ARM64 安装包…",
    windowsArmMissing: "此版本暂无 ARM64 安装包。",
    windowsArchitectureHelp: "在「设置 → 系统 → 关于 → 系统类型」中查看是 x64 还是 ARM64。",
    linuxArchitectureHelp:
      "在终端运行 {command}。结果为 x86_64 选 Intel / AMD，aarch64 或 arm64 选 ARM。",
    forThisDevice: "适用于此设备",
    version: "v{version}",
    latest: "最新版",
    releaseHistory: "历史版本",
    allReleases: "全部版本",
    copy: "复制",
    copied: "已复制",
    copyFailed: "复制失败",
    copyCommandAria: "复制命令：{title}",
    copiedAnnounce: "命令已复制到剪贴板",
    copyFailedAnnounce: "复制失败，请手动选择命令",
    architecture: {
      arm64: { device: "ARM 电脑", name: "ARM64" },
      x64: { device: "Intel / AMD 电脑", name: "x64" },
      amd64: { device: "Intel / AMD 电脑", name: "x86_64" },
    },
  },
  en: {
    locale: "en",
    title: "Download Inkpoint",
    platformLabel: "Choose platform",
    choosePlatform: "Choose a platform.",
    noBuild: "No build is available right now.",
    downloadMac: "Download for macOS",
    macCompatibility: "For Macs with Apple silicon. An Intel Mac build is currently unavailable.",
    windowsArmChecking: "Checking for the ARM64 build…",
    windowsArmMissing: "No ARM64 build is available for this version.",
    windowsArchitectureHelp: "Check System type in Settings → System → About for x64 or ARM64.",
    linuxArchitectureHelp:
      "Run {command} in Terminal. Choose Intel / AMD for x86_64 or ARM for aarch64 or arm64.",
    forThisDevice: "For this device",
    version: "v{version}",
    latest: "Latest",
    releaseHistory: "Release history",
    allReleases: "All releases",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Copy failed",
    copyCommandAria: "Copy command: {title}",
    copiedAnnounce: "Command copied to clipboard",
    copyFailedAnnounce: "Copy failed. Select the command and copy it manually.",
    architecture: {
      arm64: { device: "ARM computers", name: "ARM64" },
      x64: { device: "Intel / AMD computers", name: "x64" },
      amd64: { device: "Intel / AMD computers", name: "x86_64" },
    },
  },
};

export function getSiteDownloadCopy(locale: string): SiteDownloadCopy {
  return COPY[resolveSiteDownloadLocale(locale)];
}
