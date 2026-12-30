"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDownTrayIcon } from "@heroicons/react/24/outline";
import { buildDownloadCatalog, getPlatformInstall } from "../../lib/downloads";
import { useDistribution } from "../../lib/distribution/context";
import { DESKTOP_PLATFORMS, SITE_PLATFORM_LABELS, type DesktopPlatform } from "../../lib/platform";
import {
  fetchWindowsReleaseDownloads,
  type WindowsReleaseDownloads,
} from "../../lib/windows-downloads";
import { CopyButton } from "./CopyButton";
import { getSiteDownloadCopy, resolveSiteDownloadLocale } from "./copy";
import {
  detectDownloadDesktop,
  getArchitectureOptions,
  getPlatformArchitecture,
  parseHighEntropyArchitecture,
  type DetectedArchitecture,
} from "./logic";
import styles from "./site-download.module.css";

interface UserAgentDataLike {
  readonly platform?: string;
  readonly getHighEntropyValues?: (hints: string[]) => Promise<{
    architecture?: string;
    bitness?: string;
  }>;
}

function getUserAgentData(): UserAgentDataLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { userAgentData?: UserAgentDataLike }).userAgentData;
}

interface SiteDownloadPanelProps {
  readonly locale: string;
  readonly latestVersion?: string;
}

/**
 * 官网下载专区交互面板。
 * 可靠的设备信息只用于切换系统 Tab 和提示匹配的构建。下载安装包始终由用户发起。
 */
