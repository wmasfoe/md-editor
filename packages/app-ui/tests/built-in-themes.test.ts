import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILT_IN_DARK_THEME_OPTIONS,
  BUILT_IN_LIGHT_THEME_OPTIONS,
  builtInThemeCss,
  setThemeStyleText,
  type BuiltInThemeId,
} from "../src/themes/built-in-themes";

const ALL_BUILT_IN_THEME_IDS: readonly BuiltInThemeId[] = [
  "paper-light",
  "kami-light",
  "github-light",
  "gothic-light",
  "charcoal-dark",
  "kami-dark",
  "night-dark",
];

const REQUIRED_THEME_TOKENS: readonly string[] = [
  "--theme-bg",
  "--theme-surface",
  "--theme-chrome",
  "--theme-bg-muted",
  "--theme-card-bg",
  "--theme-text",
  "--theme-title",
  "--theme-muted",
  "--theme-border",
  "--theme-border-strong",
  "--theme-hairline",
  "--theme-hairline-soft",
  "--theme-primary",
  "--theme-primary-fill",
  "--theme-primary-soft",
  "--theme-primary-selected",
  "--theme-danger-text",
  "--theme-danger-bg",
  "--theme-info",
  "--theme-info-bg",
  "--theme-tip",
  "--theme-tip-bg",
  "--theme-important",
  "--theme-important-bg",
  "--theme-warning",
  "--theme-warning-bg",
  "--theme-code",
  "--theme-code-bg",
  "--theme-code-head",
  "--theme-code-border",
  "--theme-inline-code-bg",
  "--theme-glass-blur",
  "--theme-glass-surface",
  "--theme-glass-outer",
  "--theme-glass-shadow",
  "--theme-font",
  "--theme-mono-font",
];

/**
 * 宣纸 / 炭焙的定版数值（DESIGN.md §3.1 / §3.3）。
 * 这两个主题是出厂默认，任何一条漂移都会让「启动默认观感」偏离设计契约，
 * 因此逐条锁死；其他主题不锁具体值，只要求声明同一组令牌。
 */
const PAPER_LIGHT_EXPECTED_TOKENS: readonly (readonly [string, string])[] = [
  ["--theme-bg", "#faf8f4"],
  ["--theme-surface", "#faf8f4"],
  ["--theme-chrome", "#f1eee7"],
  ["--theme-bg-muted", "#f3efe8"],
  ["--theme-card-bg", "rgba(255, 254, 251, 0.76)"],
  ["--theme-title", "#181614"],
  ["--theme-text", "#34302b"],
  ["--theme-muted", "#686158"],
  ["--theme-control-text", "#4a453e"],
  ["--theme-control-subtle", "#716a61"],
  ["--theme-disabled", "#b5afa6"],
  ["--theme-hairline", "rgba(34, 29, 24, 0.065)"],
  ["--theme-hairline-soft", "rgba(34, 29, 24, 0.045)"],
  ["--theme-border", "rgba(34, 29, 24, 0.08)"],
  ["--theme-border-strong", "rgba(34, 29, 24, 0.14)"],
  ["--theme-primary", "#9b2c3e"],
  ["--theme-primary-soft", "rgba(155, 44, 62, 0.09)"],
  ["--theme-primary-selected", "rgba(155, 44, 62, 0.18)"],
  ["--theme-control-hover", "rgba(34, 29, 24, 0.045)"],
  ["--theme-control-active", "rgba(34, 29, 24, 0.08)"],
  ["--theme-danger-text", "#b53333"],
  ["--theme-code-bg", "#f3efe8"],
  ["--theme-code-head", "#ece7de"],
  ["--theme-info", "#2e5c7a"],
  ["--theme-tip", "#2f6b4b"],
  ["--theme-warning", "#9c631c"],
];

