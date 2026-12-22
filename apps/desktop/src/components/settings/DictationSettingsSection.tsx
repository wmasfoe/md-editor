/**
 * @fileoverview 「设置 → 编辑器 → 语音输入」卡片（仅 macOS 桌面端 / e2e 桥启用时挂载）。
 *
 * 职责边界很清楚：**配置与授权入口归设置页**，运行会话归 `DictationRuntimeHost`。
 * 因此这里只做四件事：
 * 1. 长按正文听写开关 —— 打开即发起系统授权，只有真正拿到 `ready` 才把草稿置为
 *    `enabled: true`；被拒 / 不支持 / 不可用 / 缺包则保持关闭并给出原因 + 重试；
 * 2. 听写语言选择 —— 显式选择写进草稿，`null` 跟随界面语言；
 * 3. 权限状态行 —— 未请求过只解释「开启会要求什么」，失败才给原因 + 重试；
 * 4. macOS 26+ 本机听写模型下载 —— 只有用户显式启用、显式换语言或手动重试才调用
 *    `downloadResources`；普通被动状态查询与正文长按绝不会触发下载。
 *
 * 关键不变量：**草稿里的 `enabled` 永远等于「已授权且用户要求启用」**。授权/下载在途时
 * 界面用 `enablePending` 显示成开启态，但草稿仍为 `false`，所以用户此时点保存不会
 * 把一个未授权或模型未就绪的开关写进配置。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import {
  SettingsCheckboxSwitch,
  SettingsDisclosure,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowDividerClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import type { AppDictationSettings, AppDictationLocale } from "../../app/settings/app-settings";
import { resolveDictationLocale } from "../../dictation/locale";
import { loadDictationBridge } from "../../dictation/platform";
import { probeDictationPermission } from "../../dictation/permission-probe";
import { normalizeDictationErrorCode } from "../../dictation/errors";
import { createDictationRequestId } from "../../dictation/request-id";
import {
  dictationNeedsRetry,
  dictationPermissionCopy,
  failureCopy,
} from "../../dictation/messages";
import type {
  DictationBridge,
  DictationErrorCode,
  DictationLocale,
  DictationPermissionStatus,
  DictationSystemSettingsTarget,
} from "../../dictation/types";

/** 就绪提示停留时长：与运行宿主里的同类提示保持一致的短促节奏。 */
const READY_NOTICE_MS = 2800;

export interface DictationSettingsSectionProps {
  /** 设置草稿（受控）；只有授权成功才会被置为 `enabled: true`。 */
  readonly settings: AppDictationSettings;
  readonly onChange: (next: AppDictationSettings) => void;
}

interface PermissionSnapshot {
  readonly status: DictationPermissionStatus;
  readonly errorCode: DictationErrorCode | null;
}

interface ResourceSnapshot {
  readonly phase: "idle" | "downloading" | "failed";
  readonly fraction: number | null;
  readonly errorCode: DictationErrorCode | null;
}

const UNKNOWN: PermissionSnapshot = { status: "unknown", errorCode: null };
const RESOURCE_IDLE: ResourceSnapshot = { phase: "idle", fraction: null, errorCode: null };