export function SiteDownloadPanel({ locale, latestVersion }: SiteDownloadPanelProps) {
  const { domain } = useDistribution();
  const uiLocale = resolveSiteDownloadLocale(locale);
  const copy = useMemo(() => getSiteDownloadCopy(uiLocale), [uiLocale]);
  const tabRefs = useRef<Partial<Record<DesktopPlatform, HTMLButtonElement | null>>>({});

  const [platform, setPlatform] = useState<DesktopPlatform | null>(null);
  const [devicePlatform, setDevicePlatform] = useState<DesktopPlatform | null>(null);
  const [deviceArch, setDeviceArch] = useState<DetectedArchitecture>("unknown");
  const [windowsRelease, setWindowsRelease] = useState<{
    domain: string;
    assets: WindowsReleaseDownloads | null;
  }>();

  // UA 不用于猜测架构，只有 Chromium 的明确高熵信息才能标记匹配的包。
  useEffect(() => {
    const userAgentData = getUserAgentData();
    const detectedPlatform = detectDownloadDesktop({
      userAgent: navigator.userAgent,
      platformHint: userAgentData?.platform,
      maxTouchPoints: navigator.maxTouchPoints,
    });
    setDevicePlatform(detectedPlatform);
    setPlatform((current) => current ?? detectedPlatform);

    let cancelled = false;
    const getHighEntropyValues = userAgentData?.getHighEntropyValues;
    if (!detectedPlatform || !getHighEntropyValues) return;

    void getHighEntropyValues
      .call(userAgentData, ["architecture", "bitness"])
      .then((values) => {
        if (!cancelled) setDeviceArch(parseHighEntropyArchitecture(values));
      })
      .catch(() => {
        // 读取失败时保持 unknown，由用户检查设备架构。
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Windows 仅在官方 manifest 校验出真实 ARM64 包时才提供该架构。
  useEffect(() => {
    if (platform !== "windows") return;
    const controller = new AbortController();
    void fetchWindowsReleaseDownloads(domain, controller.signal).then((assets) => {
      if (!controller.signal.aborted) setWindowsRelease({ domain, assets });
    });
    return () => controller.abort();
  }, [domain, platform]);

  const windowsChecked = windowsRelease?.domain === domain;
  const windowsAssets = windowsChecked ? windowsRelease.assets : undefined;

  const catalog = useMemo(
    () => buildDownloadCatalog(latestVersion, uiLocale, domain, windowsAssets),
    [latestVersion, uiLocale, domain, windowsAssets],
  );
  const platformDownload = platform ? catalog[platform] : null;
  const architectureOptions =
    platform && platformDownload ? getArchitectureOptions(platformDownload, platform) : [];

  // A different platform tab may be for a different computer.
  const matchingArchitecture =
    platform && platform === devicePlatform ? getPlatformArchitecture(platform, deviceArch) : null;
  const macPackage = platform === "macos" ? architectureOptions[0] : undefined;
  const install = platform ? getPlatformInstall(platform, uiLocale) : null;
  const missingWindowsArm =
    platform === "windows" &&
    matchingArchitecture === "arm64" &&
    !architectureOptions.some((option) => option.id === "arm64");
  const [linuxHelpBefore, linuxHelpAfter] = copy.linuxArchitectureHelp.split("{command}");

  function versionLabel(version?: string) {
    return version ? copy.version.replace("{version}", version) : copy.latest;
  }

  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, current: DesktopPlatform) => {
      const { key } = event;
      if (
        key !== "ArrowLeft" &&
        key !== "ArrowRight" &&
        key !== "ArrowUp" &&
        key !== "ArrowDown" &&
        key !== "Home" &&
        key !== "End"
      ) {
        return;
      }
      event.preventDefault();
      const currentIndex = DESKTOP_PLATFORMS.indexOf(current);
      let nextIndex = currentIndex;
      if (key === "ArrowLeft" || key === "ArrowUp") {
        nextIndex = (currentIndex - 1 + DESKTOP_PLATFORMS.length) % DESKTOP_PLATFORMS.length;
      } else if (key === "ArrowRight" || key === "ArrowDown") {
        nextIndex = (currentIndex + 1) % DESKTOP_PLATFORMS.length;
      } else if (key === "Home") {
        nextIndex = 0;
      } else {
        nextIndex = DESKTOP_PLATFORMS.length - 1;
      }
      const nextPlatform = DESKTOP_PLATFORMS[nextIndex];
      if (!nextPlatform) return;
      setPlatform(nextPlatform);
      tabRefs.current[nextPlatform]?.focus();
    },
    [],
  );

  return (
    <section
      id="download"
      className={styles.section}
      lang={uiLocale === "zh" ? "zh-CN" : "en"}
      aria-labelledby="site-download-title"
    >
      <div className={styles.container}>
        <h2 id="site-download-title" className={styles.title}>
          {copy.title}
        </h2>

        <div className={styles.tabs} role="tablist" aria-label={copy.platformLabel}>
          {DESKTOP_PLATFORMS.map((item, index) => {
            const selected = platform === item;
            return (
              <button
                key={item}
                ref={(node) => {
                  tabRefs.current[item] = node;
                }}
                id={`site-download-tab-${item}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={platform ? "site-download-panel" : undefined}
                tabIndex={selected || (platform === null && index === 0) ? 0 : -1}
                className={styles.tab}
                onClick={() => setPlatform(item)}
                onKeyDown={(event) => handleTabKeyDown(event, item)}
              >
                {SITE_PLATFORM_LABELS[item]}
              </button>
            );
          })}
        </div>

        {!platform || !platformDownload ? (
          <p className={styles.gate} role="status">
            {copy.choosePlatform}
          </p>
        ) : (
          <div
            id="site-download-panel"
            role="tabpanel"
            aria-labelledby={`site-download-tab-${platform}`}
            className={styles.panel}
          >
            {macPackage ? (
              <>
                <a
                  className={styles.primary}
                  href={macPackage.asset.href}
                  download={macPackage.asset.fileName}
                  aria-describedby="site-download-mac-compatibility"
                >
                  {copy.downloadMac}
                  <ArrowDownTrayIcon className={styles.downloadIcon} aria-hidden />
                </a>
                <p id="site-download-mac-compatibility" className={styles.meta}>
                  {copy.macCompatibility}
                </p>
                <p className={styles.packageMeta}>
                  {macPackage.detail} · {versionLabel(platformDownload.version)}
                  {matchingArchitecture === macPackage.id && (
                    <span className={styles.deviceMatch}>{copy.forThisDevice}</span>
                  )}
                </p>
              </>
            ) : architectureOptions.length > 0 ? (
              <>
                <ul className={styles.packages}>
                  {architectureOptions.map((option) => {
                    const { device, name } = copy.architecture[option.id];
                    const windowsVersion =
                      option.id === "arm64"
                        ? windowsAssets?.arm64?.version
                        : windowsAssets?.x64?.version;
                    const version =
                      platform === "windows" ? windowsVersion : platformDownload.version;
                    return (
                      <li key={option.id}>
                        <a
                          className={styles.package}
                          href={option.asset.href}
                          download={option.asset.fileName}
                        >
                          <span className={styles.packageTitle}>
                            {device}
                            <ArrowDownTrayIcon className={styles.downloadIcon} aria-hidden />
                          </span>
                          <span className={styles.packageMeta}>
                            {name} · {option.detail} · {versionLabel(version)}
                          </span>
                          {matchingArchitecture === option.id && (
                            <span className={styles.deviceMatch}>{copy.forThisDevice}</span>
                          )}
                        </a>
                      </li>
                    );
                  })}
                </ul>
                <p className={styles.meta}>
                  {platform === "windows" ? (
                    copy.windowsArchitectureHelp
                  ) : (
                    <>
                      {linuxHelpBefore}
                      <code>uname -m</code>
                      {linuxHelpAfter}
                    </>
                  )}
                </p>
              </>
            ) : (
              <p className={styles.gate} role="status">
                {copy.noBuild}
              </p>
            )}

            {missingWindowsArm && (
              <p className={styles.meta} role="status">
                {windowsChecked ? copy.windowsArmMissing : copy.windowsArmChecking}
              </p>
            )}

            {install ? (
              <div className={styles.installArea}>
                <p className={styles.installTitle}>{install.title}</p>
                <div className={styles.commandBar}>
                  <code className={styles.commandText} tabIndex={0}>
                    {install.command}
                  </code>
                  <CopyButton value={install.command} label={install.title} copy={copy} />
                </div>
                {install.extra ? (
                  <details key={platform} className={styles.extra}>
                    <summary className={styles.extraSummary}>
                      <span>{install.extra.title}</span>
                      <span className={styles.chevron} aria-hidden="true" />
                    </summary>
                    <div className={styles.commandBar}>
                      <code className={styles.commandText} tabIndex={0}>
                        {install.extra.command}
                      </code>
                      <CopyButton
                        value={install.extra.command}
                        label={install.extra.title}
                        copy={copy}
                      />
                    </div>
                  </details>
                ) : null}
              </div>
            ) : null}

            <div className={styles.links}>
              <a href={catalog.desktopPackagesUrl} target="_blank" rel="noreferrer">
                {copy.releaseHistory}
              </a>
              <a href={catalog.allPackagesUrl} target="_blank" rel="noreferrer">
                {copy.allReleases}
              </a>
            </div>
          </div>
        )}

        {!platform ? (
          <div className={styles.links}>
            <a href={catalog.allPackagesUrl} target="_blank" rel="noreferrer">
              {copy.allReleases}
            </a>
          </div>
        ) : null}
      </div>
    </section>
  );
}
