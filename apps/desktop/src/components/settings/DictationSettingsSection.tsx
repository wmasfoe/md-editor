/**
 * @fileoverview 「设置 → 编辑器 → 语音输入」卡片（仅 macOS 桌面端 / e2e 桥启用时挂载）。
 *
 * 职责边界很清楚：**配置与授权入口归设置页**，运行会话归 `DictationRuntimeHost`。
 * 因此这里只做三件事：
 * 1. 长按正文听写开关 —— 打开即发起系统授权，只有真正拿到 `ready` 才把草稿置为
 *    `enabled: true`；被拒 / 不支持 / 不可用则保持关闭并给出原因 + 重试；
 * 2. 听写语言选择 —— 显式选择写进草稿，`null` 跟随界面语言；
 * 3. 权限状态行 —— 未请求过只解释「开启会要求什么」，失败才给原因 + 重试。
 *
 * 关键不变量：**草稿里的 `enabled` 永远等于「已授权且用户要求启用」**。授权在途时
 * 界面用 `enablePending` 显示成开启态，但草稿仍为 `false`，所以用户此时点保存不会
 * 把一个未授权的开关写进配置。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import type { AppDictationSettings, AppDictationLocale } from "../../app/settings/app-settings";
import { resolveDictationLocale } from "../../dictation/locale";
import { loadDictationBridge } from "../../dictation/platform";
import { probeDictationPermission } from "../../dictation/permission-probe";
import { dictationNeedsRetry, dictationPermissionCopy } from "../../dictation/messages";
import type {
  DictationBridge,
  DictationErrorCode,
  DictationLocale,
  DictationPermissionStatus,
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

const UNKNOWN: PermissionSnapshot = { status: "unknown", errorCode: null };

export function DictationSettingsSection({ settings, onChange }: DictationSettingsSectionProps) {
  const { t, i18n } = useTranslation();
  const [bridge, setBridge] = useState<DictationBridge | null>(null);
  const [permission, setPermission] = useState<PermissionSnapshot>(UNKNOWN);
  const [requested, setRequested] = useState(false);
  const [enablePending, setEnablePending] = useState(false);
  const [readyNotice, setReadyNotice] = useState(false);

  // 每次显式请求一个序号：取消（关掉开关）或切换语言时递增，迟到的结果直接丢弃。
  const requestSeqRef = useRef(0);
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (readyTimerRef.current !== null) {
        clearTimeout(readyTimerRef.current);
        readyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadDictationBridge()
      .then((loaded) => {
        if (!cancelled) setBridge(loaded);
      })
      .catch(() => {
        if (!cancelled) setBridge(null);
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
      const seq = ++requestSeqRef.current;
      if (mountedRef.current) setPermission({ status: "checking", errorCode: null });
      const { status, failureCode } = await probeDictationPermission(target, {
        locale,
        requestAccess,
      });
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

  // 首次挂载 + 重新显示 + 窗口 focus：被动检查一次，确保从 macOS 系统设置改完权限回来能及时刷新。
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    const recheck = () => {
      if (cancelled) return;
      void probe(resolveDictationLocale(settings.locale, uiLocale), false);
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
    // `settings.locale` 变化会由下面的语言切换路径主动重查，这里只负责挂载与窗口事件。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, probe, uiLocale]);

  /** 关掉开关：立刻取消在途授权、清掉提示，草稿置为关闭。 */
  const disable = useCallback(() => {
    requestSeqRef.current += 1;
    setEnablePending(false);
    setReadyNotice(false);
    if (readyTimerRef.current !== null) {
      clearTimeout(readyTimerRef.current);
      readyTimerRef.current = null;
    }
    setPermission((current) =>
      current.status === "checking" ? { status: "unknown", errorCode: null } : current,
    );
    if (draftRef.current.enabled) emit({ ...draftRef.current, enabled: false });
  }, [emit]);

  /**
   * 打开开关：先请求授权，只有 `ready` 才把草稿置为开启。
   *
   * 授权失败时保持关闭（草稿不动），让权限行显示原因与「重试」——用户能看到
   * 「开关没开」和「为什么没开」，而不是一个假装打开实则无效的开关。
   */
  const enable = useCallback(async () => {
    setReadyNotice(false);
    setEnablePending(true);
    setRequested(true);
    const status = await probe(effectiveLocale, true);
    if (!mountedRef.current) return;
    setEnablePending(false);
    // `null` = 这次授权已被取消（用户关掉了开关）：保持关闭，什么都不做。
    if (status === "ready") {
      emit({ ...draftRef.current, enabled: true });
      showReadyNotice();
    }
  }, [effectiveLocale, emit, probe, showReadyNotice]);

  const handleToggle = useCallback(
    (checked: boolean) => {
      if (checked) void enable();
      else disable();
    },
    [disable, enable],
  );

  const handleLocaleChange = useCallback(
    (next: AppDictationLocale) => {
      emit({ ...draftRef.current, locale: next });
      // 正在等授权就按新语言重新请求；否则只被动检查新语言的可用性。
      if (enablePending) {
        setReadyNotice(false);
        setRequested(true);
        void probe(next, true).then((status) => {
          if (!mountedRef.current) return;
          setEnablePending(false);
          if (status === "ready") {
            emit({ ...draftRef.current, locale: next, enabled: true });
            showReadyNotice();
          }
        });
        return;
      }
      void probe(next, false);
    },
    [emit, enablePending, probe, showReadyNotice],
  );

  /** 「允许听写」/「重试」：只更新权限，不改开关（开关由用户自己决定）。 */
  const handleRequestAccess = useCallback(() => {
    setRequested(true);
    void probe(effectiveLocale, true).then((status) => {
      if (mountedRef.current && status === "ready") showReadyNotice();
    });
  }, [effectiveLocale, probe, showReadyNotice]);

  const status = permission.status;
  // 已开启的配置意味着用户此前授权成功过：此刻再出现失败态就是「权限被撤销」，
  // 必须像主动授权失败一样给出原因与重试，而不是退回未请求前的说明文案。
  const treatedAsRequested = requested || settings.enabled;
  const showRetry = dictationNeedsRetry(status, treatedAsRequested);
  const showAllow = !treatedAsRequested && status !== "ready" && status !== "checking";
  // 常态已就绪且没有提示时安静不显示状态行。
  const showStatusRow = status !== "ready" || readyNotice;
  const permissionTone = showRetry ? "problem" : "info";
  const statusText = readyNotice
    ? t("editor.dictation.permission.readyNotice")
    : dictationPermissionCopy(status, treatedAsRequested);
  // 授权在途时开关显示为开启，但草稿仍是关闭的：视觉与语义在这里显式分开。
  const enabledShown = settings.enabled || enablePending;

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

        <label htmlFor="dictation-language" className={settingsFieldRowClassName}>
          <span className={settingsFieldLabelClassName}>{t("editor.dictation.languageLabel")}</span>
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

        {showStatusRow ? (
          <div className={settingsRowClassName}>
            <p
              data-testid="dictation-permission-status"
              role="status"
              data-tone={permissionTone}
              className={`m-0 min-w-0 flex-1 text-[11.5px] leading-[1.5] ${
                permissionTone === "problem"
                  ? "text-[var(--theme-control-subtle)]"
                  : "text-[var(--theme-muted)]"
              }`}
            >
              {statusText}
            </p>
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
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default DictationSettingsSection;
