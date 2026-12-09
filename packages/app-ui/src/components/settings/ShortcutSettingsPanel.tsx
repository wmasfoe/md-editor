/**
 * @fileoverview 跨端统一快捷键配置/速查面板组件 (Shortcut Settings Panel)
 */

import type { KeyboardEvent, ReactNode } from "react";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsKbdClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
} from "./settings-styles";

export interface ShortcutItemData {
  readonly id: string;
  readonly commandId?: string;
  readonly label: string;
  readonly key: string;
  readonly defaultKey?: string;
}

export interface ShortcutCategoryData {
  readonly title: string;
  readonly items: readonly { readonly key: string; readonly desc: string }[];
}

export interface ShortcutSettingsPanelProps {
  /** 模式：editable 支持按键录制与单项重置；readonly 为只读速查表 */
  readonly mode?: "editable" | "readonly";
  readonly shortcuts?: readonly ShortcutItemData[];
  readonly shortcutDrafts?: Readonly<Record<string, string>>;
  readonly onCaptureShortcut?: (id: string, event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onResetShortcut?: (id: string) => void;
  /** 可选分类速查数据（uTools 模式） */
  readonly categories?: readonly ShortcutCategoryData[];
  /** 可选宿主专属扩展卡片（如 uTools 全局呼出快捷键配置提示） */
  readonly extraSections?: ReactNode;
}

export function ShortcutSettingsPanel({
  mode = "editable",
  shortcuts = [],
  shortcutDrafts = {},
  onCaptureShortcut,
  onResetShortcut,
  categories,
  extraSections,
}: ShortcutSettingsPanelProps) {
  const { t } = useTranslation();

  return (
    <div className={settingsGroupStackClassName}>
      <section className={settingsModuleClassName} aria-labelledby="shortcut-settings-title">
        <h2 id="shortcut-settings-title" className={settingsSectionTitleClassName}>
          {t("settings.shortcuts.title")}
        </h2>
        <p className={settingsDescriptionClassName}>{t("settings.shortcuts.desc")}</p>

        {/* 分类展示模式（uTools 格式） */}
        {categories ? (
          <div className="grid gap-4">
            {categories.map((category) => (
              <div key={category.title}>
                <h3 className={settingsSectionTitleClassName}>{category.title}</h3>
                <div className={settingsCardClassName}>
                  {category.items.map((item) => (
                    <div key={item.desc} className={settingsRowClassName}>
                      <span className={settingsFieldLabelClassName}>{item.desc}</span>
                      <kbd className={settingsKbdClassName}>{item.key}</kbd>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* 标准列表模式（Desktop / Web 格式） */
          <div className={settingsCardClassName}>
            {shortcuts.map((shortcut) => {
              const translate = t as (key: string, options?: { defaultValue?: string }) => string;
              const label = shortcut.commandId
                ? translate(`commands.titles.${shortcut.commandId}`, {
                    defaultValue: shortcut.label,
                  })
                : shortcut.label;
              const currentKey = shortcutDrafts[shortcut.id] ?? shortcut.key;
              const isCustom = shortcut.defaultKey && currentKey !== shortcut.defaultKey;

              return (
                <div key={shortcut.id} className={settingsFieldRowClassName}>
                  <span className="min-w-0 flex-1">
                    <strong className={settingsFieldLabelClassName}>{label}</strong>
                    {shortcut.defaultKey ? (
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
                      className={`${settingsInputClassName} min-w-0 flex-1 font-mono text-[12px]`}
                      value={currentKey}
                      onKeyDown={
                        onCaptureShortcut
                          ? (event) => onCaptureShortcut(shortcut.id, event)
                          : undefined
                      }
                      onChange={() => undefined}
                      readOnly
                      spellCheck={false}
                      aria-label={t("settings.shortcuts.ariaShortcut", { name: label })}
                    />

                    {mode === "editable" && onResetShortcut ? (
                      <button
                        type="button"
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg border-0 bg-[var(--theme-control-hover)] text-[var(--theme-control-text)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-active)] hover:text-[var(--theme-title)] active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-[var(--theme-control-hover)] motion-reduce:transform-none"
                        disabled={!isCustom}
                        onClick={() => onResetShortcut(shortcut.id)}
                        title={t("settings.shortcuts.resetToDefault", { defaultValue: "恢复默认" })}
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
        )}
      </section>

      {extraSections}
    </div>
  );
}
