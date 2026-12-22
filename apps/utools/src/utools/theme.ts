export type UtoolsThemePreference = "system" | "light" | "dark";
export type ResolvedUtoolsTheme = "light" | "dark";

/** 将用户偏好与宿主明暗状态收敛为唯一的渲染主题。 */
export function resolveUtoolsTheme(
  preference: UtoolsThemePreference,
  hostPrefersDark: boolean,
): ResolvedUtoolsTheme {
  if (preference === "system") {
    return hostPrefersDark ? "dark" : "light";
  }
  return preference;
}

/**
 * 读取当前 uTools 页面实际生效的明暗主题：
 * 优先取 `applyResolvedUtoolsTheme` 写入根节点的 `data-theme` / class，缺失时回退到设置偏好。
 */
export function resolveActiveUtoolsTheme(preference: UtoolsThemePreference): ResolvedUtoolsTheme {
  if (typeof document !== "undefined") {
    const datasetTheme = document.documentElement?.dataset?.theme;
    if (datasetTheme === "light" || datasetTheme === "dark") {
      return datasetTheme;
    }
    if (document.documentElement?.classList?.contains("dark")) {
      return "dark";
    }
    if (document.documentElement?.classList?.contains("light")) {
      return "light";
    }
  }
  let hostPrefersDark = false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      hostPrefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      hostPrefersDark = false;
    }
  }
  return resolveUtoolsTheme(preference, hostPrefersDark);
}

/**
 * 同步根节点主题状态。显式 light class 用于阻止系统暗色媒体查询覆盖用户选择。
 */
export function applyResolvedUtoolsTheme(
  root: Pick<HTMLElement, "classList" | "dataset">,
  resolvedTheme: ResolvedUtoolsTheme,
): void {
  root.classList.toggle("light", resolvedTheme === "light");
  root.classList.toggle("dark", resolvedTheme === "dark");
  root.dataset.theme = resolvedTheme;
}
