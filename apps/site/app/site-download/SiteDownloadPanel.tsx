"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { buildDownloadCatalog, getPlatformInstall, listSitePlatforms } from "../../lib/downloads";
import { useDistribution } from "../../lib/distribution/context";
import { isMobilePlatform, SITE_PLATFORM_LABELS, type SitePlatform } from "../../lib/platform";
import { ANDROID_SOURCE_GUIDE_URL, IOS_SOURCE_GUIDE_URL } from "../../lib/site-links";
import {
  fetchWindowsReleaseDownloads,
  type WindowsReleaseDownloads,
} from "../../lib/windows-downloads";
import { CopyButton } from "./CopyButton";
import { getSiteDownloadCopy, resolveSiteDownloadLocale } from "./copy";
import {
  detectPlatformFromClientHint,
  detectPlatformFromUserAgent,
  getArchitectureNotice,
  getArchitectureOptions,
  getMobileFormatDetail,
  getPlatformHistoryUrl,
  getPrimaryDownloadAsset,
  parseHighEntropyArchitecture,
  selectArchitecture,
  type ArchitectureId,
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
 * 平台按系统预选；架构仅在系统可靠给出时预选，否则必须由用户明确选择。
 */
export function SiteDownloadPanel({ locale, latestVersion }: SiteDownloadPanelProps) {
  const { domain } = useDistribution();
  const uiLocale = resolveSiteDownloadLocale(locale);
  const copy = useMemo(() => getSiteDownloadCopy(uiLocale), [uiLocale]);
  const platforms = useMemo(() => listSitePlatforms(), []);
  const tabRefs = useRef<Partial<Record<SitePlatform, HTMLButtonElement | null>>>({});

  const [platform, setPlatform] = useState<SitePlatform | null>(null);
  const [devicePlatform, setDevicePlatform] = useState<SitePlatform | null>(null);
  const [deviceArch, setDeviceArch] = useState<DetectedArchitecture>("unknown");
  const [selectedArchByPlatform, setSelectedArchByPlatform] = useState<
    Partial<Record<SitePlatform, ArchitectureId>>
  >({});
  const [windowsRelease, setWindowsRelease] = useState<{
    domain: string;
    assets: WindowsReleaseDownloads | null;
  }>();

  // 客户端识别系统平台与架构；只有 Chromium 高熵信息明确时才预选架构。
  useEffect(() => {
    const userAgentData = getUserAgentData();
    const detectedPlatform =
      detectPlatformFromClientHint(userAgentData?.platform) ??
      detectPlatformFromUserAgent(navigator.userAgent ?? "");
    setDevicePlatform(detectedPlatform);
    setPlatform((current) => current ?? detectedPlatform);

    let cancelled = false;
    const getHighEntropyValues = userAgentData?.getHighEntropyValues;
    if (!getHighEntropyValues) return;

    void getHighEntropyValues
      .call(userAgentData, ["architecture", "bitness"])
      .then((values) => {
        if (!cancelled) setDeviceArch(parseHighEntropyArchitecture(values));
      })
      .catch(() => {
        // 读取失败时保持 unknown，让用户明确选择架构。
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
  const mobile = platform ? isMobilePlatform(platform) : false;
  const architectureOptions = useMemo(
    () => (platform && platformDownload ? getArchitectureOptions(platformDownload, platform) : []),
    [platform, platformDownload],
  );

  // A different platform tab may be for a different computer.
  const detectedArch = platform === devicePlatform ? deviceArch : "unknown";
  const explicitArch = platform ? selectedArchByPlatform[platform] : undefined;
  const selectedOption = selectArchitecture(
    platform,
    detectedArch,
    architectureOptions,
    explicitArch,
  );
  const notice = getArchitectureNotice({
    platform,
    detected: detectedArch,
    options: architectureOptions,
    selected: selectedOption,
    windowsChecked,
  });
  const activeAsset =
    platform && platformDownload
      ? getPrimaryDownloadAsset(platformDownload, platform, selectedOption)
      : null;

  // macOS 只有 Apple Silicon 一个真实构建：不显示多余单选框，只展示兼容性说明。
  const macCompatibilityOption =
    platform === "macos" && architectureOptions.length === 1 ? architectureOptions[0] : null;
  const showArchitectureSwitch =
    platform !== null && !mobile && platform !== "macos" && architectureOptions.length > 0;
  const confirmCompatibility =
    macCompatibilityOption && !selectedOption && detectedArch === "unknown"
      ? macCompatibilityOption
      : null;

  const displayVersion =
    platformDownload?.version ?? (platform && !mobile ? latestVersion : undefined);
  const versionLabel = displayVersion ? copy.version.replace("{version}", displayVersion) : "";
  const mobileFormat =
    mobile && platformDownload && platform
      ? getMobileFormatDetail(platform, platformDownload.format)
      : undefined;
  const showIosSigningNotice = platform === "ios" && activeAsset !== null;
  const formatDetail = showIosSigningNotice
    ? ""
    : (mobileFormat ??
      selectedOption?.detail ??
      (architectureOptions.length > 0 &&
      architectureOptions.every((option) => option.detail === architectureOptions[0]?.detail)
        ? (architectureOptions[0]?.detail ?? "")
        : ""));
  const macCompatibility =
    macCompatibilityOption && platform
      ? copy.macCompatibility.replace("{arch}", copy.arch[macCompatibilityOption.labelKey])
      : "";
  const install = platform ? getPlatformInstall(platform, uiLocale) : null;
  const historyUrl = platform ? getPlatformHistoryUrl(catalog, platform) : null;

  let gateText: string | null = null;
  if (!platform) {
    gateText = copy.choosePlatform;
  } else if (platformDownload) {
    if (!mobile && architectureOptions.length === 0) {
      gateText = copy.noBuild;
    } else if (!mobile && !selectedOption) {
      if (notice === "macosIntel") gateText = copy.macosIntel;
      else if (notice === "windowsArmChecking") gateText = copy.windowsArmChecking;
      else if (notice === "windowsArmMissing") gateText = copy.windowsArmMissing;
      else if (confirmCompatibility) gateText = copy.architectureHint;
      else if (detectedArch === "unknown") gateText = copy.architectureHint;
      else gateText = copy.chooseArchitecture;
    } else if (!activeAsset) {
      gateText = copy.noBuild;
    }
  }

  const chooseArchitecture = useCallback((nextPlatform: SitePlatform, id: ArchitectureId) => {
    setSelectedArchByPlatform((current) => ({ ...current, [nextPlatform]: id }));
  }, []);

  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, current: SitePlatform) => {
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
      const currentIndex = platforms.indexOf(current);
      let nextIndex = currentIndex;
      if (key === "ArrowLeft" || key === "ArrowUp") {
        nextIndex = (currentIndex - 1 + platforms.length) % platforms.length;
      } else if (key === "ArrowRight" || key === "ArrowDown") {
        nextIndex = (currentIndex + 1) % platforms.length;
      } else if (key === "Home") {
        nextIndex = 0;
      } else {
        nextIndex = platforms.length - 1;
      }
      const nextPlatform = platforms[nextIndex];
      if (!nextPlatform) return;
      setPlatform(nextPlatform);
      tabRefs.current[nextPlatform]?.focus();
    },
    [platforms],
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
          {platforms.map((item, index) => {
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
            {showArchitectureSwitch ? (
              <fieldset
                className={styles.architecture}
                aria-labelledby="site-download-architecture-label"
              >
                <legend id="site-download-architecture-label" className={styles.legend}>
                  {copy.architectureLabel}
                </legend>
                <div className={styles.archOptions}>
                  {architectureOptions.map((option) => (
                    <label key={option.id} className={styles.archOption}>
                      <input
                        type="radio"
                        className={styles.radioInput}
                        name={`site-download-architecture-${platform}`}
                        value={option.id}
                        checked={selectedOption?.id === option.id}
                        onChange={() => chooseArchitecture(platform, option.id)}
                      />
                      <span className={styles.archCard}>{copy.arch[option.labelKey]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}

            {showIosSigningNotice ? (
              <p id="site-download-ios-signing" className={styles.mobileHint}>
                <strong>{mobileFormat}</strong> {copy.iosSigningRequired}
              </p>
            ) : null}

            <div className={styles.actionRow}>
              {activeAsset ? (
                <a
                  className={styles.primary}
                  href={activeAsset.href}
                  download={activeAsset.fileName}
                  aria-describedby={showIosSigningNotice ? "site-download-ios-signing" : undefined}
                >
                  {copy.downloadButton}
                </a>
              ) : (
                <div className={styles.gateGroup}>
                  <p className={styles.gate} role="status">
                    {gateText}
                  </p>
                  {confirmCompatibility && platform ? (
                    <button
                      type="button"
                      className={styles.confirmButton}
                      onClick={() => chooseArchitecture(platform, confirmCompatibility.id)}
                    >
                      {copy.confirmCompatibility}
                    </button>
                  ) : null}
                </div>
              )}
            </div>

            {macCompatibility || formatDetail || versionLabel ? (
              <p className={styles.meta}>
                {macCompatibility ? <span>{macCompatibility}</span> : null}
                {macCompatibility && formatDetail ? <span aria-hidden="true">·</span> : null}
                {formatDetail ? <span>{formatDetail}</span> : null}
                {(macCompatibility || formatDetail) && versionLabel ? (
                  <span aria-hidden="true">·</span>
                ) : null}
                {versionLabel ? <span>{versionLabel}</span> : null}
              </p>
            ) : null}

            {mobile && platformDownload.version ? (
              <p className={styles.mobileHint}>
                {copy.mobileHint}{" "}
                <a
                  href={platform === "ios" ? IOS_SOURCE_GUIDE_URL : ANDROID_SOURCE_GUIDE_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {copy.mobileGuide}
                </a>
              </p>
            ) : null}

            {install ? (
              <div className={styles.installArea}>
                <p className={styles.installTitle}>{install.title}</p>
                <div className={styles.commandBar}>
                  <code className={styles.commandText}>{install.command}</code>
                  <CopyButton value={install.command} label={install.title} copy={copy} />
                </div>
                {install.extra ? (
                  <details key={platform} className={styles.extra}>
                    <summary className={styles.extraSummary}>
                      <span>{install.extra.title}</span>
                      <span className={styles.chevron} aria-hidden="true" />
                    </summary>
                    <div className={styles.commandBar}>
                      <code className={styles.commandText}>{install.extra.command}</code>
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
              {historyUrl ? (
                <a href={historyUrl} target="_blank" rel="noreferrer">
                  {copy.releaseHistory}
                </a>
              ) : null}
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
