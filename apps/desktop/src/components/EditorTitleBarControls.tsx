/**
 * @file EditorTitleBarControls.tsx
 * @module apps/desktop/components/EditorTitleBarControls
 * @description
 * macOS 风格编辑器自定义标题栏控制区组件。
 *
 * 位于主窗口右上角，包含：
 * 1. 软件更新提示与快速升级触发按钮（动态图标）；
 * 2. AI 后台活动指示灯（动态图标，仅在 AI 启用且确有异步任务时出现）；
 * 3. 语音输入活动指示灯（动态图标，仅在已开启听写且正在用麦克风时出现）；
 * 4. 实时文档统计信息微件（字数、行数、字符数切换）；
 * 5. 大纲导航 Popover 弹窗（点击跳转到文档各级标题）；
 * 6. 「更多操作」菜单：关系、导出、版本历史与侧栏显隐。
 *
 * 语音输入**没有**常驻按钮：配置与授权入口在「设置 → 编辑器」，顶栏只在录音期间
 * 亮一个纯状态图标，与 AI 指示灯遵循同一套「先触发者在右、不用不占位」规则。
 */

import { useMemo, useState, type ReactNode } from "react";
import { calculateDocumentMetrics, type DocumentMetrics } from "@md-editor/editor";
import { useTranslation } from "@md-editor/i18n";
import {
  Menu,
  MenuButton,
  MenuItem,
  MenuItems,
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@headlessui/react";
import { useAiActivityStore } from "../app/ai/ai-activity-store";
import { useDynamicTitleBarOrder } from "./useDynamicTitleBarOrder";
import {
  ArrowDownTrayIcon,
  ArrowUpOnSquareIcon,
  ChevronUpDownIcon,
  ClockIcon,
  EllipsisHorizontalIcon,
  ListBulletIcon,
  LockClosedIcon,
  LockOpenIcon,
  MicrophoneIcon,
  RectangleGroupIcon,
  ShareIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
import { getDocumentMetricLabel, type DocumentMetricKind } from "../app/document-metrics";
import { useDocumentEditLocked, useDocumentSnapshot } from "../app/document-store";
import { useAppSettings } from "../app/settings-context";
import { useDocumentUiStore } from "../app/stores/document-ui-store";
import { useDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { useReferenceGraphStore } from "../app/stores/reference-graph-store";
import { useSidebarStore } from "../app/stores/sidebar-store";
import { toggleSidebarVisible } from "../app/controller/sidebar-visibility";
import {
  canCompactUpdateAction,
  isUpdateActionBusy,
  shouldShowEditorUpdateAction,
  updateAccessibleName,
} from "../app/updates/update-status";
import { formatKeymapParts, useEditorUiActions, useEditorUiState } from "@md-editor/app-ui";
import { editorUpdateActionLabel, editorUpdateShortLabel } from "./settings/settingsUtils";
import { cx } from "../lib/cx";
import { TitleBarHintedButton } from "./TitleBarHintedButton";
import { useDictationActivityStore } from "../dictation/activity-store";
import { isDictationPlatformSupported } from "../dictation/platform";
import { SHOW_GRAPH_SHORTCUT } from "../app/runtime/graph-commands";
import { LOCK_DOCUMENT, UNLOCK_DOCUMENT } from "../app/runtime/document-lock-commands";
import { useLinkUpdateStore } from "../app/stores/link-update-store";

/** 标题栏固定图标按钮（常驻可见；动态图标不使用这类槽位）。 */
const titleBarButtonClassName =
  "grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-muted)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]";

/** 支持的文档度量指标列表 */
const documentMetricKinds: readonly DocumentMetricKind[] = ["words", "lines", "characters"];

/**
 * 编辑器标题栏控制组件。
 */
export function EditorTitleBarControls() {
  const { settings, updateStatus, updatePromptState } = useAppSettings();
  const { outline, activeOutlineId } = useEditorUiState();
  const { getRendererPorts, jumpToTocItem } = useEditorUiActions();
  const { hasActiveDocument, openedAsset } = useDocumentUiStore();
  const { runEditorUpdateAction } = useDesktopEditorActions();
  const aiBusy = useAiActivityStore((state) => state.active > 0);
  const dictationActive = useDictationActivityStore((state) => state.active);

  const showUpdateAction = shouldShowEditorUpdateAction(updateStatus, updatePromptState);
  const updateBusy = isUpdateActionBusy(updateStatus);
  const updateActionLabel = editorUpdateActionLabel(updateStatus);
  const updateShortLabel = editorUpdateShortLabel(updateStatus);

  const [metricKind, setMetricKind] = useState<DocumentMetricKind>("words");
  const snapshot = useDocumentSnapshot();
  const metrics = useMemo(() => {
    const access = getRendererPorts();
    const cached =
      access.status === "available" ? access.ports.getDocumentMetrics?.(snapshot) : null;
    return cached ?? calculateDocumentMetrics(snapshot.markdown);
  }, [getRendererPorts, snapshot]);

  // 动态图标只在条件成立时出现，且按「先触发者在右」排序；固定图标保持常驻。
  const showAiActivity = (settings.ai.cloudEnabled || settings.ai.localModel.enabled) && aiBusy;
  const dictationSupported = isDictationPlatformSupported();
  // 三个条件缺一不可：有正文文档、平台支持听写、设置里已开启。任一不满足即不占位。
  const showDictationActivity =
    dictationSupported &&
    hasActiveDocument &&
    !openedAsset &&
    settings.dictation.enabled &&
    dictationActive;
  const dynamicActions = useDynamicTitleBarOrder({
    update: showUpdateAction,
    ai: showAiActivity,
    dictation: showDictationActivity,
  });

  return (
    <div className="flex h-8 items-center gap-1 text-[var(--theme-control-text)]">
      {dynamicActions.map((id) => {
        if (id === "update") {
          return (
            <UpdateActionButton
              key="update"
              label={updateActionLabel}
              shortLabel={updateShortLabel}
              compactWhenNarrow={canCompactUpdateAction(updateStatus)}
              isBusy={updateBusy}
              onClick={() => void runEditorUpdateAction()}
            />
          );
        }
        if (id === "dictation") return <DictationActivityIndicator key="dictation" />;
        return <AiActivityIndicator key="ai" />;
      })}
      {hasActiveDocument ? (
        <>
          <DocumentMetricMenu
            metricKind={metricKind}
            metrics={metrics}
            onMetricKindChange={setMetricKind}
          />
          <OutlinePopover
            outline={outline}
            activeOutlineId={activeOutlineId}
            onJumpToOutlineItem={jumpToTocItem}
          />
        </>
      ) : null}
      <EditorOverflowMenu mac />
    </div>
  );
}

/**
 * 标题栏更新入口。
 *
 * 布局契约：
 * - 它占**自己的布局轨道**（控制区内的一个弹性不收缩项），位于词数微件左侧，
 *   不再用绝对定位往标题上盖；
 * - 宽窗口（标题栏内容宽 ≥ 560px）显示短标签「有更新」，窄窗口降为图标；
 * - 但「可压缩」只对**稳定的可更新状态**成立：下载中/安装中/待重启是短命的状态反馈，
 *   窄窗也必须看到文字（图标 + 悬停提示不足以表达「正在下载」「请重启」）；
 * - 完整语义既在无障碍名称里，也用**视觉提示**呈现，鼠标悬停与键盘聚焦都会显示
 *   （见 `TitleBarHintedButton`）。
 */
function UpdateActionButton({
  label,
  shortLabel,
  compactWhenNarrow,
  isBusy,
  onClick,
}: {
  /** 状态感知的完整文案（视觉提示的文案） */
  readonly label: string;
  /** 宽窗口下显示的短标签（压缩形态之外与 `label` 相同） */
  readonly shortLabel: string;
  /** 是否允许窄窗压成纯图标（只有「有更新」这种常驻状态可以） */
  readonly compactWhenNarrow: boolean;
  readonly isBusy: boolean;
  readonly onClick: () => void;
}) {
  // WCAG 2.5.3 Label in Name：无障碍名称必须包含可见文案（短标签或状态文案），见 updateAccessibleName。
  const accessibleName = updateAccessibleName(shortLabel, label);

  return (
    <TitleBarHintedButton
      testId="title-bar-update-action"
      hintTestId="title-bar-update-hint"
      accessibleName={accessibleName}
      hint={label}
      className={cx(
        "ink-glass-chip h-[26px] cursor-pointer justify-center leading-none disabled:cursor-default disabled:opacity-75",
        compactWhenNarrow
          ? "w-[26px] !px-0 @min-[560px]:w-auto @min-[560px]:!px-[9px]"
          : // 不可压缩（下载中/安装中/待重启）：始终显示圆点与文字，宽度随之变化
            "w-auto !px-2.5",
      )}
      onClick={onClick}
      disabled={isBusy}
    >
      {compactWhenNarrow ? (
        <ArrowDownTrayIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-[var(--theme-primary)] @min-[560px]:hidden"
        />
      ) : null}
      <span
        aria-hidden="true"
        className={cx(
          "size-1.5 shrink-0 rounded-full bg-[var(--theme-primary)]",
          compactWhenNarrow ? "hidden @min-[560px]:inline-block" : "inline-block",
        )}
      />
      <span
        data-testid="title-bar-update-label"
        className={compactWhenNarrow ? "hidden @min-[560px]:inline" : "inline"}
      >
        {shortLabel}
      </span>
    </TitleBarHintedButton>
  );
}

/**
 * AI 后台活动指示灯。
 *
 * 只在「AI 已启用 + 确实有异步任务在跑」时出现（由调用方判断），没有固定槽位：
 * 先出现的动态图标在右，后出现的插在左边（见 `useDynamicTitleBarOrder`）。
 * 呼吸动画遵循 `prefers-reduced-motion`：减弱动效时只保留静态图标。
 */
function AiActivityIndicator() {
  const { t } = useTranslation();
  return (
    <span
      role="status"
      aria-label={t("editor.titleBar.aiBusy")}
      title={t("editor.titleBar.aiBusy")}
      data-testid="title-bar-ai-activity"
      className="grid size-7 shrink-0 place-items-center rounded-lg text-[var(--theme-primary)] motion-safe:animate-[ai-titlebar-breathe_1.8s_ease-in-out_infinite] motion-reduce:animate-none [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
    >
      <SparklesIcon aria-hidden="true" />
    </span>
  );
}

/**
 * 语音输入活动指示灯。
 *
 * 与 `AiActivityIndicator` 同一视觉语汇：纯状态 `<span>`（不可点击、不开弹窗），
 * 朱砂色 + 温和呼吸，`prefers-reduced-motion` 下保持静态。停麦/结束/失败后
 * store 立刻翻回 false，图标当帧就从顶栏消失。
 */
function DictationActivityIndicator() {
  const { t } = useTranslation();
  return (
    <span
      role="status"
      aria-label={t("editor.dictation.titleBarActive")}
      title={t("editor.dictation.titleBarActive")}
      data-testid="title-bar-dictation-activity"
      data-recording="true"
      className="grid size-7 shrink-0 place-items-center rounded-lg text-[var(--theme-primary)] motion-safe:animate-[ai-titlebar-breathe_1.8s_ease-in-out_infinite] motion-reduce:animate-none [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
    >
      <MicrophoneIcon aria-hidden="true" />
    </span>
  );
}

/**
 * 标题栏「更多操作」菜单：关系、导出、版本历史与侧栏显隐都收在这里。
 *
 * 固定图标只保留词数、大纲与这个入口；导出与历史仅在有文档时出现，避免点开一个
 * 必然失败的动作。菜单项的图标/文字与命令面板保持一致，键盘焦点由 Headless UI 管理。
 */
export function DocumentUnlockButton() {
  const { t } = useTranslation();
  const { dispatchCommand } = useDesktopEditorActions();
  const label = t("commands.titles.file.unlockEditing");
  return (
    <TitleBarHintedButton
      accessibleName={label}
      hint={label}
      testId="title-bar-unlock"
      hintTestId="title-bar-unlock-hint"
      className={titleBarButtonClassName}
      onClick={() => void dispatchCommand(UNLOCK_DOCUMENT)}
    >
      <LockClosedIcon aria-hidden="true" />
    </TitleBarHintedButton>
  );
}

export function EditorOverflowMenu({ mac = false }: { readonly mac?: boolean }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const { dispatchCommand } = useDesktopEditorActions();
  const { hasActiveDocument, openedAsset } = useDocumentUiStore();
  const { isSidebarVisible } = useSidebarStore();
  const openGraph = useReferenceGraphStore((state) => state.openGraph);
  const locked = useDocumentEditLocked();
  const canUndoLinkRepair = useLinkUpdateStore((state) => state.canUndo);
  const hasLockedLinks = useLinkUpdateStore((state) => state.lockedPlan !== null);
  const graphKey =
    settings.shortcuts.find(({ id }) => id === "view.showGraph")?.key ?? SHOW_GRAPH_SHORTCUT;
  return (
    <Menu as="div" className="relative">
      <MenuButton
        data-link-retry-trigger=""
        className={
          mac
            ? titleBarButtonClassName
            : "grid size-10 place-items-center border-0 bg-transparent group focus-visible:outline-none"
        }
        aria-label={t("editor.titleBar.more")}
        title={t("editor.titleBar.more")}
      >
        {mac ? (
          <EllipsisHorizontalIcon aria-hidden="true" />
        ) : (
          <span
            className={cx(
              titleBarButtonClassName,
              "group-hover:bg-[var(--theme-control-hover)] group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-[var(--theme-primary)] group-active:scale-95",
            )}
          >
            <EllipsisHorizontalIcon aria-hidden="true" />
          </span>
        )}
      </MenuButton>
      <MenuItems
        anchor={{ to: "bottom end", gap: 6, padding: 8 }}
        className="ink-glass-surface ink-pop-in z-[70] min-w-[220px] origin-top-right rounded-xl border-0 p-1.5 text-[13px] text-[var(--theme-control-text)] outline-none"
      >
        {hasActiveDocument && !openedAsset ? (
          <>
            <TitleBarMenuItem
              icon={locked ? <LockOpenIcon /> : <LockClosedIcon />}
              label={
                locked
                  ? t("commands.titles.file.unlockEditing")
                  : t("commands.titles.file.lockEditing")
              }
              onSelect={() => void dispatchCommand(locked ? UNLOCK_DOCUMENT : LOCK_DOCUMENT)}
            />
            <hr className="ink-hairline-divider my-1" />
          </>
        ) : null}
        <TitleBarMenuItem
          icon={<ShareIcon />}
          label={t("editor.titleBar.relations")}
          shortcut={formatKeymapParts(graphKey, mac ? "mac" : "windows").join(mac ? "" : "+")}
          onSelect={openGraph}
        />
        {hasActiveDocument ? (
          <>
            <hr className="ink-hairline-divider my-1" />
            <TitleBarMenuItem
              icon={<ArrowUpOnSquareIcon />}
              label={t("editor.titleBar.exportHtml")}
              onSelect={() => void dispatchCommand("file.exportHtml")}
            />
            <TitleBarMenuItem
              icon={<ArrowUpOnSquareIcon />}
              label={t("editor.titleBar.exportPdf")}
              onSelect={() => void dispatchCommand("file.exportPdf")}
            />
            <TitleBarMenuItem
              icon={<ArrowUpOnSquareIcon />}
              label={t("editor.titleBar.copyAsHtml")}
              onSelect={() => void dispatchCommand("edit.copyAsHtml")}
            />
            <hr className="ink-hairline-divider my-1" />
            <TitleBarMenuItem
              icon={<ClockIcon />}
              label={t("editor.titleBar.history")}
              onSelect={() => void dispatchCommand("file.history")}
            />
          </>
        ) : null}
        {hasLockedLinks ? (
          <TitleBarMenuItem
            icon={<LockOpenIcon />}
            label={t("linksRepair.retryLocked")}
            onSelect={useLinkUpdateStore.getState().openLockedPlan}
          />
        ) : null}
        {canUndoLinkRepair ? (
          <TitleBarMenuItem
            icon={<ClockIcon />}
            label={t("linksRepair.undoRecent")}
            onSelect={() => void useLinkUpdateStore.getState().undoLast()}
          />
        ) : null}
        <hr className="ink-hairline-divider my-1" />
        <TitleBarMenuItem
          icon={<RectangleGroupIcon />}
          label={
            isSidebarVisible ? t("editor.titleBar.hideSidebar") : t("editor.titleBar.showSidebar")
          }
          onSelect={() => toggleSidebarVisible("menu")}
        />
      </MenuItems>
    </Menu>
  );
}

function TitleBarMenuItem({
  icon,
  label,
  shortcut,
  onSelect,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly shortcut?: string;
  readonly onSelect: () => void;
}) {
  return (
    <MenuItem>
      {({ focus }) => (
        <button
          type="button"
          className={cx(
            // 背景**只允许**由互斥的状态分支给出：base 里写无条件的 `bg-transparent` 会与
            // 无伪类的条件背景（`focus && ...`）同层、同特异性，最终由生成 CSS 的顺序决定胜负，
            // 条件背景必输 ⇒ 菜单项悬停/键盘选中零高亮（只读体检 #1）。
            "flex h-8 w-full items-center gap-2 rounded-lg border-0 px-2 text-left text-[13px] transition-[background-color,color,transform] duration-100 active:scale-[0.98] motion-reduce:transition-none",
            focus
              ? "bg-[var(--theme-control-hover)] text-[var(--theme-title)]"
              : "bg-transparent text-[var(--theme-control-text)]",
          )}
          onClick={onSelect}
        >
          <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]">
            {icon}
          </span>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {shortcut ? (
            <kbd
              aria-hidden="true"
              className="font-sans text-[11px] tabular-nums text-[var(--theme-muted)]"
            >
              {shortcut}
            </kbd>
          ) : null}
        </button>
      )}
    </MenuItem>
  );
}

/**
 * 文档度量指标切换微件（词数、行数、字符数）。
 */
function DocumentMetricMenu({
  metricKind,
  metrics,
  onMetricKindChange,
}: {
  /** 当前选中的度量指标类别 */
  readonly metricKind: DocumentMetricKind;
  /** 文档实时度量数值集合 */
  readonly metrics: DocumentMetrics;
  /** 指标切换回调 */
  readonly onMetricKindChange: (kind: DocumentMetricKind) => void;
}) {
  const { t } = useTranslation();
  const metricLabels: Record<DocumentMetricKind, string> = {
    words: t("editor.metrics.words"),
    lines: t("editor.metrics.lines"),
    characters: t("editor.metrics.characters"),
  };

  return (
    <Menu as="div" className="relative">
      <MenuButton className="flex h-7 items-center justify-center gap-1 rounded-lg border-0 bg-transparent px-2 text-[12px] font-normal leading-none tabular-nums text-[var(--theme-muted)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none">
        <span>{getDocumentMetricLabel(metricKind, metrics)}</span>
        <ChevronUpDownIcon className="size-3.5 shrink-0 stroke-[1.5]" aria-hidden="true" />
      </MenuButton>
      <MenuItems
        anchor={{ to: "bottom end", gap: 6, padding: 8 }}
        className="ink-glass-surface ink-pop-in z-[70] min-w-[144px] origin-top-right rounded-xl border-0 p-1.5 text-[13px] text-[var(--theme-control-text)] outline-none"
      >
        {documentMetricKinds.map((kind) => (
          <MenuItem key={kind}>
            {({ focus }) => (
              <button
                type="button"
                className={cx(
                  // 同 #1：三态（键盘选中 / 当前指标 / 普通）背景互斥，base 不带任何 `bg-*`。
                  "flex h-8 w-full items-center justify-between gap-3 rounded-lg border-0 px-2.5 text-left text-[13px] transition-[background-color,color,transform] duration-100 active:scale-[0.98] motion-reduce:transition-none",
                  metricKind === kind && "font-medium",
                  focus
                    ? "bg-[var(--theme-control-hover)] text-[var(--theme-title)]"
                    : metricKind === kind
                      ? "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]"
                      : "bg-transparent text-[var(--theme-control-text)]",
                )}
                onClick={() => onMetricKindChange(kind)}
              >
                <span>{metricLabels[kind]}</span>
                <span
                  className={cx(
                    "text-[12px] tabular-nums",
                    metricKind === kind
                      ? "text-[var(--theme-primary)]"
                      : "text-[var(--theme-muted)]",
                  )}
                >
                  {getDocumentMetricLabel(kind, metrics)}
                </span>
              </button>
            )}
          </MenuItem>
        ))}
      </MenuItems>
    </Menu>
  );
}

/**
 * 文档大纲（TOC）气泡微件。
 */
function OutlinePopover({
  outline,
  activeOutlineId,
  onJumpToOutlineItem,
}: {
  /** 提取的大纲条目列表 */
  readonly outline: readonly {
    readonly id: string;
    readonly level: number;
    readonly text: string;
    readonly line: number;
  }[];
  /** 当前阅读位置对应的活跃标题 ID */
  readonly activeOutlineId: string | null;
  /** 点击标题跳转回调 */
  readonly onJumpToOutlineItem: (target: {
    readonly line: number;
    readonly level: number;
    readonly text: string;
  }) => void;
}) {
  const { t } = useTranslation();

  return (
    <Popover className="relative">
      {({ close }) => (
        <>
          <PopoverButton
            className={titleBarButtonClassName}
            aria-label={t("editor.outline.title")}
            title={t("editor.outline.title")}
          >
            <ListBulletIcon aria-hidden="true" />
          </PopoverButton>
          <PopoverPanel
            anchor={{ to: "bottom end", gap: 8, padding: 12 }}
            className="ink-glass-surface ink-pop-in z-[70] w-[min(340px,calc(100vw_-_32px))] origin-top-right rounded-xl border-0 text-[var(--theme-text)] outline-none"
          >
            <div className="flex h-11 items-center px-4">
              <h2 className="m-0 text-[15px] font-medium leading-none text-[var(--theme-title)]">
                {t("editor.outline.title")}
              </h2>
            </div>
            <hr className="ink-hairline-divider" />
            {outline.length === 0 ? (
              <p className="m-0 px-4 py-5 text-[13px] leading-5 text-[var(--theme-control-subtle)]">
                {t("editor.outline.empty")}
              </p>
            ) : (
              <nav
                className="max-h-[min(420px,calc(100vh_-_120px))] overflow-x-hidden overflow-y-auto p-2"
                aria-label={t("editor.outline.navAria")}
              >
                {outline.map((item) => {
                  const active = item.id === activeOutlineId;
                  return (
                    <button
                      type="button"
                      key={`${item.id}-${item.line}`}
                      className={cx(
                        "mb-0.5 flex h-8 min-h-8 w-full min-w-0 items-center rounded-lg border-0 bg-transparent pr-2.5 text-left text-[13px] leading-[1.35] transition-colors duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-[0.98] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)] focus-visible:outline-none motion-reduce:transition-none",
                        active
                          ? "bg-[var(--theme-primary-soft)] font-medium text-[var(--theme-primary)]"
                          : "text-[var(--theme-control-text)]",
                      )}
                      style={{ paddingLeft: 10 + (item.level - 1) * 14 }}
                      title={item.text}
                      aria-current={active ? "location" : undefined}
                      onClick={() => {
                        close();
                        requestAnimationFrame(() => {
                          onJumpToOutlineItem({
                            line: item.line,
                            level: item.level,
                            text: item.text,
                          });
                        });
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.text}</span>
                    </button>
                  );
                })}
              </nav>
            )}
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
}