const CHARCOAL_DARK_EXPECTED_TOKENS: readonly (readonly [string, string])[] = [
  ["--theme-bg", "#191715"],
  ["--theme-surface", "#191715"],
  ["--theme-chrome", "#131210"],
  ["--theme-bg-muted", "#201d1a"],
  ["--theme-card-bg", "rgba(34, 31, 28, 0.76)"],
  ["--theme-title", "#f4efe6"],
  ["--theme-text", "#dcd6cc"],
  ["--theme-muted", "#a69e94"],
  ["--theme-control-text", "#c2bbb0"],
  ["--theme-control-subtle", "#8e867c"],
  ["--theme-disabled", "#565048"],
  ["--theme-hairline", "rgba(244, 239, 230, 0.075)"],
  ["--theme-hairline-soft", "rgba(244, 239, 230, 0.045)"],
  ["--theme-border", "rgba(244, 239, 230, 0.09)"],
  ["--theme-border-strong", "rgba(244, 239, 230, 0.16)"],
  ["--theme-primary", "#d4657a"],
  ["--theme-primary-fill", "#b84b60"],
  ["--theme-primary-soft", "rgba(212, 101, 122, 0.14)"],
  ["--theme-primary-selected", "rgba(212, 101, 122, 0.28)"],
  ["--theme-control-hover", "rgba(244, 239, 230, 0.055)"],
  ["--theme-control-active", "rgba(244, 239, 230, 0.09)"],
  ["--theme-danger-text", "#f07178"],
  ["--theme-code-bg", "#201d1a"],
  ["--theme-code-head", "#26221e"],
  ["--theme-info", "#6ba4c9"],
  ["--theme-tip", "#6bb88c"],
  ["--theme-warning", "#d9a05b"],
];

describe("built-in-themes baseline characterization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exports exact light and dark built-in theme options", () => {
    expect(BUILT_IN_LIGHT_THEME_OPTIONS.map((opt) => opt.id)).toEqual([
      "paper-light",
      "kami-light",
      "github-light",
      "gothic-light",
    ]);
    expect(BUILT_IN_DARK_THEME_OPTIONS.map((opt) => opt.id)).toEqual([
      "charcoal-dark",
      "kami-dark",
      "night-dark",
    ]);

    for (const opt of [...BUILT_IN_LIGHT_THEME_OPTIONS, ...BUILT_IN_DARK_THEME_OPTIONS]) {
      expect(opt.id).toBeTruthy();
      expect(opt.label).toBeTruthy();
    }
  });

  it("generates CSS strings satisfying core token contract for all 7 themes", () => {
    for (const id of ALL_BUILT_IN_THEME_IDS) {
      const css = builtInThemeCss(id);
      expect(typeof css).toBe("string");
      expect(css.length).toBeGreaterThan(100);
      expect(css).toContain(":root {");

      for (const token of REQUIRED_THEME_TOKENS) {
        expect(css, `${id} 缺少令牌 ${token}`).toContain(`${token}:`);
      }
    }
  });

  it("keeps paper-light and charcoal-dark on the DESIGN.md pinned values", () => {
    const cases: readonly (readonly [BuiltInThemeId, readonly (readonly [string, string])[]])[] = [
      ["paper-light", PAPER_LIGHT_EXPECTED_TOKENS],
      ["charcoal-dark", CHARCOAL_DARK_EXPECTED_TOKENS],
    ];

    for (const [themeId, expected] of cases) {
      const css = builtInThemeCss(themeId);
      for (const [token, value] of expected) {
        expect(css, `${themeId} 的 ${token} 偏离设计契约`).toContain(`${token}: ${value};`);
      }
    }
  });

  it("ships only the restrained overlay-frost tokens and no fake glass orbs", () => {
    const glassTokens = REQUIRED_THEME_TOKENS.filter((token) => token.startsWith("--theme-glass-"));
    // 只有 4 个真浮层令牌；旧版「液态玻璃圆泡」三件套已彻底下线。
    expect(glassTokens).toEqual([
      "--theme-glass-blur",
      "--theme-glass-surface",
      "--theme-glass-outer",
      "--theme-glass-shadow",
    ]);

    for (const id of ALL_BUILT_IN_THEME_IDS) {
      const css = builtInThemeCss(id);
      expect(css, `${id} 仍然声明了假圆泡令牌`).not.toContain("--theme-glass-orb");
      expect(css).toContain("--theme-glass-blur: blur(18px) saturate(160%);");
      // 浮层底不再用线性渐变的 4 层反光倒角，而是单一的半透明纸面色。
      expect(css).toContain("--theme-glass-surface: rgba(");
    }
  });

  it("sets correct color-scheme in each built-in theme", () => {
    expect(builtInThemeCss("paper-light")).toContain("color-scheme: light;");
    expect(builtInThemeCss("kami-light")).toContain("color-scheme: light;");
    expect(builtInThemeCss("github-light")).toContain("color-scheme: light;");
    expect(builtInThemeCss("gothic-light")).toContain("color-scheme: light;");

    expect(builtInThemeCss("charcoal-dark")).toContain("color-scheme: dark;");
    expect(builtInThemeCss("kami-dark")).toContain("color-scheme: dark;");
    expect(builtInThemeCss("night-dark")).toContain("color-scheme: dark;");
  });

  it("ensures selection background (--theme-primary-selected) has alpha transparency across all built-in themes", () => {
    for (const id of ALL_BUILT_IN_THEME_IDS) {
      const css = builtInThemeCss(id);
      const match = css.match(/--theme-primary-selected:\s*([^;]+);/u);
      expect(match, `${id} should declare --theme-primary-selected`).not.toBeNull();
      const value = match![1].trim();
      // 选区层位于内容层之上（z-index: 1），背景必须包含 alpha 通道（rgba 或 color-mix），禁止使用 100% 不透明色导致选中文本被遮挡
      expect(
        value.startsWith("rgba(") || value.startsWith("color-mix("),
        `${id} selection background must have alpha transparency, received: ${value}`,
      ).toBe(true);
    }
  });

  it("handles undefined document gracefully without throwing (SSR)", () => {
    vi.stubGlobal("document", undefined);
    expect(() => setThemeStyleText(":root { --theme-bg: #fff; }")).not.toThrow();
  });

  it("mounts and updates #md-editor-custom-theme style tag idempotently in DOM", () => {
    const elements = new Map<string, { id: string; textContent: string }>();
    const appendFn = vi.fn((el: { id: string; textContent: string }) => {
      elements.set(el.id, el);
    });

    vi.stubGlobal("document", {
      getElementById: vi.fn((id: string) => elements.get(id) ?? null),
      createElement: vi.fn((tag: string) => ({ id: "", tag, textContent: "" })),
      head: { append: appendFn },
    });

    const sampleCss1 = ":root { --theme-bg: #f7f5f0; }";
    setThemeStyleText(sampleCss1);

    expect(appendFn).toHaveBeenCalledOnce();
    const createdStyle = elements.get("md-editor-custom-theme");
    expect(createdStyle).toBeDefined();
    expect(createdStyle?.textContent).toBe(sampleCss1);

    // 相同内容不重复修改
    setThemeStyleText(sampleCss1);
    expect(appendFn).toHaveBeenCalledOnce();
    expect(createdStyle?.textContent).toBe(sampleCss1);

    // 更新为新内容
    const sampleCss2 = ":root { --theme-bg: #1b1815; }";
    setThemeStyleText(sampleCss2);
    expect(createdStyle?.textContent).toBe(sampleCss2);
  });
});

