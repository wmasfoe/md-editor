/**
 * @fileoverview uTools 端主题排版覆盖的字体值 + 刷新时机守护。
 *
 * 两件事：
 * 1. 字体设置存的是**选项 id**（如 `lxgw-wenkai`），必须解析成完整字体栈再交给
 *    `compileThemeCss`；裸 id 会变成 `--theme-font: lxgw-wenkai` 这种非法字体族值，
 *    被 `body { font-family: var(--theme-font) }` 消费后整站掉回浏览器默认字体。
 *    空选择必须传 `undefined`（不能是空串），否则会把主题自带的 `--theme-font` 覆盖成空值。
 * 2. 字体/字号字段必须在 applyTheme effect 的依赖里，否则改字体只在主题或明暗切换后才生效。
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODE_FONT_OPTIONS, PROSE_FONT_OPTIONS } from "@md-editor/app-ui";
import { resolveUtoolsTypographyOverrides } from "../../src/utools/use-utools-theme-settings.ts";

const source = readFileSync(
  new URL("../../src/utools/use-utools-theme-settings.ts", import.meta.url),
  "utf8",
);

const lxgwStack = PROSE_FONT_OPTIONS.find((opt) => opt.id === "lxgw-wenkai")?.stack;
const jetbrainsStack = CODE_FONT_OPTIONS.find((opt) => opt.id === "jetbrains-mono")?.stack;

describe("uTools theme typography · 字体 id 必须解析成字体栈", () => {
  it("选中霞鹜文楷时产出完整字体栈，而不是裸 id", () => {
    expect(lxgwStack).toBeTruthy();
    const overrides = resolveUtoolsTypographyOverrides({
      proseFontFamily: "lxgw-wenkai",
      codeFontFamily: "",
      fontSize: 15,
    });

    expect(overrides.proseFontFamily).toBe(lxgwStack);
    expect(overrides.proseFontFamily).not.toBe("lxgw-wenkai");
    // 完整栈一定带回落字体（逗号分隔），裸 id 不会出现逗号。
    expect(overrides.proseFontFamily).toContain(",");
  });

  it("代码字体同样解析成字体栈", () => {
    expect(jetbrainsStack).toBeTruthy();
    const overrides = resolveUtoolsTypographyOverrides({
      proseFontFamily: "",
      codeFontFamily: "jetbrains-mono",
      fontSize: 15,
    });

    expect(overrides.codeFontFamily).toBe(jetbrainsStack);
    expect(overrides.codeFontFamily).not.toBe("jetbrains-mono");
  });

  it("跟随主题默认（空选择）时不覆盖变量：undefined 而不是空串", () => {
    const overrides = resolveUtoolsTypographyOverrides({
      proseFontFamily: "",
      codeFontFamily: "",
      fontSize: 0,
    });

    expect(overrides.proseFontFamily).toBeUndefined();
    expect(overrides.codeFontFamily).toBeUndefined();
    expect(overrides.fontSize).toBeUndefined();
  });
});

describe("uTools theme typography · 接线守护", () => {
  it("applyTheme 走统一的字体栈解析入口", () => {
    expect(source).toContain(
      "typographyOverrides: resolveUtoolsTypographyOverrides(settingsRef.current),",
    );
    // 裸 id 直接透传的旧写法必须消失。
    expect(source).not.toContain("proseFontFamily: settingsRef.current.proseFontFamily");
    expect(source).not.toContain("codeFontFamily: settingsRef.current.codeFontFamily");
  });

  it("字体与字号字段在 applyTheme effect 的依赖里", () => {
    expect(source).toContain("settings.proseFontFamily,");
    expect(source).toContain("settings.codeFontFamily,");
    expect(source).toContain("settings.fontSize,");
    // 旧依赖数组（只有主题/明暗）必须消失。
    expect(source).not.toContain(
      "}, [applyTheme, settings.theme, settings.lightTheme, settings.darkTheme]);",
    );
  });
});
