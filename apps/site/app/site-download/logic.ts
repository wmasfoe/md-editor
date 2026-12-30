import type { DownloadAsset, PlatformDownload } from "../../lib/downloads";
import { detectSitePlatform, isMobilePlatform, type DesktopPlatform } from "../../lib/platform";
import { GITHUB_RELEASES_URL } from "../../lib/site-links";

/** 仅当 Chromium 的 userAgentData 给出可靠架构时才预选，其余情况保持 unknown。 */
export type DetectedArchitecture = "arm64" | "x64" | "unknown";

export type ArchitectureId = "arm64" | "x64" | "amd64";

export interface ArchitectureOption {
  readonly id: ArchitectureId;
  readonly detail: string;
  readonly asset: DownloadAsset;
}

const DESKTOP_OS = /(windows|linux|macintosh|mac os x)/u;
const OTHER_OS = /\b(android|ios|iphone|ipad|ipod|windows phone|chrome ?os|cros)\b/u;

/** Prefer a desktop hint, but do not infer a supported desktop from a different known OS. */
export function detectDownloadDesktop({
  userAgent,
  platformHint,
  maxTouchPoints = 0,
}: {
  userAgent: string;
  platformHint?: string;
  maxTouchPoints?: number;
}): DesktopPlatform | null {
  const ua = userAgent.toLowerCase();
  const hint = platformHint?.trim().toLowerCase() ?? "";
  if (OTHER_OS.test(ua) || OTHER_OS.test(hint)) return null;

  // Desktop-mode iPads can report Macintosh without an iPad or Mobile UA token.
  const desktopMac = ua.includes("macintosh") || hint === "macos";
  if (desktopMac && maxTouchPoints > 1) return null;

  if (hint === "macos") return "macos";
  if (hint === "windows") return "windows";
  if (hint === "linux") return "linux";
  if (!DESKTOP_OS.test(ua)) return null;
  const platform = detectSitePlatform(ua);
  return isMobilePlatform(platform) ? null : platform;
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
  platform: DesktopPlatform,
  detected: DetectedArchitecture,
): ArchitectureId | null {
  if (detected === "unknown") return null;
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
  platform: DesktopPlatform,
): ArchitectureOption[] {
  const options: ArchitectureOption[] = [];

  if (platform === "macos") {
    if (
      isRealDownloadAsset(download.primary) &&
      download.primary.fileName?.endsWith("_aarch64.dmg")
    ) {
      options.push({
        id: "arm64",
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
        detail: "AppImage",
        asset: download.primary,
      });
    }
    const arm = download.secondary.find(
      (asset) => isRealDownloadAsset(asset) && asset.fileName?.endsWith("_aarch64.AppImage"),
    );
    if (arm) {
      options.push({ id: "arm64", detail: "AppImage", asset: arm });
    }
    return options;
  }

  if (platform === "windows") {
    // 没有 manifest 时官方目录的 x64 主入口仍指向 windows/latest 加速网关。
    if (
      isRealDownloadAsset(download.primary) &&
      (!download.primary.fileName || download.primary.fileName.endsWith("_x64-setup.exe"))
    ) {
      options.push({ id: "x64", detail: "Setup.exe", asset: download.primary });
    }
    const arm = download.secondary.find(
      (asset) => isRealDownloadAsset(asset) && asset.fileName?.endsWith("_arm64-setup.exe"),
    );
    if (arm) {
      options.push({ id: "arm64", detail: "Setup.exe", asset: arm });
    }
    return options;
  }

  return options;
}
