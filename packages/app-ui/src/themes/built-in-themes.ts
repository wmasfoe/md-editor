/**
 * @fileoverview 内置主题 CSS 契约
 *
 * 色值与材质严格对齐仓库根目录 `DESIGN.md`（唯一设计事实来源）：
 * - §3.1 精调「宣纸 paper-light」与「炭焙 charcoal-dark」语义令牌；
 * - §3.2 语义提示色（info / tip / important / warning）随纸墨深浅调和；
 * - §3.3 浮层轻磨砂令牌（`--theme-glass-*`）：**只服务真浮层**（命令面板、Popover、
 *   菜单、确认弹窗），已彻底移除旧版「液态玻璃圆泡」令牌，常驻工具图标走无边框静默语汇。
 * - 全部可读文案令牌满足 WCAG 2.1 AA（≥ 4.5:1），由 `tests/built-in-themes.test.ts`
 *   的对比度守护单测逐条锁死，改色前先看那里。
 *
 * 所有内置主题（含 kami 系）都必须声明同一组语义令牌，否则切换主题时会出现
 * 「某个变量无定义 → 回退到透明/继承色」的样式断层。新增令牌时请同步
 * `packages/app-ui/tests/built-in-themes.test.ts` 的 REQUIRED_THEME_TOKENS 清单。
 */

import { KAMI_DARK_THEME_CSS, KAMI_LIGHT_THEME_CSS } from "./kami-themes";
import type { BuiltInThemeId, BuiltInThemeOption } from "./theme-schema";
import { ensureWebFontsForCss } from "./webfont-loader";

export type { BuiltInThemeId, BuiltInThemeOption };

export const BUILT_IN_LIGHT_THEME_OPTIONS: readonly BuiltInThemeOption[] = [
  { id: "paper-light", label: "宣纸" },
  { id: "kami-light", label: "Kami (纸)" },
  { id: "github-light", label: "GitHub" },
  { id: "gothic-light", label: "Gothic" },
];

export const BUILT_IN_DARK_THEME_OPTIONS: readonly BuiltInThemeOption[] = [
  { id: "charcoal-dark", label: "炭焙" },
  { id: "kami-dark", label: "Kami (墨)" },
  { id: "night-dark", label: "Night" },
];

export function builtInThemeCss(themeId: BuiltInThemeId): string {
  switch (themeId) {
    case "github-light":
      return GITHUB_LIGHT_THEME_CSS;
    case "gothic-light":
      return GOTHIC_LIGHT_THEME_CSS;
    case "night-dark":
      return NIGHT_DARK_THEME_CSS;
    case "paper-light":
      return PAPER_LIGHT_THEME_CSS;
    case "charcoal-dark":
      return CHARCOAL_DARK_THEME_CSS;
    case "kami-light":
      return KAMI_LIGHT_THEME_CSS;
    case "kami-dark":
      return KAMI_DARK_THEME_CSS;
  }
}

export function setThemeStyleText(css: string): void {
  if (typeof document === "undefined") {
    return;
  }
  ensureWebFontsForCss(css);
  let style = document.getElementById("md-editor-custom-theme") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "md-editor-custom-theme";
    document.head.append(style);
  }
  if (style.textContent === css) {
    return;
  }
  style.textContent = css;
}

