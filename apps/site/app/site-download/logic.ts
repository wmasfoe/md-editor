import type { DownloadAsset, DownloadCatalog, PlatformDownload } from "../../lib/downloads";
import {
  isMobilePlatform,
  detectSitePlatform,
  SITE_PLATFORM_LABELS,
  type SitePlatform,
} from "../../lib/platform";
import { GITHUB_RELEASES_URL } from "../../lib/site-links";

/** 仅当 Chromium 的 userAgentData 给出可靠架构时才预选，其余情况保持 unknown。 */
export type DetectedArchitecture = "arm64" | "x64" | "unknown";

export type ArchitectureId = "arm64" | "x64" | "amd64";

export type ArchitectureLabelKey = "appleSilicon" | "arm64" | "x64" | "amd64";

export interface ArchitectureOption {
  readonly id: ArchitectureId;
  readonly labelKey: ArchitectureLabelKey;
  readonly detail: string;
  readonly asset: DownloadAsset;
}

export type ArchitectureNotice =
  "macosIntel" | "windowsArmChecking" | "windowsArmMissing" | "choose";

const KNOWN_OS_TOKENS = [
  "windows",
  "android",
  "iphone",
  "ipad",
  "ipod",
  "linux",
  "cros",
  "macintosh",
  "mac os x",
] as const;

/**
 * 从 User-Agent 识别平台；未知/空白 UA 返回 null，不默认到 macOS。
 * 已识别的 UA 继续复用现有 detectSitePlatform 的顺序规则。
 */
export function detectPlatformFromUserAgent(userAgent: string): SitePlatform | null {
  const normalized = userAgent.trim().toLowerCase();
  if (!normalized || !KNOWN_OS_TOKENS.some((token) => normalized.includes(token))) {
    return null;
  }
  return detectSitePlatform(userAgent);
}

/** navigator.userAgentData.platform（如 macOS / Windows / Android / Chrome OS）。 */
export function detectPlatformFromClientHint(platform?: string): SitePlatform | null {
  const value = platform?.trim().toLowerCase() ?? "";
  if (!value) return null;
  if (value.includes("android")) return "android";
  if (value.includes("ios") || value.includes("iphone") || value.includes("ipad")) return "ios";
  if (value.includes("mac")) return "macos";
  if (value.includes("win")) return "windows";
  if (
    value.includes("linux") ||
    value.includes("chrome os") ||
    value.includes("chromeos") ||
    value.includes("cros")
  ) {
    return "linux";
  }
  return null;
}

/**
 * 解析 User-Agent Client Hints 的高熵架构。
 * 32 位或缺失 bitness/architecture 时不猜测，返回 unknown 让用户明确选择。
 */
export function parseHighEntropyArchitecture(
  values: { architecture?: string; bitness?: string } | null | undefined,
): DetectedArchitecture {
  if (values?.bitness?.trim() !== "64") return "unknown";
  const architecture = values?.architecture?.trim().toLowerCase() ?? "";
  if (architecture === "arm" || architecture === "arm64" || architecture === "aarch64") {
    return "arm64";
  }
  if (architecture === "x86" || architecture === "x86_64" || architecture === "amd64") {
    return "x64";
  }
  return "unknown";
}

/** 将设备架构映射到平台可用的架构 id；macOS 的 x64 代表无兼容构建的 Intel 设备。 */
export function getPlatformArchitecture(
  platform: SitePlatform,
  detected: DetectedArchitecture,
): ArchitectureId | null {
  if (isMobilePlatform(platform) || detected === "unknown") return null;
  if (platform === "macos") return detected === "arm64" ? "arm64" : "x64";
  if (platform === "linux") return detected === "arm64" ? "arm64" : "amd64";
  return detected === "arm64" ? "arm64" : "x64";
}

/** 现有下载逻辑的兜底链接指向发布列表而非真实构建，不能当作安装包 CTA。 */
export function isRealDownloadAsset(asset: DownloadAsset): boolean {
  return /^https?:\/\//u.test(asset.href) && asset.href !== GITHUB_RELEASES_URL;
}

/**
 * 从现有官方目录中提取当前平台真实存在的架构包。
 * 不补造 Intel macOS、缺失的 Windows ARM64 或额外 Linux 包格式。
 */