/**
 * WCAG 2.1 AA 对比度守护（DESIGN.md §3.1）。
 *
 * 背景：宣纸 / 炭焙是出厂默认主题，次级文案（`--theme-muted`、
 * `--theme-control-subtle`、代码注释与行号）在大文档里高频出现。旧版这几个令牌
 * 只有 3:1 左右，肉眼「淡」但其实是不可读的。这里用 WCAG 2.1 定义的相对亮度公式
 * 实算每一条核心前景/背景组合，一旦未来有人把颜色改淡就会直接失败。
 */
interface ContrastColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** WCAG 2.1 AA 对小号正文的最小对比度 */
const AA_MIN_CONTRAST_RATIO = 4.5;

/** 逐条对比度契约：[可读名称, 前景令牌, 背景令牌] */
const AA_CONTRAST_PAIRS: readonly (readonly [string, string, string])[] = [
  ["title / surface", "--theme-title", "--theme-surface"],
  ["text / surface", "--theme-text", "--theme-surface"],
  ["muted / surface", "--theme-muted", "--theme-surface"],
  ["muted / chrome", "--theme-muted", "--theme-chrome"],
  ["control-text / chrome", "--theme-control-text", "--theme-chrome"],
  ["control-subtle / surface", "--theme-control-subtle", "--theme-surface"],
  ["control-subtle / chrome", "--theme-control-subtle", "--theme-chrome"],
  ["control-subtle / card-bg", "--theme-control-subtle", "--theme-card-bg"],
  ["primary / surface", "--theme-primary", "--theme-surface"],
  ["danger-text / surface", "--theme-danger-text", "--theme-surface"],
  ["info / surface", "--theme-info", "--theme-surface"],
  ["tip / surface", "--theme-tip", "--theme-surface"],
  ["warning / surface", "--theme-warning", "--theme-surface"],
  ["code-comment / code-bg", "--theme-code-comment", "--theme-code-bg"],
  ["code-gutter-text / code-bg", "--theme-code-gutter-text", "--theme-code-bg"],
];