const GITHUB_LIGHT_THEME_CSS = `
:root {
  color-scheme: light;
  --theme-bg: #f6f8fa;
  --theme-bg-muted: #f6f8fa;
  --theme-chrome: #ffffff;
  --theme-surface: #ffffff;
  --theme-chrome-soft: var(--theme-surface);
  --theme-card-bg: rgba(255, 255, 255, 0.76);
  --theme-text: #24292f;
  --theme-muted: #57606a;
  --theme-control-text: #57606a;
  --theme-control-subtle: #6e7781;
  --theme-disabled: #8c959f;
  --theme-title: #1f2328;
  --theme-border: #d8dee4;
  --theme-border-strong: #afb8c1;
  --theme-hairline: rgba(31, 35, 40, 0.075);
  --theme-hairline-soft: rgba(31, 35, 40, 0.05);
  --theme-primary: #0969da;
  --theme-primary-fill: var(--theme-primary);
  --theme-primary-soft: rgba(9, 105, 218, 0.1);
  --theme-primary-selected: rgba(9, 105, 218, 0.24);
  --theme-control-hover: #f3f4f6;
  --theme-control-active: #eaeef2;
  --theme-danger-bg: rgba(207, 34, 46, 0.1);
  --theme-danger-text: #cf222e;
  --theme-info: #0969da;
  --theme-info-bg: rgba(9, 105, 218, 0.07);
  --theme-tip: #1a7f37;
  --theme-tip-bg: rgba(26, 127, 55, 0.07);
  --theme-important: #8250df;
  --theme-important-bg: rgba(130, 80, 223, 0.07);
  --theme-warning: #9a6700;
  --theme-warning-bg: rgba(154, 103, 0, 0.08);
  --theme-code: #24292f;
  --theme-code-bg: #f6f8fa;
  --theme-code-head: #eef2f6;
  --theme-code-border: #d8dee4;
  --theme-code-gutter-bg: #f6f8fa;
  --theme-code-gutter-text: #6e7781;
  --theme-code-keyword: #cf222e;
  --theme-code-string: #0a3069;
  --theme-code-comment: #6e7781;
  --theme-code-number: #0550ae;
  --theme-code-tag: #116329;
  --theme-code-attribute: #8250df;
  --theme-code-variable: #0550ae;
  --theme-inline-code-bg: rgba(175, 184, 193, 0.2);
  --theme-shadow: 0 1px 1px rgba(31, 35, 40, 0.04), 0 8px 24px rgba(140, 149, 159, 0.18);
  --theme-heading-accent: #0969da;
  --theme-strong-accent: #8250df;
  --theme-em-accent: #0550ae;
  --theme-del-accent: #cf222e;
  --theme-code-accent: #116329;
  --theme-marker-dim: #6e7781;
  /* 浮层轻磨砂令牌（DESIGN.md §3.3）：仅真浮层消费，冷白纸面系派生 */
  --theme-glass-blur: blur(18px) saturate(160%);
  --theme-glass-surface: rgba(252, 250, 246, 0.88);
  --theme-glass-outer: rgba(31, 35, 40, 0.08);
  --theme-glass-shadow: 0 12px 32px -10px rgba(28, 24, 20, 0.16), 0 2px 6px rgba(28, 24, 20, 0.06);
  --theme-font:
    -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif;
  --theme-mono-font:
    ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono",
    Consolas, monospace;
}
`;

const GOTHIC_LIGHT_THEME_CSS = `
:root {
  color-scheme: light;
  --theme-bg: #fbfaf5;
  --theme-bg-muted: #f3f0e8;
  --theme-chrome: #fffdf8;
  --theme-surface: #fffdf8;
  --theme-chrome-soft: var(--theme-surface);
  --theme-card-bg: rgba(255, 253, 248, 0.78);
  --theme-text: #2d2b28;
  --theme-muted: #786f64;
  --theme-control-text: #675f56;
  --theme-control-subtle: #93887a;
  --theme-disabled: #aaa093;
  --theme-title: #181715;
  --theme-border: #e5ded1;
  --theme-border-strong: #cfc4b3;
  --theme-hairline: rgba(45, 43, 40, 0.07);
  --theme-hairline-soft: rgba(45, 43, 40, 0.045);
  --theme-primary: #7b5d2a;
  --theme-primary-fill: var(--theme-primary);
  --theme-primary-soft: rgba(123, 93, 42, 0.12);
  --theme-primary-selected: rgba(123, 93, 42, 0.24);
  --theme-control-hover: #f1ece2;
  --theme-control-active: #e8dfd0;
  --theme-danger-bg: rgba(166, 47, 47, 0.1);
  --theme-danger-text: #a62f2f;
  --theme-info: #3f6f7a;
  --theme-info-bg: rgba(63, 111, 122, 0.07);
  --theme-tip: #2e6b3b;
  --theme-tip-bg: rgba(46, 107, 59, 0.07);
  --theme-important: #8c3f63;
  --theme-important-bg: rgba(140, 63, 99, 0.07);
  --theme-warning: #a05a2c;
  --theme-warning-bg: rgba(160, 90, 44, 0.08);
  --theme-code: #332f2b;
  --theme-code-bg: #f2eadf;
  --theme-code-head: #f0e9dd;
  --theme-code-border: #dfd3c2;
  --theme-code-gutter-bg: #ece3d6;
  --theme-code-gutter-text: #8f8374;
  --theme-code-keyword: #8c3f63;
  --theme-code-string: #587139;
  --theme-code-comment: #8c8378;
  --theme-code-number: #a05a2c;
  --theme-code-tag: #3f6f7a;
  --theme-code-attribute: #8c3f63;
  --theme-code-variable: #7b5d2a;
  --theme-inline-code-bg: #efe7da;
  --theme-shadow: 0 1px 1px rgba(47, 43, 37, 0.06), 0 10px 30px rgba(47, 43, 37, 0.12);
  --theme-heading-accent: #7b5d2a;
  --theme-strong-accent: #6a3d9a;
  --theme-em-accent: #2e6b5e;
  --theme-del-accent: #8c2c1a;
  --theme-code-accent: #2e6b3b;
  --theme-marker-dim: #9f9990;
  /* 浮层轻磨砂令牌（DESIGN.md §3.3）：仅真浮层消费，暖米纸面系派生 */
  --theme-glass-blur: blur(18px) saturate(160%);
  --theme-glass-surface: rgba(252, 250, 246, 0.88);
  --theme-glass-outer: rgba(47, 43, 37, 0.08);
  --theme-glass-shadow: 0 12px 32px -10px rgba(28, 24, 20, 0.16), 0 2px 6px rgba(28, 24, 20, 0.06);
  --theme-font:
    "Century Gothic", "Avenir Next", Avenir, "Helvetica Neue", Helvetica, Arial,
    "PingFang SC", "Microsoft YaHei UI", sans-serif;
  --theme-mono-font:
    ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono",
    Consolas, monospace;
  --theme-content-width: 820px;
}
`;

