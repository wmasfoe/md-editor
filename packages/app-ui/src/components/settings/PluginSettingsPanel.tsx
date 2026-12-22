/**
 * @fileoverview 跨端统一 Markdown 扩展插件配置面板组件 (Plugin Settings Panel)
 *
 * 内置四个语法扩展卡片直显：图标 + 名称 + 简洁描述 + 单个语法示例 + 可访问开关。
 * 不再重复展示「官方」徽标与特性标签，也移除 Web/uTools 上无功能的「敬请期待」占位。
 */

import type { ReactNode } from "react";
import {
  OFFICIAL_SYNTAX_PLUGINS_METADATA,
  type OfficialSyntaxPluginDescriptor,
  type OfficialSyntaxPluginId,
} from "@md-editor/syntax-plugins/metadata";
import { useTranslation } from "@md-editor/i18n";
import {
  pluginCodeChipClassName,
  settingsDescriptionClassName,
  settingsGroupStackClassName,
  settingsModuleClassName,
  settingsSectionTitleClassName,
} from "./settings-styles";
import { PluginCard, PluginToggle } from "./PluginCard";

export interface PluginSettingsPanelProps {
  readonly plugins: { readonly enabled: Readonly<Record<string, boolean>> };
  readonly onTogglePlugin: (pluginId: string, enabled: boolean) => void;
  readonly children?: ReactNode;
}

/** 官方插件专属线性矢量图标（消费主题语义色，不硬编码饱和色）。 */
function PluginIcon({ id }: { readonly id: OfficialSyntaxPluginId }): ReactNode {
  switch (id) {
    case "markdown.highlight":
      return (
        <svg
          className="size-4 text-[var(--theme-warning)]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 11-6 6v3h3l6-6" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </svg>
      );
    case "markdown.math":
      return (
        <svg
          className="size-4 text-[var(--theme-primary)]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 4H6l7 8-7 8h12" />
        </svg>
      );
    case "markdown.mermaid":
      return (
        <svg
          className="size-4 text-[var(--theme-tip)]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="15" y="15" width="6" height="6" rx="1.5" />
          <rect x="15" y="3" width="6" height="6" rx="1.5" />
          <path d="M9 6h3a3 3 0 0 1 3 3v6" />
          <path d="M12 6h3" />
        </svg>
      );
    case "markdown.directive":
      return (
        <svg
          className="size-4 text-[var(--theme-info)]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M12 8v4" />
          <path d="M12 16h.01" />
        </svg>
      );
    default:
      return (
        <svg
          className="size-4 text-[var(--theme-muted)]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2v20M2 12h20" />
        </svg>
      );
  }
}

function PluginItemCard({
  descriptor,
  isEnabled,
  onToggle,
}: {
  readonly descriptor: OfficialSyntaxPluginDescriptor;
  readonly isEnabled: boolean;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const nameKey = `settings.plugins.items.${descriptor.id}.name`;
  const descKey = `settings.plugins.items.${descriptor.id}.description`;
  const hintKey = `settings.plugins.items.${descriptor.id}.syntaxHint`;

  const translatedName = t(nameKey, { defaultValue: descriptor.name });
  const translatedDesc = t(descKey, { defaultValue: descriptor.description });
  const translatedHint = t(hintKey, { defaultValue: descriptor.syntaxHint });

  return (
    <div data-plugin-card={descriptor.id} className="min-w-0">
      <PluginCard
        icon={<PluginIcon id={descriptor.id} />}
        title={translatedName}
        dimmed={!isEnabled}
        description={translatedDesc}
        meta={
          <code className={pluginCodeChipClassName} data-plugin-example={descriptor.id}>
            {translatedHint}
          </code>
        }
        trailing={
          <PluginToggle
            checked={isEnabled}
            onChange={onToggle}
            ariaLabel={t("settings.plugins.toggleAria", { name: translatedName })}
            statusLabel={
              isEnabled ? t("settings.plugins.enabledStatus") : t("settings.plugins.disabledStatus")
            }
            testId={`plugin-toggle-${descriptor.id}`}
          />
        }
      />
    </div>
  );
}

export function PluginSettingsPanel({
  plugins,
  onTogglePlugin,
  children,
}: PluginSettingsPanelProps) {
  const { t } = useTranslation();
  return (
    // 宿主注入的额外分组（桌面端的「外部插件」）作为同级分组排在插件列表之后：
    // 组间距离交给 `settingsGroupStackClassName`，不在子分组上再叠 `mt-*`。
    <div className={settingsGroupStackClassName}>
      <section className={settingsModuleClassName} aria-labelledby="plugin-settings-title">
        <h2 id="plugin-settings-title" className={settingsSectionTitleClassName}>
          {t("settings.plugins.title")}
        </h2>
        <p className={settingsDescriptionClassName}>{t("settings.plugins.desc")}</p>

        <div className="grid gap-2.5" data-testid="builtin-plugin-cards">
          {OFFICIAL_SYNTAX_PLUGINS_METADATA.map((descriptor) => {
            const isEnabled = plugins.enabled[descriptor.id] ?? descriptor.defaultEnabled;
            return (
              <PluginItemCard
                key={descriptor.id}
                descriptor={descriptor}
                isEnabled={isEnabled}
                onToggle={(enabled) => onTogglePlugin(descriptor.id, enabled)}
              />
            );
          })}
        </div>
      </section>
      {children}
    </div>
  );
}
