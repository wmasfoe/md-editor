import { useCallback, useEffect, useRef, useState } from "react";
import {
  compileThemeCss,
  resolveCodeFontStack,
  resolveProseFontStack,
  setThemeStyleText,
} from "@md-editor/app-ui";
import { setOperationSoundEnabled } from "@md-editor/app-ui/sound";
import { loadUtoolsSettings, saveUtoolsSettings, type UtoolsSettings } from "./db-storage";
import { applyResolvedUtoolsTheme, resolveUtoolsTheme } from "./theme";

/**
 * 把设置里的字体选项 id 映射成 `compileThemeCss` 的排版覆盖。
 *
 * 字体设置存的是选项 id（如 `lxgw-wenkai`），必须解析成完整字体栈再写入 CSS：
 * 裸 id 落进 `--theme-font` 后是非法字体族值，`body{font-family:var(--theme-font)}`
 * 会直接掉回浏览器默认字体。空选择（“跟随主题默认”）传 undefined 而非 ""，
 * 避免把主题自带的 `--theme-font` 覆盖成空值。
 */
export function resolveUtoolsTypographyOverrides(
  settings: Pick<UtoolsSettings, "proseFontFamily" | "codeFontFamily" | "fontSize">,
): {
  readonly proseFontFamily: string | undefined;
  readonly codeFontFamily: string | undefined;
  readonly fontSize: number | undefined;
} {
  return {
    proseFontFamily: resolveProseFontStack(settings.proseFontFamily) || undefined,
    codeFontFamily: resolveCodeFontStack(settings.codeFontFamily) || undefined,
    fontSize: settings.fontSize || undefined,
  };
}

export function useUtoolsThemeSettings() {
  const [settings, setSettings] = useState<UtoolsSettings>(() => loadUtoolsSettings());
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsBeforeDialogRef = useRef(settings);

  const handleUpdateSettings = useCallback(
    (updater: Partial<UtoolsSettings> | ((prev: UtoolsSettings) => UtoolsSettings)) => {
      setSettings((prev) => {
        return typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
      });
    },
    [],
  );

  const handleOpenSettings = useCallback(() => {
    settingsBeforeDialogRef.current = settingsRef.current;
    setIsSettingsOpen(true);
  }, []);

  const handleCancelSettings = useCallback(() => {
    setSettings(settingsBeforeDialogRef.current);
    setOperationSoundEnabled(settingsBeforeDialogRef.current.operationSoundEnabled);
    setIsSettingsOpen(false);
  }, []);

  const handleSaveSettings = useCallback(() => {
    const next = settingsRef.current;
    saveUtoolsSettings(next);
    settingsBeforeDialogRef.current = next;
    setIsSettingsOpen(false);
  }, []);

  const applyTheme = useCallback((themeMode: "system" | "light" | "dark") => {
    let isDark = false;
    if (themeMode === "dark") {
      isDark = true;
    } else if (themeMode === "light") {
      isDark = false;
    } else {
      if (typeof window !== "undefined" && window.utools?.isDarkColors) {
        isDark = window.utools.isDarkColors();
      } else if (typeof window !== "undefined") {
        isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      }
    }

    const resolved = resolveUtoolsTheme(themeMode, isDark);
    if (typeof document !== "undefined") {
      applyResolvedUtoolsTheme(document.documentElement, resolved);
    }

    const activeThemeId =
      resolved === "dark"
        ? (settingsRef.current.darkTheme ?? "charcoal-dark")
        : (settingsRef.current.lightTheme ?? "paper-light");

    const compiledCss = compileThemeCss({
      baseTheme: activeThemeId,
      colorScheme: resolved,
      typographyOverrides: resolveUtoolsTypographyOverrides(settingsRef.current),
    });

    setThemeStyleText(compiledCss);
  }, []);

  useEffect(() => {
    applyTheme(settings.theme);

    if (settings.theme === "system" && typeof window !== "undefined") {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      const onChange = () => applyTheme("system");
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    // 字体与字号字段必须在依赖里：它们由 `settingsRef.current` 读进主题 CSS，
    // 漏掉就会变成“改字体只在主题/明暗变化后才刷新”。重跑是幂等的：
    // `setThemeStyleText` 文本相同时直接返回，effect 自身不产生 state 更新，不会循环。
  }, [
    applyTheme,
    settings.theme,
    settings.lightTheme,
    settings.darkTheme,
    settings.proseFontFamily,
    settings.codeFontFamily,
    settings.fontSize,
  ]);

  return {
    settings,
    settingsRef,
    isSettingsOpen,
    applyTheme,
    handleOpenSettings,
    handleCancelSettings,
    handleSaveSettings,
    handleUpdateSettings,
  };
}