function parseCssColor(value: string): ContrastColor {
  const hex = /^#([0-9a-f]{6})$/iu.exec(value.trim());
  if (hex) {
    const int = Number.parseInt(hex[1] ?? "000000", 16);
    return { r: (int >> 16) & 0xff, g: (int >> 8) & 0xff, b: int & 0xff, a: 1 };
  }

  const rgba = /^rgba?\(([^)]+)\)$/u.exec(value.trim());
  if (!rgba) {
    throw new Error(`无法解析的主题颜色值：${value}`);
  }
  const parts = (rgba[1] ?? "").split(",").map((part) => Number.parseFloat(part.trim()));
  return {
    r: parts[0] ?? 0,
    g: parts[1] ?? 0,
    b: parts[2] ?? 0,
    a: parts[3] ?? 1,
  };
}

function readThemeColor(css: string, token: string, depth = 0): ContrastColor {
  const match = new RegExp(`${token}:\\s*([^;]+);`, "u").exec(css);
  const value = match?.[1]?.trim();
  if (!value) {
    throw new Error(`主题缺少令牌 ${token}`);
  }

  // `--theme-primary-fill` 在浅色下写成 `var(--theme-primary)`（永不漂移），
  // 因此先解开一层 var() 引用再解析。
  const indirect = /^var\((--[\w-]+)\)$/u.exec(value);
  if (indirect?.[1]) {
    if (depth > 3) {
      throw new Error(`令牌 ${token} 的 var() 引用环过深`);
    }
    return readThemeColor(css, indirect[1], depth + 1);
  }

  return parseCssColor(value);
}

/** 把半透明前景叠到不透明背景上（用于 `--theme-card-bg` 这类磨砂纸面色） */
function compositeOver(foreground: ContrastColor, background: ContrastColor): ContrastColor {
  const alpha = foreground.a + background.a * (1 - foreground.a);
  if (alpha <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const blend = (fg: number, bg: number) =>
    (fg * foreground.a + bg * background.a * (1 - foreground.a)) / alpha;
  return {
    r: blend(foreground.r, background.r),
    g: blend(foreground.g, background.g),
    b: blend(foreground.b, background.b),
    a: alpha,
  };
}

function flattenOnSurface(css: string, token: string): ContrastColor {
  const raw = readThemeColor(css, token);
  return raw.a >= 1 ? raw : compositeOver(raw, readThemeColor(css, "--theme-surface"));
}

/** sRGB 单通道线性化（WCAG 2.1 相对亮度定义） */
function linearizeChannel(value: number): number {
  const scaled = Math.min(Math.max(value, 0), 255) / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
}

function relativeLuminance(color: ContrastColor): number {
  return (
    0.2126 * linearizeChannel(color.r) +
    0.7152 * linearizeChannel(color.g) +
    0.0722 * linearizeChannel(color.b)
  );
}

function contrastRatio(foreground: ContrastColor, background: ContrastColor): number {
  const lumA = relativeLuminance(foreground);
  const lumB = relativeLuminance(background);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("built-in theme WCAG 2.1 AA contrast", () => {
  for (const themeId of ["paper-light", "charcoal-dark"] as const) {
    it(`${themeId} keeps every readable foreground at or above 4.5:1`, () => {
      const css = builtInThemeCss(themeId);

      for (const [label, foregroundToken, backgroundToken] of AA_CONTRAST_PAIRS) {
        const foreground = flattenOnSurface(css, foregroundToken);
        const background = flattenOnSurface(css, backgroundToken);
        const ratio = contrastRatio(compositeOver(foreground, background), background);
        expect(
          ratio,
          `${themeId} ${label} 对比度 ${ratio.toFixed(2)}:1 < ${AA_MIN_CONTRAST_RATIO}:1`,
        ).toBeGreaterThanOrEqual(AA_MIN_CONTRAST_RATIO);
      }
    });

    it(`${themeId} keeps primary-fill buttons readable with pure white text`, () => {
      const css = builtInThemeCss(themeId);
      const fill = flattenOnSurface(css, "--theme-primary-fill");
      const ratio = contrastRatio({ r: 255, g: 255, b: 255, a: 1 }, fill);
      expect(
        ratio,
        `${themeId} white / primary-fill 对比度 ${ratio.toFixed(2)}:1 < ${AA_MIN_CONTRAST_RATIO}:1`,
      ).toBeGreaterThanOrEqual(AA_MIN_CONTRAST_RATIO);
    });
  }
});
