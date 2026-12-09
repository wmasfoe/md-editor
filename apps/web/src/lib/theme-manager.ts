import {
  compileThemeCss,
  resolveCodeFontStack,
  resolveProseFontStack,
  setThemeStyleText,
  type BuiltInThemeId,
} from "@md-editor/app-ui";
import type { WebSettings } from "./web-settings";

export function resolveEffectiveColorScheme(theme: "light" | "dark" | "system"): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "light") return "light";
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyDesktopTheme(settings: WebSettings): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }

  const apply = () => {
    const scheme = resolveEffectiveColorScheme(settings.theme);
    const themeId: BuiltInThemeId = scheme === "dark" ? settings.darkTheme : settings.lightTheme;
    const css = compileThemeCss({
      baseTheme: themeId,
      colorScheme: scheme,
      customCssText: settings.customCss,
      typographyOverrides: {
        // 字体设置存的是选项 id（如 `lxgw-wenkai`），必须解析成完整字体栈再写入 CSS：
        // 裸 id 落进 `--theme-font` 后是非法字体族值，`body{font-family:var(--theme-font)}`
        // 会直接掉回浏览器默认字体。空选择（“跟随主题默认”）传 undefined 而非 ""，
        // 避免把主题自带的 `--theme-font` 覆盖成空值。
        proseFontFamily: resolveProseFontStack(settings.proseFontFamily) || undefined,
        codeFontFamily: resolveCodeFontStack(settings.codeFontFamily) || undefined,
        fontSize: settings.fontSize || undefined,
      },
    });

    // 注入桌面端一致的纯正 CSS 变量
    setThemeStyleText(css);

    const root = document.documentElement;
    root.dataset.themeScheme = scheme;
    root.dataset.themeBuiltin = themeId;

    if (scheme === "dark") {
      root.classList.add("dark");
      root.classList.remove("light");
    } else {
      root.classList.remove("dark");
      root.classList.add("light");
    }
  };

  apply();

  if (settings.theme !== "system" || typeof window.matchMedia !== "function") {
    return () => {};
  }

  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = () => apply();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