const NIGHT_DARK_THEME_CSS = `
:root {
  color-scheme: dark;
  --theme-bg: #0b0d10;
  --theme-bg-muted: #15181d;
  --theme-chrome: #101318;
  --theme-surface: #14171d;
  --theme-chrome-soft: var(--theme-surface);
  --theme-card-bg: rgba(20, 23, 29, 0.76);
  --theme-text: #d7dae0;
  --theme-muted: #9aa3ad;
  --theme-control-text: #b5bdc7;
  --theme-control-subtle: #7e8792;
  --theme-disabled: #666f7b;
  --theme-title: #f1f3f5;
  --theme-border: #262c35;
  --theme-border-strong: #3a424f;
  --theme-hairline: rgba(220, 227, 234, 0.075);
  --theme-hairline-soft: rgba(220, 227, 234, 0.045);
  --theme-primary: #7aa2f7;
  --theme-primary-fill: #4774ca;
  --theme-primary-soft: rgba(122, 162, 247, 0.16);
  --theme-primary-selected: rgba(122, 162, 247, 0.32);
  --theme-control-hover: #1c222b;
  --theme-control-active: #252d38;
  --theme-danger-bg: rgba(255, 92, 118, 0.13);
  --theme-danger-text: #ff8a9e;
  --theme-info: #7dcfff;
  --theme-info-bg: rgba(125, 207, 255, 0.11);
  --theme-tip: #9ece6a;
  --theme-tip-bg: rgba(158, 206, 106, 0.11);
  --theme-important: #bb9af7;
  --theme-important-bg: rgba(187, 154, 247, 0.11);
  --theme-warning: #ff9e64;
  --theme-warning-bg: rgba(255, 158, 100, 0.11);
  --theme-code: #dce3ea;
  --theme-code-bg: #0f1217;
  --theme-code-head: #171b22;
  --theme-code-border: #2b313a;
  --theme-code-gutter-bg: #12161c;
  --theme-code-gutter-text: #737d8a;
  --theme-code-keyword: #bb9af7;
  --theme-code-string: #9ece6a;
  --theme-code-comment: #6d7581;
  --theme-code-number: #ff9e64;
  --theme-code-tag: #7dcfff;
  --theme-code-attribute: #bb9af7;
  --theme-code-variable: #7dcfff;
  --theme-inline-code-bg: #1d232d;
  --theme-shadow: 0 1px 1px rgba(0, 0, 0, 0.5), 0 18px 44px rgba(0, 0, 0, 0.36);
  --theme-heading-accent: #7aa2f7;
  --theme-strong-accent: #bb9af7;
  --theme-em-accent: #7dcfff;
  --theme-del-accent: #f7768e;
  --theme-code-accent: #9ece6a;
  --theme-marker-dim: #565f89;
  /* 浮层轻磨砂令牌（DESIGN.md §3.3）：仅真浮层消费，冷调深色系派生 */
  --theme-glass-blur: blur(18px) saturate(160%);
  --theme-glass-surface: rgba(36, 33, 30, 0.88);
  --theme-glass-outer: rgba(244, 239, 230, 0.1);
  --theme-glass-shadow: 0 16px 40px -10px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.3);
  --theme-font:
    -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif;
  --theme-mono-font:
    ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono",
    Consolas, monospace;
}
`;

/**
 * 宣纸（浅色出厂默认）：`--theme-*` 数值逐条对齐 `DESIGN.md` §3.1 / §3.3 定版表。
 * 画布 100% 纯净无玻璃滤镜，层级只靠色阶与 `opacity ≤ 8%` 的发丝边区分。
 */
