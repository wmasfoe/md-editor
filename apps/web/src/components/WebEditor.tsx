import React, { useCallback, useLayoutEffect, useMemo } from "react";
import {
  AppEditor,
  ensureWebFontsForFontStacks,
  resolveCodeFontStack,
  resolveProseFontStack,
} from "@md-editor/app-ui";
import { useMarkdownLintEngine } from "@md-editor/app-ui/markdownlint";
import { type CodeMirrorEditorPorts } from "@md-editor/editor";
import { useTranslation } from "@md-editor/i18n";
import {
  containerDirectivePlugin,
  highlightPlugin,
  mathPlugin,
  mermaidPlugin,
} from "@md-editor/syntax-plugins";
import type { DocumentState } from "@md-editor/core";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { officialMdxPlugins } from "@md-editor/mdx-plugins/metadata";
import type { WebSettings } from "../lib/web-settings";
import { webFileSystem } from "../lib/web-file-system";

export interface WebEditorProps {
  readonly document: DocumentState;
  readonly settings: WebSettings;
  readonly activeFilePath?: string | null;
  readonly resolveImageSrc?: (source: string) => string;
  readonly onRendererPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
}

export function WebEditor({
  document,
  settings,
  activeFilePath,
  resolveImageSrc,
  onRendererPortsChange,
}: WebEditorProps) {
  const { t } = useTranslation();

  const suggestionLabels = useMemo(
    () => ({
      accept: t("editor.suggestion.accept"),
      dismiss: t("editor.suggestion.dismiss"),
      viewportAbove: t("editor.suggestion.viewportAbove"),
      viewportBelow: t("editor.suggestion.viewportBelow"),
      viewportLocate: t("editor.suggestion.viewportLocate"),
    }),
    [t],
  );

  // 注入官方 MDX 组件（支持 Callout 等）
  const mdxComponents = useMemo(() => createBuiltInMdxRegistry(officialMdxPlugins), []);
  // 注入 Markdown 语法扩展插件（如高亮、:::info 容器指令、LaTeX 数学公式与 Mermaid 图表）
  const plugins = useMemo(() => {
    const all = [highlightPlugin, containerDirectivePlugin, mathPlugin, mermaidPlugin];
    if (!settings.plugins?.enabled) return all;
    return all.filter((p) => settings.plugins.enabled[p.id] ?? true);
  }, [settings.plugins]);

  const handleResolveImageSrc = useCallback(
    (source: string) => {
      if (resolveImageSrc) {
        return resolveImageSrc(source);
      }
      return webFileSystem.resolveImageSrc(source, activeFilePath);
    },
    [resolveImageSrc, activeFilePath],
  );

  const markdownlint = useMarkdownLintEngine();

  // 字体设置落 DOM 的两条链（与桌面端同构）：
  // 1. 解析后的栈注入 `--theme-font` / `--theme-mono-font`，由 AppEditor 内联到编辑器根节点；
  // 2. 本 effect 把同一份解析结果交给 WebFont 加载器按需挂 `@font-face`。
  // 第 2 步不可省：用户手选的字体只出现在变量里，主题 CSS 扫描路径看不到它，
  // 在未声明该字体的主题下会静默回退到系统字体。空串（跟随主题默认）交给主题路径。
  const proseFontFamily = useMemo(
    () => resolveProseFontStack(settings.proseFontFamily),
    [settings.proseFontFamily],
  );
  const codeFontFamily = useMemo(
    () => resolveCodeFontStack(settings.codeFontFamily),
    [settings.codeFontFamily],
  );

  // 用 layout effect：规则要在首帧绘制前就位，否则先按回退字体量一次版再换字体。
  useLayoutEffect(() => {
    ensureWebFontsForFontStacks([proseFontFamily, codeFontFamily]);
  }, [proseFontFamily, codeFontFamily]);

  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--theme-surface)]">
      <AppEditor
        document={document}
        plugins={plugins}
        mdxMode={true}
        mdxComponents={mdxComponents}
        theme={{
          typography: {
            fontSize: settings.fontSize,
            proseFontFamily,
            codeFontFamily,
          },
        }}
        codeBlockLineNumbers={settings.showCodeBlockLineNumbers}
        showInlineStyleMarkers={settings.showInlineStyleMarkers}
        enableMarkdownLint={Boolean(markdownlint) && settings.enableMarkdownLint}
        markdownlint={markdownlint}
        ariaLabel={t("sidebar.editorAria")}
        suggestionLabels={suggestionLabels}
        resolveImageSrc={handleResolveImageSrc}
        onRendererPortsChange={onRendererPortsChange}
        openLinkTarget={(url) => {
          // Web 端外链一律以新标签页安全打开
          window.open(url, "_blank", "noopener,noreferrer");
        }}
      />
    </div>
  );
}