export function DictationSettingsSection({ settings, onChange }: DictationSettingsSectionProps) {
  const { t, i18n } = useTranslation();
  const [bridge, setBridge] = useState<DictationBridge | null>(null);
  const [permission, setPermission] = useState<PermissionSnapshot>(UNKNOWN);
  const [resource, setResource] = useState<ResourceSnapshot>(RESOURCE_IDLE);
  const [requested, setRequested] = useState(false);
  const [enablePending, setEnablePending] = useState(false);
  const [explicitCheckPending, setExplicitCheckPending] = useState(false);
  const [readyNotice, setReadyNotice] = useState(false);

  // 每次显式请求一个序号：取消（关掉开关）或切换语言时递增，迟到的结果直接丢弃。
  const requestSeqRef = useRef(0);
  /**
   * 当前最新的「显式授权」请求序号（`requestAccess: true`，即会弹系统授权框的那次）。
   *
   * 为什么需要它：macOS 的 TCC 授权框关闭后焦点回到设置窗口会立刻触发 `focus`，
   * 而 `focus` 上的被动重查会自增序号、把在途的显式授权顶掉——结果就是用户点了
   * 「允许」、授权其实成功了，开关却没打开。被动重查看到这里仍有在途显式请求时
   * 必须直接跳过，绝不打断显式授权。
   */
  const explicitProbeSeqRef = useRef<number | null>(null);
  /**
   * 一次显式流程（授权 + 可选的模型下载 + 复检）的序号；整个流程完成前，被动
   * focus 重查必须让位，流程被关闭开关 / 换语言 / 卸载作废后迟到回调不得回写。
   */
  const flowSeqRef = useRef(0);
  const explicitFlowRef = useRef(0);
  const bridgeRef = useRef<DictationBridge | null>(null);
  const activeDownloadRef = useRef<{ readonly requestId: number; readonly flowId: number } | null>(
    null,
  );
  const readyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  /**
   * 最新草稿的本地副本。
   *
   * 一次交互里可能连着发两次变更（切语言 + 授权成功开启），而父组件的 props 要到下一次
   * 渲染才更新。只用 props 拼补丁会把中间那次变更覆盖掉，所以变更都基于这份副本组合。
   */
  const draftRef = useRef(settings);

  const uiLocale = i18n.language || "zh";
  const effectiveLocale = resolveDictationLocale(settings.locale, uiLocale);

  useEffect(() => {
    draftRef.current = settings;
  }, [settings]);

  const emit = useCallback(
    (next: AppDictationSettings) => {
      draftRef.current = next;
      onChange(next);
    },
    [onChange],
  );

  /** Requests native cancellation for the active explicit download, if any. */
  const cancelActiveDownload = useCallback(() => {
    const active = activeDownloadRef.current;
    if (!active) return;
    activeDownloadRef.current = null;
    try {
      const result = bridgeRef.current?.cancelDownloadResources?.({ requestId: active.requestId });
      if (result !== undefined && typeof result.catch === "function") {
        void result.catch(() => {});
      }
    } catch {
      // Cancellation is best-effort and must never break the settings page.
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 关闭设置页后，按请求 ID 取消在途原生下载；迟到结果也不得回写旧状态。
      cancelActiveDownload();
      flowSeqRef.current += 1;
      explicitFlowRef.current = 0;
      if (readyTimerRef.current !== null) {
        clearTimeout(readyTimerRef.current);
        readyTimerRef.current = null;
      }
    };
  }, [cancelActiveDownload]);

  useEffect(() => {
    let cancelled = false;
    void loadDictationBridge()
      .then((loaded) => {
        if (!cancelled) {
          bridgeRef.current = loaded;
          setBridge(loaded);
        }
      })
      .catch(() => {
        if (!cancelled) {
          bridgeRef.current = null;
          setBridge(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const showReadyNotice = useCallback(() => {
    setReadyNotice(true);
    if (readyTimerRef.current !== null) clearTimeout(readyTimerRef.current);
    readyTimerRef.current = setTimeout(() => {
      readyTimerRef.current = null;
      if (mountedRef.current) setReadyNotice(false);
    }, READY_NOTICE_MS);
  }, []);

  const isFlowCurrent = useCallback(
    (flowId: number) => mountedRef.current && flowSeqRef.current === flowId,
    [],
  );

  const finishFlow = useCallback((flowId: number) => {
    if (flowSeqRef.current === flowId && explicitFlowRef.current === flowId) {
      explicitFlowRef.current = 0;
    }
  }, []);

  /**
   * 探测权限。`requestAccess` 为真才会弹系统授权框。
   *
   * 返回 `null` 表示这次请求**已被取消或被更新的请求取代**（用户关掉了开关、切了语言）：
   * 调用方必须放弃后续动作，否则迟到的 `ready` 会把用户刚关掉的开关重新打开。
   * 其余情况返回真实结论，让开关 / 允许按钮 / 重试各自决定后续语义。
   */
  const probe = useCallback(
    async (
      locale: DictationLocale,
      requestAccess: boolean,
    ): Promise<DictationPermissionStatus | null> => {
      const target = bridge;
      if (!target) {
        if (mountedRef.current) setPermission({ status: "unavailable", errorCode: null });
        return "unavailable";
      }
      // 被动探测永远让位给在途的显式授权（唯一的不变量收在这里，所有被动调用方都受保护）：
      // 它一旦自增序号就会把显式请求顶掉，让「用户点了允许却打不开开关」重现。
      if (!requestAccess && explicitProbeSeqRef.current !== null) return null;
      const seq = ++requestSeqRef.current;
      // 显式授权在途期间，窗口 focus / 设置窗口重新显示都不得插入被动重查。
      if (requestAccess) explicitProbeSeqRef.current = seq;
      if (mountedRef.current) setPermission({ status: "checking", errorCode: null });
      const { status, failureCode } = await probeDictationPermission(target, {
        locale,
        requestAccess,
      });
      // 只有仍然是「最新那次显式请求」时才清标记，避免把后来者的在途状态误清掉。
      if (explicitProbeSeqRef.current === seq) explicitProbeSeqRef.current = null;
      if (!mountedRef.current || seq !== requestSeqRef.current) {
        // 已被取消（关掉开关）或已被更新的请求取代：不覆盖界面状态，也不让调用方继续。
        return null;
      }
      setPermission({
        status: status === "unavailable" && failureCode !== null ? "failed" : status,
        errorCode: failureCode,
      });
      return status;
    },
    [bridge],
  );

  /**
   * 显式下载当前语言缺失的本机听写模型并复检状态。
   *
   * 只由显式启用 / 换语言 / 重试调用；任何迟到 progress、完成或失败都会先检查
   * flowId 是否仍是当前流程，并只在组件仍挂载时写回状态。
   */
  const downloadForFlow = useCallback(
    async (locale: DictationLocale, flowId: number): Promise<DictationPermissionStatus | null> => {
      if (!isFlowCurrent(flowId)) return null;
      const target = bridge;
      if (!target?.downloadResources) {
        setResource({
          phase: "failed",
          fraction: null,
          errorCode: "resourceDownloadFailed",
        });
        return null;
      }
      // Supersede any previous explicit download by request id before starting.
      cancelActiveDownload();
      const requestId = createDictationRequestId();
      activeDownloadRef.current = { requestId, flowId };
      setResource({ phase: "downloading", fraction: null, errorCode: null });
      try {
        await target.downloadResources({
          requestId,
          locale,
          onProgress: (progress) => {
            if (!isFlowCurrent(flowId) || activeDownloadRef.current?.requestId !== requestId) {
              return;
            }
            setResource((previous) => {
              if (previous.phase !== "downloading") return previous;
              const fraction = progress.fraction;
              if (previous.fraction === fraction) return previous;
              return { phase: "downloading", fraction, errorCode: null };
            });
          },
        });
      } catch (error) {
        if (activeDownloadRef.current?.requestId === requestId) {
          activeDownloadRef.current = null;
        }
        if (!isFlowCurrent(flowId)) return null;
        setResource({
          phase: "failed",
          fraction: null,
          errorCode: normalizeDictationErrorCode(error),
        });
        return null;
      }
      if (activeDownloadRef.current?.requestId === requestId) {
        activeDownloadRef.current = null;
      }
      if (!isFlowCurrent(flowId)) return null;
      setResource(RESOURCE_IDLE);
      // 下载完成后以 prepare 的权威状态为准，避免只看单一枚举误判资源。
      return await probe(locale, false);
    },
    [bridge, cancelActiveDownload, isFlowCurrent, probe],
  );

  // 首次挂载 + 重新显示 + 窗口 focus：被动检查一次，确保从 macOS 系统设置改完权限回来能及时刷新。
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    const recheck = () => {
      if (cancelled) return;
      // 显式流程（授权 / 下载 / 复检）在途时不插入被动重查。
      if (explicitFlowRef.current !== 0 || explicitProbeSeqRef.current !== null) return;
      // 读最新草稿而不是闭包里的 props：切语言后再触发 focus 必须用新语言探测。
      void probe(resolveDictationLocale(draftRef.current.locale, uiLocale), false);
    };
    recheck();
    window.addEventListener("focus", recheck, false);
    let stopShown: (() => void) | undefined;
    void import("../../desktop/settings-window")
      .then((module) => {
        if (cancelled) return;
        stopShown = module.listenToSettingsWindowShown(recheck);
      })
      .catch(() => {
        // 非 Tauri（浏览器 / e2e）没有独立设置窗口，靠 focus 已经足够。
      });
    return () => {
      cancelled = true;
      window.removeEventListener("focus", recheck, false);
      stopShown?.();
    };
    // 语言切换由 handleLocaleChange 主动重查，这里只负责挂载与窗口事件；
    // 探测语言从 `draftRef` 现读，因此不需要把 `settings.locale` 放进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, probe, uiLocale]);

  /** 关掉开关：立刻取消在途授权/下载，清掉提示，草稿置为关闭。 */
  const disable = useCallback(() => {
    cancelActiveDownload();
    flowSeqRef.current += 1;
    explicitFlowRef.current = 0;
    requestSeqRef.current += 1;
    // 取消在途授权的同时清掉显式标记，否则之后的 focus 重查会被永久跳过。
    explicitProbeSeqRef.current = null;
    setEnablePending(false);
    setExplicitCheckPending(false);
    setReadyNotice(false);
    setResource(RESOURCE_IDLE);
    if (readyTimerRef.current !== null) {
      clearTimeout(readyTimerRef.current);
      readyTimerRef.current = null;
    }
    setPermission((current) =>
      current.status === "checking" ? { status: "unknown", errorCode: null } : current,
    );
    if (draftRef.current.enabled) emit({ ...draftRef.current, enabled: false });
  }, [cancelActiveDownload, emit]);

  /**
   * 打开开关：先请求授权，只有 `ready` 才把草稿置为开启。
   *
   * 授权失败时保持关闭（草稿不动），让权限行显示原因与「重试」——用户能看到
   * 「开关没开」和「为什么没开」，而不是一个假装打开实则无效的开关。
   * macOS 26+ 缺模型时仅在这次显式启用流程内触发下载，完成后复检成功才开启。
   */
  const enable = useCallback(async () => {
    cancelActiveDownload();
    setReadyNotice(false);
    setExplicitCheckPending(false);
    setEnablePending(true);
    setRequested(true);
    const flowId = ++flowSeqRef.current;
    explicitFlowRef.current = flowId;
    setResource(RESOURCE_IDLE);
    try {
      let status = await probe(effectiveLocale, true);
      if (!isFlowCurrent(flowId) || status === null) return;
      if (status === "resourcesRequired") {
        status = await downloadForFlow(effectiveLocale, flowId);
        if (!isFlowCurrent(flowId)) return;
        if (status === null) {
          // Download failed while this flow is still current: keep the switch off.
          setEnablePending(false);
          return;
        }
      }
      if (!isFlowCurrent(flowId)) return;
      setEnablePending(false);
      if (status === "ready") {
        emit({ ...draftRef.current, enabled: true });
        showReadyNotice();
      }
    } finally {
      finishFlow(flowId);
    }
  }, [
    cancelActiveDownload,
    downloadForFlow,
    effectiveLocale,
    emit,
    finishFlow,
    isFlowCurrent,
    probe,
    showReadyNotice,
  ]);

  const handleToggle = useCallback(
    (checked: boolean) => {
      if (checked) void enable();
      else disable();
    },
    [disable, enable],
  );

  /**
   * 触感开关只改草稿，不走授权重新探测：保存/取消与跨窗口同步由外层统一处理。
   * 仅当用户主动从关切到开时播放一次 dictationStart 作为即时手感预览。
   */
  const handleHapticToggle = useCallback(
    (checked: boolean) => {
      const wasEnabled = draftRef.current.hapticFeedback;
      emit({ ...draftRef.current, hapticFeedback: checked });
      if (!checked || wasEnabled) return;
      try {
        const result = bridge?.haptic?.("dictationStart");
        if (result !== undefined && typeof result.catch === "function") {
          void result.catch(() => {});
        }
      } catch {
        // Best-effort preview: never break the settings page.
      }
    },
    [bridge, emit],
  );

  const handleLocaleChange = useCallback(
    (next: AppDictationLocale) => {
      cancelActiveDownload();
      emit({ ...draftRef.current, locale: next });
      setReadyNotice(false);
      setExplicitCheckPending(!enablePending);
      const flowId = ++flowSeqRef.current;
      explicitFlowRef.current = flowId;
      setResource(RESOURCE_IDLE);
      // 正在等授权就按新语言重新请求；否则只被动检查新语言的可用性。
      if (enablePending) {
        setRequested(true);
        void (async () => {
          try {
            let status = await probe(next, true);
            if (!isFlowCurrent(flowId) || status === null) return;
            if (status === "resourcesRequired") {
              status = await downloadForFlow(next, flowId);
              if (!isFlowCurrent(flowId)) return;
              if (status === null) {
                setEnablePending(false);
                return;
              }
            }
            if (!isFlowCurrent(flowId)) return;
            setEnablePending(false);
            if (status === "ready") {
              emit({ ...draftRef.current, locale: next, enabled: true });
              showReadyNotice();
            }
          } finally {
            finishFlow(flowId);
          }
        })();
        return;
      }
      void (async () => {
        try {
          let status = await probe(next, false);
          if (!isFlowCurrent(flowId) || status === null) return;
          if (status === "resourcesRequired") {
            // 显式换语言是允许触发下载的唯一入口之一；普通被动检查不走到这里。
            setRequested(true);
            status = await downloadForFlow(next, flowId);
            if (!isFlowCurrent(flowId) || status === null) return;
          }
        } finally {
          if (isFlowCurrent(flowId)) setExplicitCheckPending(false);
          finishFlow(flowId);
        }
      })();
    },
    [
      cancelActiveDownload,
      downloadForFlow,
      emit,
      enablePending,
      finishFlow,
      isFlowCurrent,
      probe,
      showReadyNotice,
    ],
  );

  /** 「允许听写」/「重试」：只更新权限（缺包时显式下载），不改开关（开关由用户自己决定）。 */
  const handleRequestAccess = useCallback(() => {
    cancelActiveDownload();
    setReadyNotice(false);
    setRequested(true);
    setExplicitCheckPending(true);
    const flowId = ++flowSeqRef.current;
    explicitFlowRef.current = flowId;
    setResource(RESOURCE_IDLE);
    void (async () => {
      try {
        let status = await probe(effectiveLocale, true);
        if (!isFlowCurrent(flowId) || status === null) return;
        if (status === "resourcesRequired") {
          status = await downloadForFlow(effectiveLocale, flowId);
          if (!isFlowCurrent(flowId) || status === null) return;
        }
        if (!isFlowCurrent(flowId)) return;
        if (status === "ready") showReadyNotice();
      } finally {
        if (isFlowCurrent(flowId)) setExplicitCheckPending(false);
        finishFlow(flowId);
      }
    })();
  }, [
    cancelActiveDownload,
    downloadForFlow,
    effectiveLocale,
    finishFlow,
    isFlowCurrent,
    probe,
    showReadyNotice,
  ]);

  /** Best-effort jump to a whitelisted macOS System Settings pane. */
  const openSystemSettings = useCallback(
    (target: DictationSystemSettingsTarget) => {
      try {
        const result = bridge?.openSystemSettings?.(target);
        if (result !== undefined && typeof result.catch === "function") {
          void result.catch(() => {});
        }
      } catch {
        // Opening System Settings must never break the settings page.
      }
    },
    [bridge],
  );

  const status = permission.status;
  const downloadingResources = resource.phase === "downloading";
  const resourceFailed = resource.phase === "failed";
  // 已开启的配置意味着用户此前授权成功过：此刻再出现失败态就是「权限被撤销」，
  // 必须像主动授权失败一样给出原因与重试，而不是退回未请求前的说明文案。
  const treatedAsRequested = requested || settings.enabled;
  const showRetry =
    !downloadingResources && (resourceFailed || dictationNeedsRetry(status, treatedAsRequested));
  // 系统级权限/听写问题在设置页也能一键直达对应 macOS 系统设置面板
  // （应用内授权/语言问题、新的 SpeechAnalyzer 状态及下载失败没有可打开的对应面板）。
  const systemSettingsTarget: DictationSystemSettingsTarget | null =
    downloadingResources || resourceFailed
      ? null
      : status === "unavailable"
        ? "dictation"
        : status === "microphoneDenied"
          ? "microphone"
          : status === "speechDenied"
            ? "speechRecognition"
            : null;
  const showOpenSystemSettings = showRetry && systemSettingsTarget !== null;
  const showAllow =
    !downloadingResources &&
    !resourceFailed &&
    !treatedAsRequested &&
    status !== "ready" &&
    status !== "checking";
  // 常态已就绪且没有提示/下载时安静不显示状态行。
  const showStatusRow = status !== "ready" || readyNotice || resource.phase !== "idle";
  const permissionTone = showRetry ? "problem" : "info";
  const progressPercent = resource.fraction === null ? null : Math.round(resource.fraction * 100);
  const statusText = downloadingResources
    ? progressPercent === null
      ? t("editor.dictation.resources.waiting")
      : t("editor.dictation.resources.downloading", { progress: progressPercent })
    : resourceFailed
      ? resource.errorCode === "timeout"
        ? t("editor.dictation.resources.timeout")
        : failureCopy(resource.errorCode ?? "resourceDownloadFailed")
      : readyNotice
        ? t("editor.dictation.permission.readyNotice")
        : dictationPermissionCopy(status, treatedAsRequested);
  // 授权/下载在途时开关显示为开启，但草稿仍是关闭的：视觉与语义在这里显式分开。
  const enabledShown = settings.enabled || enablePending;
  /**
   * 渐进披露：关闭且无异常时只保留主开关行，收起语言 / 触感 / 状态；
   * 已开启、正在开启/下载、授权失败或下载失败时展开（就绪提示短暂展示后随关闭收起）。
   */
  const hasAuthError = treatedAsRequested && dictationNeedsRetry(status, true);
  const detailsExpanded =
    settings.enabled ||
    enablePending ||
    explicitCheckPending ||
    downloadingResources ||
    resourceFailed ||
    readyNotice ||
    hasAuthError;

  return (
    <section
      id="editor-dictation-section"
      data-testid="dictation-settings-section"
      className={settingsModuleClassName}
      aria-labelledby="editor-dictation-title"
    >
      <h2 id="editor-dictation-title" className={settingsSectionTitleClassName}>
        {t("editor.dictation.popoverTitle")}
      </h2>
      <p className={settingsDescriptionClassName}>{t("editor.dictation.popoverSubtitle")}</p>

      <div className={settingsCardClassName}>
        <label className={`${settingsRowClassName} cursor-pointer`}>
          <span className="min-w-0 flex-1">
            <span className={settingsFieldLabelClassName}>
              {t("editor.dictation.bodyLongPressLabel")}
            </span>
            <span className={`block ${settingsRowDescClassName}`}>
              {t("editor.dictation.bodyLongPressDescription")}
            </span>
          </span>
          <SettingsCheckboxSwitch
            checked={enabledShown}
            onChange={handleToggle}
            // 授权在途时**不能**禁用：用户必须能立刻关掉开关来取消这次系统授权请求。
            testId="dictation-enabled-toggle"
            ariaLabel={t("editor.dictation.bodyLongPressLabel")}
          />
        </label>

        <SettingsDisclosure
          open={detailsExpanded}
          className={settingsRowDividerClassName}
          testId="dictation-settings-disclosure"
        >
          <label htmlFor="dictation-language" className={settingsFieldRowClassName}>
            <span className={settingsFieldLabelClassName}>
              {t("editor.dictation.languageLabel")}
            </span>
            <span className={settingsFieldControlClassName}>
              <select
                id="dictation-language"
                data-testid="dictation-language"
                className={settingsInputClassName}
                value={effectiveLocale}
                onChange={(event) => handleLocaleChange(event.target.value as AppDictationLocale)}
              >
                <option value="zh-CN">{t("editor.dictation.languageZh")}</option>
                <option value="en-US">{t("editor.dictation.languageEn")}</option>
              </select>
            </span>
          </label>

          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("editor.dictation.hapticLabel")}
              </span>
              <span className={`block ${settingsRowDescClassName}`}>
                {t("editor.dictation.hapticDescription")}
              </span>
            </span>
            <SettingsCheckboxSwitch
              checked={settings.hapticFeedback}
              onChange={handleHapticToggle}
              testId="dictation-haptic-toggle"
              ariaLabel={t("editor.dictation.hapticLabel")}
            />
          </label>

          {showStatusRow ? (
            <div className={settingsRowClassName}>
              <p
                data-testid="dictation-permission-status"
                role="status"
                aria-busy={
                  downloadingResources || status === "checking" || explicitCheckPending
                    ? true
                    : undefined
                }
                data-tone={permissionTone}
                className={`m-0 min-w-0 flex-1 text-[11.5px] leading-[1.5] ${
                  permissionTone === "problem"
                    ? "text-[var(--theme-control-subtle)]"
                    : "text-[var(--theme-muted)]"
                }`}
              >
                {statusText}
              </p>
              {downloadingResources && progressPercent !== null ? (
                <div
                  role="progressbar"
                  data-testid="dictation-resource-progress"
                  aria-label={t("editor.dictation.resources.progressAria")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progressPercent}
                  aria-valuetext={`${progressPercent}%`}
                  className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-[var(--theme-border)]"
                >
                  <div
                    className="h-full bg-[var(--theme-primary)]"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              ) : null}
              {showAllow ? (
                <button
                  type="button"
                  data-testid="dictation-allow"
                  className={settingsSmallButtonClassName}
                  onClick={handleRequestAccess}
                >
                  {t("editor.dictation.allow")}
                </button>
              ) : null}
              {showRetry ? (
                <button
                  type="button"
                  data-testid="dictation-retry"
                  className={settingsSmallButtonClassName}
                  onClick={handleRequestAccess}
                >
                  {t("editor.dictation.retry")}
                </button>
              ) : null}
              {showOpenSystemSettings ? (
                <button
                  type="button"
                  data-testid="dictation-open-system-settings"
                  data-system-settings-target={systemSettingsTarget}
                  className={settingsSmallButtonClassName}
                  onClick={() => openSystemSettings(systemSettingsTarget)}
                >
                  {t("editor.dictation.openSystemSettings")}
                </button>
              ) : null}
            </div>
          ) : null}
        </SettingsDisclosure>
      </div>
    </section>
  );
}

export default DictationSettingsSection;
