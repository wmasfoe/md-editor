/**
 * @fileoverview web 端主题排版覆盖的字体值守护。
 *
 * 回归的病根：字体设置存的是**选项 id**（如 `lxgw-wenkai`），直接塞进 `compileThemeCss` 的
 * `typographyOverrides.proseFontFamily` 会在 `:root` 生成 `--theme-font: lxgw-wenkai` 这种
 * 非法字体族值，被 `body { font-family: var(--theme-font) }` 消费后整站掉回浏览器默认字体。
 * 这里直接断言交给 `compileThemeCss` 的实参：命中预设就传完整字体栈，空选择传 `undefined`
 * （不能传空串，否则会把主题自带的 `--theme-font` 覆盖成空值）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AppUiModule from "@md-editor/app-ui";
import type { CompileThemeCssOptions } from "@md-editor/app-ui";

const captured = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock("@md-editor/app-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof AppUiModule>()),
  compileThemeCss: (options: unknown) => {
    captured.calls.push(options);
    return "/* compiled theme */";
  },
  setThemeStyleText: () => {},
}));

import { CODE_FONT_OPTIONS, PROSE_FONT_OPTIONS } from "@md-editor/app-ui";
import { applyDesktopTheme } from "../../src/lib/theme-manager.ts";
import { DEFAULT_WEB_SETTINGS, type WebSettings } from "../../src/lib/web-settings.ts";

const lxgwStack = PROSE_FONT_OPTIONS.find((opt) => opt.id === "lxgw-wenkai")?.stack;
const jetbrainsStack = CODE_FONT_OPTIONS.find((opt) => opt.id === "jetbrains-mono")?.stack;

function lastCompileOptions(): CompileThemeCssOptions {
  return captured.calls[captured.calls.length - 1] as CompileThemeCssOptions;
}

function applyWith(overrides: Partial<WebSettings>): void {
  applyDesktopTheme({ ...DEFAULT_WEB_SETTINGS, theme: "light", ...overrides });
}

describe("web theme typography · 字体 id 必须解析成字体栈", () => {
  beforeEach(() => {
    captured.calls.length = 0;
    vi.stubGlobal("document", {
      documentElement: { dataset: {}, classList: { add() {}, remove() {} } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("选中霞鹜文楷时传入完整字体栈，而不是裸 id", () => {
    applyWith({ proseFontFamily: "lxgw-wenkai" });

    const typography = lastCompileOptions().typographyOverrides;
    expect(lxgwStack).toBeTruthy();
    expect(typography?.proseFontFamily).toBe(lxgwStack);
    expect(typography?.proseFontFamily).not.toBe("lxgw-wenkai");
    // 完整栈一定带回落字体（逗号分隔），裸 id 不会出现逗号。
    expect(typography?.proseFontFamily).toContain(",");
  });

  it("代码字体同样解析成字体栈", () => {
    applyWith({ codeFontFamily: "jetbrains-mono" });

    const typography = lastCompileOptions().typographyOverrides;
    expect(jetbrainsStack).toBeTruthy();
    expect(typography?.codeFontFamily).toBe(jetbrainsStack);
    expect(typography?.codeFontFamily).not.toBe("jetbrains-mono");
  });

  it("跟随主题默认（空选择）时不覆盖变量：传 undefined 而不是空串", () => {
    applyWith({ proseFontFamily: "", codeFontFamily: "" });

    const typography = lastCompileOptions().typographyOverrides;
    expect(typography?.proseFontFamily).toBeUndefined();
    expect(typography?.codeFontFamily).toBeUndefined();
  });
});
