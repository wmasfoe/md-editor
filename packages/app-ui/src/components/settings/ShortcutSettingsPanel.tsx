/**
 * @fileoverview 跨端统一快捷键配置/速查面板组件 (Shortcut Settings Panel)
 *
 * 三端共享同一套渐进披露、四类唯一分组与搜索语义：
 * - 顶部轻量搜索：按功能名或快捷键（平台符号 / 按键名均可）实时过滤，只展开命中结果；
 *   空结果给出提示；清空或 Esc 回到搜索前的展开状态。
 * - 分组：文档与视图 / 文本格式 / 段落与插入 / AI 与听写；隐藏空组；
 *   整页 ≤12 条时全部展开，否则默认只展开首个非空组。
 * - 组头右侧显示等宽总数与非零已改数；默认键只在改过时显示。
 * - 非搜索且有改键时提供「已改 N 项 + 重置全部」，多项重置先确认；搜索期间只保留单项恢复。
 * - 只读端（Web / uTools）复用同一套展示、折叠与搜索，不出现重置能力。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowPathIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { isComposingKeyboardEvent } from "../../keyboard";
import { ConfirmActionDialog } from "../ConfirmActionDialog";
import { SettingsDisclosure } from "./SettingsDisclosure";
import { registerSettingsEscapeInterceptor } from "./settings-escape";
import {
  buildShortcutGroups,
  computeDefaultExpandedGroups,
  shortcutMatchesQuery,
  type ShortcutGroupId,
  type ShortcutItemData,
} from "./shortcut-settings-model";
import {
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsTextButtonClassName,
} from "./settings-styles";

export type { ShortcutGroupId, ShortcutItemData } from "./shortcut-settings-model";

export interface ShortcutSettingsPanelProps {
  /** 模式：editable 支持按键录制与重置；readonly 为只读速查表 */
  readonly mode?: "editable" | "readonly";
  readonly shortcuts?: readonly ShortcutItemData[];
  readonly shortcutDrafts?: Readonly<Record<string, string>>;
  readonly onCaptureShortcut?: (id: string, event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onResetShortcut?: (id: string) => void;
  /** 可选批量重置回调；不传时对每条已改项调用 onResetShortcut。 */
  readonly onResetAllShortcuts?: () => void;
  /** 可选宿主专属扩展卡片（如 uTools 全局呼出快捷键配置提示） */
  readonly extraSections?: ReactNode;
}

type DecoratedShortcut = ShortcutItemData & {
  readonly displayLabel: string;
  readonly currentKey: string;
  readonly isModified: boolean;
};

const GROUP_TITLE_KEYS: Record<ShortcutGroupId, string> = {
  documents: "settings.shortcuts.groupDocuments",
  format: "settings.shortcuts.groupFormat",
  blocks: "settings.shortcuts.groupBlocks",
  ai: "settings.shortcuts.groupAi",
};

const GROUP_TITLE_DEFAULTS: Record<ShortcutGroupId, string> = {
  documents: "文档与视图",
  format: "文本格式",
  blocks: "段落与插入",
  ai: "AI 与听写",
};

