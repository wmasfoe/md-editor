/**
 * @fileoverview 跨端统一编辑器配置面板组件 (Editor Settings Panel)
 *
 * 分组顺序按使用频率排：排版（含字号）→ 显示 → 规范检查 → 图片资源。
 * 低频的规范与资源放在底部独立小组里，组标题直接说明内容，不再用大段泛化说明占位。
 */

import { useTranslation } from "@md-editor/i18n";
import {
  CODE_FONT_OPTIONS,
  PROSE_FONT_OPTIONS,
  WYSIWYG_FONT_SIZE_MAX,
  WYSIWYG_FONT_SIZE_MIN,
} from "../../themes/editor-fonts";
import { SettingsNumberField } from "./SettingsNumberField";
import {
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsModuleClassName,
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
  editorMode,
  assetsDirectory,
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

        <div className="mt-3 grid gap-3">
          <div className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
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
            <label className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
              <span className={settingsFieldLabelClassName}>
                {t("web.currentEditorMode", { defaultValue: "编辑模式" })}
              </span>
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
                <option value="source">{t("web.sourceMode", { defaultValue: "源码模式" })}</option>
              </select>
            </label>
          ) : null}

          {proseFont ? (
            <>
              <label className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.appearance.proseFont")}
                </span>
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
              </label>

              {isCustomProse ? (
                <label className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
                  <span className={settingsFieldLabelClassName}>
                    {t("settings.appearance.customProseFont")}
                  </span>
                  <input
                    type="text"
                    className={settingsInputClassName}
                    placeholder={t("settings.appearance.customProsePlaceholder")}
                    value={proseFont.value}
                    onChange={(event) => proseFont.onChange(event.target.value)}
                  />
                </label>
              ) : null}
            </>
          ) : null}

          {codeFont ? (
            <>
              <label className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.appearance.codeFont")}
                </span>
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
              </label>

              {isCustomCode ? (
                <label className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1">
                  <span className={settingsFieldLabelClassName}>
                    {t("settings.appearance.customCodeFont")}
                  </span>
                  <input
                    type="text"
                    className={settingsInputClassName}
                    placeholder={t("settings.appearance.customCodePlaceholder")}
                    value={codeFont.value}
                    onChange={(event) => codeFont.onChange(event.target.value)}
                  />
                </label>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      {/* 模块 2：显示 */}
      <section className={settingsModuleClassName} aria-labelledby="editor-display-title">
        <h2 id="editor-display-title" className={settingsSectionTitleClassName}>
          {t("settings.editor.displayTitle", { defaultValue: "显示" })}
        </h2>

        <div className="mt-3 grid gap-2">
          <label className="flex min-h-8 items-center gap-2 text-[13px] text-[var(--theme-text)]">
            <input
              type="checkbox"
              className="size-4 rounded border-[var(--theme-border)] accent-[var(--theme-primary)]"
              checked={showLineNumbers.checked}
              onChange={(event) => showLineNumbers.onChange(event.target.checked)}
            />
            <span>{t("settings.appearance.showLineNumbers")}</span>
          </label>

          <label className="flex min-h-8 items-center gap-2 text-[13px] text-[var(--theme-text)]">
            <input
              type="checkbox"
              className="size-4 rounded border-[var(--theme-border)] accent-[var(--theme-primary)]"
              checked={showInlineStyleMarkers.checked}
              onChange={(event) => showInlineStyleMarkers.onChange(event.target.checked)}
            />
            <span>{t("settings.appearance.showInlineStyleMarkers")}</span>
          </label>
        </div>
      </section>

      {/* 模块 3：规范检查（低频） */}
      <section className={settingsModuleClassName} aria-labelledby="editor-lint-title">
        <h2 id="editor-lint-title" className={settingsSectionTitleClassName}>
          {t("settings.editor.lintTitle", { defaultValue: "规范检查" })}
        </h2>

        <div className="mt-3">
          <label className="flex min-h-8 items-center gap-2 text-[13px] text-[var(--theme-text)]">
            <input
              type="checkbox"
              className="size-4 rounded border-[var(--theme-border)] accent-[var(--theme-primary)]"
              checked={enableMarkdownLint.checked}
              onChange={(event) => enableMarkdownLint.onChange(event.target.checked)}
            />
            <span>{t("settings.editor.enableMarkdownLint")}</span>
          </label>
          <p className={settingsDescriptionClassName}>
            {t("settings.editor.lintHint", {
              defaultValue: "基于 markdownlint 的实时规范诊断与波浪线提示。",
            })}
          </p>
        </div>
      </section>

      {/* 模块 4：图片资源（低频，仅 Desktop 传入） */}
      {assetsDirectory ? (
        <section className={settingsModuleClassName} aria-labelledby="editor-assets-title">
          <h2 id="editor-assets-title" className={settingsSectionTitleClassName}>
            {t("settings.editor.assetsTitle", { defaultValue: "图片资源" })}
          </h2>

          <div className="mt-3 grid gap-2">
            <label
              htmlFor={ASSETS_INPUT_ID}
              className="grid grid-cols-[minmax(120px,160px)_minmax(0,1fr)] items-center gap-3 max-[760px]:grid-cols-1"
            >
              <span className={settingsFieldLabelClassName}>
                {t("settings.editor.assetsField", { defaultValue: "图片资源目录" })}
              </span>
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
            </label>
            <p id={ASSETS_HINT_ID} className={settingsDescriptionClassName}>
              {t("settings.editor.assetsHint", {
                defaultValue: "相对路径，支持 ./ 或 ../ 开头，可用 ${filename} 代表当前文档名。",
              })}
            </p>
          </div>
        </section>
      ) : null}
    </div>
  );
}