const PAPER_LIGHT_THEME_CSS = `
:root {
  color-scheme: light;
  --theme-bg: #faf8f4;
  --theme-surface: #faf8f4;
  --theme-chrome: #f1eee7;
  --theme-chrome-soft: var(--theme-surface);
  --theme-bg-muted: #f3efe8;
  --theme-card-bg: rgba(255, 254, 251, 0.76);
  --theme-title: #181614;
  --theme-text: #34302b;
  --theme-muted: #686158;
  --theme-control-text: #4a453e;
  --theme-control-subtle: #716a61;
  --theme-disabled: #b5afa6;
  --theme-hairline: rgba(34, 29, 24, 0.065);
  --theme-hairline-soft: rgba(34, 29, 24, 0.045);
  --theme-border: rgba(34, 29, 24, 0.08);
  --theme-border-strong: rgba(34, 29, 24, 0.14);
  --theme-primary: #9b2c3e;
  /* 浅色下主按钮填充与朱砂强调同值，写 var() 让两者永不漂移 */
  --theme-primary-fill: var(--theme-primary);
  --theme-primary-soft: rgba(155, 44, 62, 0.09);
  --theme-primary-selected: rgba(155, 44, 62, 0.18);
  --theme-control-hover: rgba(34, 29, 24, 0.045);
  --theme-control-active: rgba(34, 29, 24, 0.08);
  --theme-danger-text: #b53333;
  --theme-danger-bg: rgba(181, 51, 51, 0.09);
  --theme-info: #2e5c7a;
  --theme-info-bg: rgba(46, 92, 122, 0.07);
  --theme-tip: #2f6b4b;
  --theme-tip-bg: rgba(47, 107, 75, 0.07);
  --theme-important: #9b2c3e;
  --theme-important-bg: rgba(155, 44, 62, 0.06);
  --theme-warning: #9c631c;
  --theme-warning-bg: rgba(156, 99, 28, 0.08);
  --theme-code: #34302b;
  --theme-code-bg: #f3efe8;
  --theme-code-head: #ece7de;
  --theme-code-border: rgba(34, 29, 24, 0.065);
  --theme-code-gutter-bg: #ece7de;
  --theme-code-gutter-text: #716a61;
  --theme-code-keyword: #8c3f63;
  --theme-code-string: #587139;
  --theme-code-comment: #716a61;
  --theme-code-number: #a05a2c;
  --theme-code-tag: #3f6f7a;
  --theme-code-attribute: #8c3f63;
  --theme-code-variable: #9b2c3e;
  --theme-inline-code-bg: rgba(155, 44, 62, 0.07);
  --theme-heading-accent: #9b2c3e;
  --theme-strong-accent: #9b2c3e;
  --theme-em-accent: #5a4420;
  --theme-del-accent: #b53333;
  --theme-code-accent: #2e6b3b;
  --theme-marker-dim: #716a61;
  --theme-mark: rgba(255, 205, 80, 0.36);
  --theme-shadow: 0 1px 2px rgba(34, 29, 24, 0.04), 0 14px 34px -24px rgba(34, 29, 24, 0.22);
  /* 浮层轻磨砂令牌（DESIGN.md §3.3 浅色契约）：无 4 层白色反光倒角，只有轻模糊 + 轻投影 */
  --theme-glass-blur: blur(18px) saturate(160%);
  --theme-glass-surface: rgba(252, 250, 246, 0.88);
  --theme-glass-outer: rgba(34, 29, 24, 0.08);
  --theme-glass-shadow: 0 12px 32px -10px rgba(28, 24, 20, 0.16), 0 2px 6px rgba(28, 24, 20, 0.06);
  --theme-font:
    "LXGW WenKai", "LXGW WenKai Screen", "LXGW WenKai GB",
    -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB",
    "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
  --theme-mono-font:
    ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono",
    Consolas, monospace;
  --theme-content-width: 820px;
  /* 正文默认行高 1.68：与 core-css.ts 的 --theme-editor-line-height fallback 同值，
     改一处必同步另一处（裸用与主题注入两种路径下的段距比必须一致）。 */
  --theme-editor-line-height: 1.68;
  --cm-transition-fast: 120ms cubic-bezier(0.22, 1, 0.36, 1);
  --cm-transition-base: 200ms cubic-bezier(0.22, 1, 0.36, 1);
  --cm-transition-enter: 280ms cubic-bezier(0.22, 1, 0.36, 1);
}
`;