export function ShortcutSettingsPanel({
  mode = "editable",
  shortcuts = [],
  shortcutDrafts = {},
  onCaptureShortcut,
  onResetShortcut,
  onResetAllShortcuts,
  extraSections,
}: ShortcutSettingsPanelProps) {
  const { t } = useTranslation();
  const translate = t as (key: string, options?: { defaultValue?: string }) => string;

  const [query, setQuery] = useState("");
  const [searchCollapsed, setSearchCollapsed] = useState<Record<string, boolean>>({});
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [pendingResetAll, setPendingResetAll] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;

  // 搜索非空时，Esc 先清词且不关闭设置；清空后同一次按键不继续传递。
  useEffect(
    () =>
      registerSettingsEscapeInterceptor(() => {
        if (!queryRef.current) return false;
        setQuery("");
        searchInputRef.current?.focus();
        return true;
      }),
    [],
  );

  const entries = useMemo<readonly DecoratedShortcut[]>(
    () =>
      shortcuts.map((shortcut) => {
        const displayLabel = shortcut.commandId
          ? translate(`commands.titles.${shortcut.commandId}`, { defaultValue: shortcut.label })
          : shortcut.label;
        const currentKey = shortcutDrafts[shortcut.id] ?? shortcut.key;
        const isModified =
          mode === "editable" && Boolean(shortcut.defaultKey) && currentKey !== shortcut.defaultKey;
        return { ...shortcut, displayLabel, currentKey, isModified };
      }),
    [mode, shortcutDrafts, shortcuts, translate],
  );

  const allGroups = useMemo(() => buildShortcutGroups(entries), [entries]);
  const totalCount = entries.length;
  const groupsSignature = allGroups
    .map((group) => `${group.id}:${group.items.map((item) => item.id).join(",")}`)
    .join("|");
  const [openState, setOpenState] = useState<{
    readonly signature: string;
    readonly open: Readonly<Record<string, boolean>>;
  }>(() => ({
    signature: groupsSignature,
    open: computeDefaultExpandedGroups(allGroups, totalCount),
  }));
  const openGroups =
    openState.signature === groupsSignature
      ? openState.open
      : computeDefaultExpandedGroups(allGroups, totalCount);

  useEffect(() => {
    if (openState.signature === groupsSignature) return;
    setOpenState({
      signature: groupsSignature,
      open: computeDefaultExpandedGroups(allGroups, totalCount),
    });
  }, [allGroups, groupsSignature, openState.signature, totalCount]);

  const trimmedQuery = query.trim();
  const searchActive = trimmedQuery.length > 0;

  useEffect(() => {
    if (!searchActive) setSearchCollapsed({});
  }, [searchActive]);

  const displayedGroups = useMemo(() => {
    if (!searchActive) return allGroups;
    return allGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          shortcutMatchesQuery(item, item.displayLabel, trimmedQuery),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [allGroups, searchActive, trimmedQuery]);

  const groupTotals = useMemo(
    () => new Map(allGroups.map((group) => [group.id, group.items.length] as const)),
    [allGroups],
  );
  const groupModifiedCounts = useMemo(
    () =>
      new Map(
        allGroups.map(
          (group) => [group.id, group.items.filter((item) => item.isModified).length] as const,
        ),
      ),
    [allGroups],
  );

  const modifiedIds = useMemo(
    () => entries.filter((entry) => entry.isModified).map((entry) => entry.id),
    [entries],
  );

  const performResetAll = () => {
    if (onResetAllShortcuts) onResetAllShortcuts();
    else for (const id of modifiedIds) onResetShortcut?.(id);
  };

  const isGroupOpen = (groupId: string): boolean => {
    if (searchActive) return !searchCollapsed[groupId];
    return openGroups[groupId] ?? false;
  };

  const toggleGroup = (groupId: string) => {
    if (searchActive) {
      setSearchCollapsed((current) => ({ ...current, [groupId]: !current[groupId] }));
      return;
    }
    setOpenState({
      signature: groupsSignature,
      open: {
        ...openGroups,
        [groupId]: !(openGroups[groupId] ?? false),
      },
    });
  };

  const clearSearch = () => {
    setQuery("");
    searchInputRef.current?.focus();
  };

  return (
    <div className={settingsGroupStackClassName}>
      <section className={settingsModuleClassName} aria-labelledby="shortcut-settings-title">
        <h2 id="shortcut-settings-title" className={settingsSectionTitleClassName}>
          {t("settings.shortcuts.title")}
        </h2>
        <p className={settingsDescriptionClassName}>{t("settings.shortcuts.desc")}</p>

        <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-2">
          <div className="relative w-full max-w-[360px] min-w-0">
            <MagnifyingGlassIcon
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--theme-muted)]"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              data-testid="shortcut-search-input"
              className="h-8 w-full rounded-lg border border-[var(--theme-hairline)] bg-[var(--theme-surface)] pl-8 pr-8 text-[13px] leading-none text-[var(--theme-text)] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[var(--theme-control-subtle)] focus:border-[var(--theme-primary)] focus:shadow-[0_0_0_2px_var(--theme-primary-soft)] [&::-webkit-search-cancel-button]:hidden"
              value={query}
              placeholder={t("settings.shortcuts.searchPlaceholder")}
              aria-label={t("settings.shortcuts.searchAria")}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isComposingKeyboardEvent(event.nativeEvent)) return;
                if (event.key === "Escape" && query.trim()) {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
            />
            {query ? (
              <button
                type="button"
                data-testid="shortcut-search-clear"
                className="absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md border-0 bg-transparent text-[var(--theme-muted)] transition-colors duration-120 hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
                onClick={clearSearch}
                aria-label={t("settings.shortcuts.clearSearch")}
              >
                <XMarkIcon className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {!searchActive && mode === "editable" && modifiedIds.length > 0 ? (
            <div
              data-testid="shortcut-modified-summary"
              className="flex shrink-0 items-center gap-2 text-[12px] tabular-nums text-[var(--theme-muted)]"
            >
              <span>{t("settings.shortcuts.changedCount", { count: modifiedIds.length })}</span>
              <button
                type="button"
                data-testid="shortcut-reset-all"
                className={settingsTextButtonClassName}
                onClick={() => {
                  if (modifiedIds.length > 1) setPendingResetAll(true);
                  else performResetAll();
                }}
              >
                {t("settings.shortcuts.resetAll")}
              </button>
            </div>
          ) : null}
        </div>

        {searchActive && displayedGroups.length === 0 ? (
          <p
            role="status"
            data-testid="shortcut-no-results"
            className="m-0 rounded-xl bg-[var(--theme-card-bg)] px-4 py-5 text-center text-[12px] text-[var(--theme-muted)] shadow-[0_0_0_0.5px_var(--theme-hairline)]"
          >
            {t("settings.shortcuts.noResults")}
          </p>
        ) : (
          <div className="grid gap-3" data-testid="shortcut-groups">
            {displayedGroups.map((group) => {
              const open = isGroupOpen(group.id);
              const panelId = `shortcut-group-panel-${group.id}`;
              const total = groupTotals.get(group.id) ?? group.items.length;
              const modifiedCount = groupModifiedCounts.get(group.id) ?? 0;
              return (
                <section
                  key={group.id}
                  data-shortcut-group={group.id}
                  className="min-w-0"
                  aria-labelledby={`shortcut-group-title-${group.id}`}
                >
                  <h3 id={`shortcut-group-title-${group.id}`} className="m-0">
                    <button
                      type="button"
                      data-shortcut-group-toggle={group.id}
                      aria-expanded={open}
                      aria-controls={panelId}
                      className="flex w-full min-w-0 items-center gap-2 rounded-lg border-0 bg-transparent px-1 py-1.5 text-left transition-colors duration-120 hover:bg-[var(--theme-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
                      onClick={() => toggleGroup(group.id)}
                    >
                      <ChevronRightIcon
                        className={`size-3.5 shrink-0 text-[var(--theme-muted)] transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-[1.35] text-[var(--theme-title)]">
                        {translate(GROUP_TITLE_KEYS[group.id], {
                          defaultValue: GROUP_TITLE_DEFAULTS[group.id],
                        })}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[11.5px] font-medium leading-none tabular-nums text-[var(--theme-muted)]">
                        <span data-shortcut-group-total={group.id}>{total}</span>
                        {modifiedCount > 0 ? (
                          <span
                            data-shortcut-group-modified={group.id}
                            className="text-[var(--theme-primary)]"
                          >
                            {t("settings.shortcuts.changedCount", { count: modifiedCount })}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </h3>

                  <SettingsDisclosure
                    open={open}
                    id={panelId}
                    testId={`shortcut-group-disclosure-${group.id}`}
                  >
                    <div className={`${settingsCardClassName} mt-2`}>
                      {group.items.map((shortcut) => {
                        const isRecording = recordingId === shortcut.id;
                        return (
                          <div
                            key={shortcut.id}
                            data-shortcut-row={shortcut.id}
                            className={settingsFieldRowClassName}
                          >
                            <span className="min-w-0 flex-1">
                              <strong className={settingsFieldLabelClassName}>
                                {shortcut.displayLabel}
                              </strong>
                              {shortcut.isModified && shortcut.defaultKey ? (
                                <small className={`block truncate ${settingsRowDescClassName}`}>
                                  {t("settings.shortcuts.defaultShortcut", {
                                    key: shortcut.defaultKey,
                                  })}
                                </small>
                              ) : null}
                            </span>

                            <div className="flex w-[240px] max-w-full shrink-0 items-center gap-1.5 max-[560px]:w-full">
                              <input
                                data-settings-shortcut-input="true"
                                data-shortcut-input={shortcut.id}
                                className={`${settingsInputClassName} min-w-0 flex-1 font-mono text-[12px] ${
                                  isRecording
                                    ? "border-[var(--theme-primary)] shadow-[0_0_0_2px_var(--theme-primary-soft)]"
                                    : ""
                                }`}
                                value={shortcut.currentKey}
                                onFocus={() => setRecordingId(shortcut.id)}
                                onBlur={() =>
                                  setRecordingId((current) =>
                                    current === shortcut.id ? null : current,
                                  )
                                }
                                onKeyDown={
                                  onCaptureShortcut
                                    ? (event) => {
                                        if (isComposingKeyboardEvent(event.nativeEvent)) return;
                                        if (event.key === "Escape") {
                                          event.preventDefault();
                                          event.stopPropagation();
                                          event.currentTarget.blur();
                                          return;
                                        }
                                        onCaptureShortcut(shortcut.id, event);
                                      }
                                    : undefined
                                }
                                onChange={() => undefined}
                                readOnly
                                spellCheck={false}
                                aria-label={t("settings.shortcuts.ariaShortcut", {
                                  name: shortcut.displayLabel,
                                })}
                              />

                              {mode === "editable" && onResetShortcut ? (
                                <button
                                  type="button"
                                  className="flex size-8 shrink-0 items-center justify-center rounded-lg border-0 bg-[var(--theme-control-hover)] text-[var(--theme-control-text)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-active)] hover:text-[var(--theme-title)] active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-[var(--theme-control-hover)] motion-reduce:transform-none"
                                  disabled={!shortcut.isModified}
                                  onClick={() => onResetShortcut(shortcut.id)}
                                  title={t("settings.shortcuts.resetToDefault", {
                                    defaultValue: "恢复默认",
                                  })}
                                  aria-label={t("settings.shortcuts.resetToDefault", {
                                    defaultValue: "恢复默认",
                                  })}
                                >
                                  <ArrowPathIcon className="size-4" aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </SettingsDisclosure>
                </section>
              );
            })}
          </div>
        )}
      </section>

      {extraSections}

      <ConfirmActionDialog
        confirmation={
          pendingResetAll
            ? {
                title: t("settings.shortcuts.resetAllConfirmTitle"),
                description: t("settings.shortcuts.resetAllConfirmDesc", {
                  count: modifiedIds.length,
                }),
                confirmLabel: t("settings.shortcuts.resetAllConfirmAction"),
                destructive: true,
              }
            : null
        }
        onResolve={(choice) => {
          if (choice === "confirm") performResetAll();
          setPendingResetAll(false);
        }}
      />
    </div>
  );
}
