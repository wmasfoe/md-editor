/**
 * @fileoverview 跨端统一编辑器配置面板组件 (Editor Settings Panel)
 *
 * 分组顺序按使用频率排：排版（含字号）→ 显示 → 规范检查 → 图片资源。
 * 采用 Apple System Settings 分组表（Grouped Inset Cards）。
 */

import type { ReactNode } from "react";
import { useTranslation } from "@md-editor/i18n";
import {
  CODE_FONT_OPTIONS,
  PROSE_FONT_OPTIONS,
  WYSIWYG_FONT_SIZE_MAX,
  WYSIWYG_FONT_SIZE_MIN,
} from "../../themes/editor-fonts";
import { SettingsNumberField } from "./SettingsNumberField";
import { SettingsCheckboxSwitch } from "./SettingsSwitch";
import {
  settingsCardClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
} from "./settings-styles";

export interface EditorSettingsPanelProps {
  readonly fontSize: {
    readonly value: number;
    readonly onChange: (value: number) => void;
  };
  readonly proseFont?: {
    readonly value: string;
    readonly onChange: (value: string) => void;
  };
  readonly codeFont?: {
    readonly value: string;
    readonly onChange: (value: string) => void;
  };
  readonly showLineNumbers: {
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  readonly showInlineStyleMarkers: {
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  readonly enableMarkdownLint: {
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  /** 「操作音效」总开关：独立于 AI 配置与触感，仅一个开关行。 */
  readonly operationSound: {
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  /**
   * 可选的「开启 AI 时提供触感反馈」独立开关（仅 macOS 原生桌面在受信设置窗口传入）。
   * Web / uTools / 非 Mac 不传即不渲染，也不引入任何原生依赖。
   */
  readonly activationHaptic?: {
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  /** 可选当前编辑模式切换（如 Web 端传入即展示，未传自动隐藏） */
  readonly editorMode?: {
    readonly mode: "wysiwyg" | "source";
    readonly onChange: (mode: "wysiwyg" | "source") => void;
  };
  /** 可选图片相对保存目录（仅支持本地文档保存的 Desktop 传入，Web/uTools 自动隐藏） */
  readonly assetsDirectory?: {
    readonly value: string;
    readonly onChange: (value: string) => void;
  };
  /**
   * 可选的宿主专属分组（渲染在分组栈末尾，与上方分组共用 16px 间距）。
   *
   * 桌面端把「语音输入」这类只有本平台存在的能力从这里注入，Web/uTools/Win/Linux
   * 不传即完全不渲染，保持零侵入、零包体。
   */
  readonly children?: ReactNode;
}

const FONT_SIZE_INPUT_ID = "editor-font-size-input";
const ASSETS_INPUT_ID = "editor-assets-directory-input";
const ASSETS_HINT_ID = "editor-assets-directory-hint";

export function EditorSettingsPanel({
  fontSize,
  proseFont,
  codeFont,
  showLineNumbers,
  showInlineStyleMarkers,
  enableMarkdownLint,
  operationSound,
  activationHaptic,
  editorMode,
  assetsDirectory,
  children,
}: EditorSettingsPanelProps) {
  const { t } = useTranslation();

  const isCustomProse =
    Boolean(proseFont?.value) && !PROSE_FONT_OPTIONS.some((opt) => opt.id === proseFont?.value);

  const isCustomCode =
    Boolean(codeFont?.value) && !CODE_FONT_OPTIONS.some((opt) => opt.id === codeFont?.value);

  return (
    <div className={settingsGroupStackClassName}>
      {/* 模块 1：排版（常用首位：字号最常被微调） */}
      <section className={settingsModuleClassName} aria-labelledby="editor-typography-title">
        <h2 id="editor-typography-title" className={settingsSectionTitleClassName}>
          {t("settings.editor.typographyTitle", { defaultValue: "排版" })}
        </h2>

        <div className={settingsCardClassName}>
          <div className={settingsRowClassName}>
            <label htmlFor={FONT_SIZE_INPUT_ID} className={settingsFieldLabelClassName}>
              {t("settings.appearance.fontSize")}
            </label>
            <SettingsNumberField
              inputId={FONT_SIZE_INPUT_ID}
              value={fontSize.value}
              min={WYSIWYG_FONT_SIZE_MIN}
              max={WYSIWYG_FONT_SIZE_MAX}
              step={1}
              unit="px"
              label={t("settings.appearance.fontSize")}
              decreaseLabel={t("settings.appearance.fontSizeDecrease", {
                defaultValue: "减小字号",
              })}
              increaseLabel={t("settings.appearance.fontSizeIncrease", {
                defaultValue: "增大字号",
              })}
              onChange={fontSize.onChange}
            />
          </div>

          {editorMode ? (
            <label className={settingsFieldRowClassName}>
              <span className={settingsFieldLabelClassName}>
                {t("web.currentEditorMode", { defaultValue: "编辑模式" })}
              </span>
              <span className={settingsFieldControlClassName}>
                <select
                  className={settingsInputClassName}
                  value={editorMode.mode}
                  onChange={(event) =>
                    editorMode.onChange(event.target.value as "wysiwyg" | "source")
                  }
                >
                  <option value="wysiwyg">
                    {t("web.wysiwygMode", { defaultValue: "所见即所得" })}
                  </option>
                  <option value="source">
                    {t("web.sourceMode", { defaultValue: "源码模式" })}
                  </option>
                </select>
              </span>
            </label>
          ) : null}

          {proseFont ? (
            <>
              <label className={settingsFieldRowClassName}>
                <span className={settingsFieldLabelClassName}>
                  {t("settings.appearance.proseFont")}
                </span>
                <span className={settingsFieldControlClassName}>
                  <select
                    className={settingsInputClassName}
                    value={isCustomProse ? "custom" : proseFont.value}
                    onChange={(event) => {
                      const val = event.target.value;
                      proseFont.onChange(val === "custom" ? "CustomFont" : val);
                    }}
                  >
                    {PROSE_FONT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.id ? opt.label : t("settings.appearance.fonts.followTheme")}
                      </option>
                    ))}
                    <option value="custom">{t("settings.appearance.customFontOption")}</option>
                  </select>
                </span>
              </label>

              {isCustomProse ? (
                <label className={settingsFieldRowClassName}>
                  <span className={settingsFieldLabelClassName}>
                    {t("settings.appearance.customProseFont")}
                  </span>
                  <span className={settingsFieldControlClassName}>
                    <input
                      type="text"
                      className={settingsInputClassName}
                      placeholder={t("settings.appearance.customProsePlaceholder")}
                      value={proseFont.value}
                      onChange={(event) => proseFont.onChange(event.target.value)}
                    />
                  </span>
                </label>
              ) : null}
            </>
          ) : null}

          {codeFont ? (
            <>
              <label className={settingsFieldRowClassName}>
                <span className={settingsFieldLabelClassName}>
                  {t("settings.appearance.codeFont")}
                </span>
                <span className={settingsFieldControlClassName}>
                  <select
                    className={settingsInputClassName}
                    value={isCustomCode ? "custom" : codeFont.value}
                    onChange={(event) => {
                      const val = event.target.value;
                      codeFont.onChange(val === "custom" ? "CustomCodeFont" : val);
                    }}
                  >
                    {CODE_FONT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.id ? opt.label : t("settings.appearance.fonts.followTheme")}
                      </option>
                    ))}
                    <option value="custom">{t("settings.appearance.customCodeOption")}</option>
                  </select>
                </span>
              </label>

              {isCustomCode ? (
                <label className={settingsFieldRowClassName}>
                  <span className={settingsFieldLabelClassName}>
                    {t("settings.appearance.customCodeFont")}
                  </span>
                  <span className={settingsFieldControlClassName}>
                    <input
                      type="text"
                      className={settingsInputClassName}
                      placeholder={t("settings.appearance.customCodePlaceholder")}
                      value={codeFont.value}
                      onChange={(event) => codeFont.onChange(event.target.value)}
                    />
                  </span>
                </label>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      {/* 模块 2：显示与检查（规范检查并入同一张卡片） */}
      <section className={settingsModuleClassName} aria-labelledby="editor-display-title">
        <h2 id="editor-display-title" className={settingsSectionTitleClassName}>
          {t("settings.editor.displayAndCheckTitle", { defaultValue: "显示与检查" })}
        </h2>

        <div className={settingsCardClassName}>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
              {t("settings.appearance.showLineNumbers")}
            </span>
            <SettingsCheckboxSwitch
              checked={showLineNumbers.checked}
              onChange={showLineNumbers.onChange}
            />
          </label>

          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
              {t("settings.appearance.showInlineStyleMarkers")}
            </span>
            <SettingsCheckboxSwitch
              checked={showInlineStyleMarkers.checked}
              onChange={showInlineStyleMarkers.onChange}
            />
          </label>

          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("settings.editor.enableMarkdownLint")}
              </span>
              <span className={`block ${settingsRowDescClassName}`}>
                {t("settings.editor.lintHint", {
                  defaultValue: "基于 markdownlint 的实时规范诊断与波浪线提示。",
                })}
              </span>
            </span>
            <SettingsCheckboxSwitch
              checked={enableMarkdownLint.checked}
              onChange={enableMarkdownLint.onChange}
            />
          </label>
        </div>
      </section>

      {/* 模块 4：操作音效（三端共享；仅一个开关，无子选项/音量栏） */}
      <section className={settingsModuleClassName} aria-labelledby="editor-sound-title">
        <h2 id="editor-sound-title" className={settingsSectionTitleClassName}>
          {t("settings.editor.soundTitle")}
        </h2>
        <div className={settingsCardClassName}>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("settings.editor.operationSound")}
              </span>
              <span className={`block ${settingsRowDescClassName}`}>
                {t("settings.editor.operationSoundDesc")}
              </span>
            </span>
            <SettingsCheckboxSwitch
              checked={operationSound.checked}
              ariaLabel={t("settings.editor.operationSound")}
              testId="editor-operation-sound-switch"
              onChange={operationSound.onChange}
            />
          </label>
          {activationHaptic ? (
            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.editor.activationHaptic")}
                </span>
                <span className={`block ${settingsRowDescClassName}`}>
                  {t("settings.editor.activationHapticDesc")}
                </span>
              </span>
              <SettingsCheckboxSwitch
                checked={activationHaptic.checked}
                ariaLabel={t("settings.editor.activationHaptic")}
                testId="editor-activation-haptic-switch"
                onChange={activationHaptic.onChange}
              />
            </label>
          ) : null}
        </div>
      </section>

      {/* 模块 5：图片资源（低频，仅 Desktop 传入） */}
      {assetsDirectory ? (
        <section className={settingsModuleClassName} aria-labelledby="editor-assets-title">
          <h2 id="editor-assets-title" className={settingsSectionTitleClassName}>
            {t("settings.editor.assetsTitle", { defaultValue: "图片资源" })}
          </h2>

          <div className={settingsCardClassName}>
            <label htmlFor={ASSETS_INPUT_ID} className={settingsFieldRowClassName}>
              <span className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.editor.assetsField", { defaultValue: "图片资源目录" })}
                </span>
                <span id={ASSETS_HINT_ID} className={`block ${settingsRowDescClassName}`}>
                  {t("settings.editor.assetsHint", {
                    defaultValue:
                      "相对路径，支持 ./ 或 ../ 开头，可用 ${filename} 代表当前文档名。",
                  })}
                </span>
              </span>
              <span className={settingsFieldControlClassName}>
                <input
                  id={ASSETS_INPUT_ID}
                  type="text"
                  className={settingsInputClassName}
                  value={assetsDirectory.value}
                  onChange={(event) => assetsDirectory.onChange(event.target.value)}
                  placeholder={t("settings.editor.assetsPlaceholder", {
                    defaultValue: "./assets 或 ${filename}.assets",
                  })}
                  spellCheck={false}
                  aria-describedby={ASSETS_HINT_ID}
                />
              </span>
            </label>
          </div>
        </section>
      ) : null}

      {/* 宿主专属分组（如桌面端语音输入）：位于分组栈末尾，间距由 settingsGroupStackClassName 统一给出。 */}
      {children}
    </div>
  );
}