export function getArchitectureOptions(
  download: PlatformDownload,
  platform: SitePlatform,
): ArchitectureOption[] {
  if (isMobilePlatform(platform)) return [];
  const options: ArchitectureOption[] = [];

  if (platform === "macos") {
    if (
      isRealDownloadAsset(download.primary) &&
      download.primary.fileName?.endsWith("_aarch64.dmg")
    ) {
      options.push({
        id: "arm64",
        labelKey: "appleSilicon",
        detail: "DMG",
        asset: download.primary,
      });
    }
    return options;
  }

  if (platform === "linux") {
    if (
      isRealDownloadAsset(download.primary) &&
      download.primary.fileName?.endsWith("_amd64.AppImage")
    ) {
      options.push({
        id: "amd64",
        labelKey: "amd64",
        detail: "AppImage",
        asset: download.primary,
      });
    }
    const arm = download.secondary.find(
      (asset) => isRealDownloadAsset(asset) && asset.fileName?.endsWith("_aarch64.AppImage"),
    );
    if (arm) {
      options.push({ id: "arm64", labelKey: "arm64", detail: "AppImage", asset: arm });
    }
    return options;
  }

  if (platform === "windows") {
    // 没有 manifest 时官方目录的 x64 主入口仍指向 windows/latest 加速网关。
    if (
      isRealDownloadAsset(download.primary) &&
      (!download.primary.fileName || download.primary.fileName.endsWith("_x64-setup.exe"))
    ) {
      options.push({ id: "x64", labelKey: "x64", detail: "Setup", asset: download.primary });
    }
    const arm = download.secondary.find(
      (asset) => isRealDownloadAsset(asset) && asset.fileName?.endsWith("_arm64-setup.exe"),
    );
    if (arm) {
      options.push({ id: "arm64", labelKey: "arm64", detail: "Setup", asset: arm });
    }
    return options;
  }

  return options;
}

/**
 * 选择要展示的架构包：用户明确选择优先，其次才是可靠的系统架构。
 * 架构不明或匹配包不存在时返回 null，绝不回落到另一个架构。
 */
export function selectArchitecture(
  platform: SitePlatform | null,
  detected: DetectedArchitecture,
  options: readonly ArchitectureOption[],
  explicit?: ArchitectureId,
): ArchitectureOption | null {
  if (!platform || isMobilePlatform(platform)) return null;
  if (explicit) {
    const chosen = options.find((option) => option.id === explicit);
    if (chosen) return chosen;
  }
  const desired = getPlatformArchitecture(platform, detected);
  if (!desired) return null;
  return options.find((option) => option.id === desired) ?? null;
}

/** 无可用选中架构时的明确提示原因。 */
export function getArchitectureNotice({
  platform,
  detected,
  options,
  selected,
  windowsChecked,
}: {
  platform: SitePlatform | null;
  detected: DetectedArchitecture;
  options: readonly ArchitectureOption[];
  selected: ArchitectureOption | null;
  windowsChecked: boolean;
}): ArchitectureNotice | null {
  if (!platform || isMobilePlatform(platform) || selected || options.length === 0) return null;
  if (platform === "macos" && detected === "x64") return "macosIntel";
  if (
    platform === "windows" &&
    getPlatformArchitecture(platform, detected) === "arm64" &&
    !options.some((option) => option.id === "arm64")
  ) {
    return windowsChecked ? "windowsArmMissing" : "windowsArmChecking";
  }
  return "choose";
}

/** 移动端格式文案去掉平台前缀，避免与平台 Tab 重复展示同一系统名。 */
export function getMobileFormatDetail(platform: SitePlatform, format: string): string {
  if (!isMobilePlatform(platform)) return format;
  const prefix = `${SITE_PLATFORM_LABELS[platform]} `;
  return format.startsWith(prefix) ? format.slice(prefix.length) : format;
}

/** 桌面端的不同平台共用桌面版本中心，移动端指向各自已发布归档页。 */
export function getPlatformHistoryUrl(catalog: DownloadCatalog, platform: SitePlatform): string {
  if (platform === "android") return catalog.androidPackagesUrl;
  if (platform === "ios") return catalog.iosPackagesUrl;
  return catalog.desktopPackagesUrl;
}

/** 移动端无需选架构；桌面端必须已有明确的架构选择才返回可下载资源。 */
export function getPrimaryDownloadAsset(
  download: PlatformDownload,
  platform: SitePlatform,
  selected: ArchitectureOption | null,
): DownloadAsset | null {
  if (isMobilePlatform(platform)) {
    return isRealDownloadAsset(download.primary) ? download.primary : null;
  }
  return selected?.asset ?? null;
}