/**
 * 炭焙（深色出厂默认）：数值逐条对齐 `DESIGN.md` §3.1 / §3.3 定版表。
 * 注意 `--theme-primary`（文本/焦点可读）与 `--theme-primary-fill`（白字实心按钮）
 * 必须分离，深色下亮色强调不能直接当按钮填充（白字对比度不足）。
 */
const CHARCOAL_DARK_THEME_CSS = `
:root {
  color-scheme: dark;
  --theme-bg: #191715;
  --theme-surface: #191715;
  --theme-chrome: #131210;
  --theme-chrome-soft: var(--theme-surface);
  --theme-bg-muted: #201d1a;
  --theme-card-bg: rgba(34, 31, 28, 0.76);
  --theme-title: #f4efe6;
  --theme-text: #dcd6cc;
  --theme-muted: #a69e94;
  --theme-control-text: #c2bbb0;
  --theme-control-subtle: #8e867c;
  --theme-disabled: #565048;
  --theme-hairline: rgba(244, 239, 230, 0.075);
  --theme-hairline-soft: rgba(244, 239, 230, 0.045);
  --theme-border: rgba(244, 239, 230, 0.09);
  --theme-border-strong: rgba(244, 239, 230, 0.16);
  --theme-primary: #d4657a;
  --theme-primary-fill: #b84b60;
  --theme-primary-soft: rgba(212, 101, 122, 0.14);
  --theme-primary-selected: rgba(212, 101, 122, 0.28);
  --theme-control-hover: rgba(244, 239, 230, 0.055);
  --theme-control-active: rgba(244, 239, 230, 0.09);
  --theme-danger-text: #f07178;
  --theme-danger-bg: rgba(240, 113, 120, 0.14);
  --theme-info: #6ba4c9;
  --theme-info-bg: rgba(107, 164, 201, 0.11);
  --theme-tip: #6bb88c;
  --theme-tip-bg: rgba(107, 184, 140, 0.11);
  --theme-important: #d4657a;
  --theme-important-bg: rgba(212, 101, 122, 0.1);
  --theme-warning: #d9a05b;
  --theme-warning-bg: rgba(217, 160, 91, 0.11);
  --theme-code: #dcd6cc;
  --theme-code-bg: #201d1a;
  --theme-code-head: #26221e;
  --theme-code-border: rgba(244, 239, 230, 0.075);
  --theme-code-gutter-bg: #1b1815;
  --theme-code-gutter-text: #989086;
  --theme-code-keyword: #d4657a;
  --theme-code-string: #9dba7c;
  --theme-code-comment: #989086;
  --theme-code-number: #d9a05b;
  --theme-code-tag: #7dabbf;
  --theme-code-attribute: #c9a0dc;
  --theme-code-variable: #d4657a;
  --theme-inline-code-bg: rgba(212, 101, 122, 0.1);
  --theme-heading-accent: #d4657a;
  --theme-strong-accent: #f4efe6;
  --theme-em-accent: #c9a0dc;
  --theme-del-accent: #f07178;
  --theme-code-accent: #9dba7c;
  --theme-marker-dim: #8e867c;
  --theme-mark: rgba(255, 205, 80, 0.26);
  --theme-shadow: 0 1px 2px rgba(0, 0, 0, 0.35), 0 14px 34px -24px rgba(0, 0, 0, 0.65), 0 70px 130px -60px rgba(0, 0, 0, 0.7);
  /* 浮层轻磨砂令牌（DESIGN.md §3.3 深色契约）：无 4 层白色反光倒角，只有轻模糊 + 轻投影 */
  --theme-glass-blur: blur(18px) saturate(160%);
  --theme-glass-surface: rgba(36, 33, 30, 0.88);
  --theme-glass-outer: rgba(244, 239, 230, 0.1);
  --theme-glass-shadow: 0 16px 40px -10px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.3);
  --theme-font:
    "LXGW WenKai", "LXGW WenKai Screen", "LXGW WenKai GB",
    -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB",
    "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
  --theme-mono-font:
    ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Code", "JetBrains Mono",
    Consolas, monospace;
  --theme-content-width: 820px;
  /* 正文默认行高 1.68（与宣纸同值，见上方 PAPER_LIGHT_THEME_CSS 的同名注释）。 */
  --theme-editor-line-height: 1.68;
  --cm-transition-fast: 120ms cubic-bezier(0.22, 1, 0.36, 1);
  --cm-transition-base: 200ms cubic-bezier(0.22, 1, 0.36, 1);
  --cm-transition-enter: 280ms cubic-bezier(0.22, 1, 0.36, 1);
}
`;
