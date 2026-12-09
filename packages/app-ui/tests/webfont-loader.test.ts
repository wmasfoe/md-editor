/**
 * @fileoverview WebFont 按需加载器的「字体设置」入口守护单测。
 *
 * 回归的病根：内置主题里只有 `paper-light` / `charcoal-dark` 的正文栈声明了霞鹜文楷，
 * 其余主题（`night-dark` 等）根本没有这个字体名。用户手选正文字体走的是
 * `--theme-font` 变量注入（`resolveProseFontStack`），主题 CSS 扫描路径永远看不到它，
 * 结果字体静默回退到苹方。所以字体设置落 DOM 时必须再扫一遍解析后的栈。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  builtInThemeCss,
  ensureWebFontsForCss,
  ensureWebFontsForFontStacks,
  resetWebFontCacheForTesting,
  resolveCodeFontStack,
  resolveProseFontStack,
  setThemeStyleText,
} from "../src/themes";

interface FakeStyleElement {
  id: string;
  textContent: string;
  tagName: string;
}

const WEBFONT_STYLE_ID = "md-editor-webfonts";
const WENKAI_KEY = "LXGW WenKai";
const MONO_KEY = "JetBrains Mono";

/** 统计 @font-face 规则出现次数（用于锁死"不重复注入"） */
const countRule = (text: string, fontName: string) =>
  text.split(`font-family: "${fontName}"`).length - 1;

describe("ensureWebFontsForFontStacks (字体设置落 DOM 路径)", () => {
  let createdStyles: FakeStyleElement[] = [];

  beforeEach(() => {
    resetWebFontCacheForTesting();
    createdStyles = [];
    const mockDocument = {
      getElementById: (id: string) => createdStyles.find((style) => style.id === id) ?? null,
      createElement: (tagName: string) => {
        const element = { id: "", textContent: "", tagName };
        return element;
      },
      head: {
        append: (element: FakeStyleElement) => {
          createdStyles.push(element);
        },
      },
    };
    vi.stubGlobal("document", mockDocument);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const webfontStyles = () => createdStyles.filter((style) => style.id === WEBFONT_STYLE_ID);

  it("旧主题（night-dark）未声明霞鹜文楷时，用户手选的正文栈仍会挂载其 @font-face", () => {
    const themeCss = builtInThemeCss("night-dark");
    // 前提断言：night-dark 确实不声明该字体，复现「主题路径扫不到」的条件。
    expect(themeCss).not.toContain(WENKAI_KEY);

    // 1) 激活 night-dark：主题路径只会挂上它自己声明的等宽字体，碰不到该正文字体。
    setThemeStyleText(themeCss);
    expect(webfontStyles()[0]?.textContent ?? "").not.toContain(WENKAI_KEY);

    // 2) 用户在设置里选中该正文字体：解析后的栈落 DOM，必须由字体设置路径补挂。
    ensureWebFontsForFontStacks([resolveProseFontStack("lxgw-wenkai")]);

    const styles = webfontStyles();
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toContain("@font-face");
    expect(styles[0]?.textContent).toContain(WENKAI_KEY);
    expect(countRule(styles[0]?.textContent ?? "", WENKAI_KEY)).toBe(1);
  });

  it("正文与代码字体同时落 DOM 时各自挂载，且共用一个 <style> 容器", () => {
    ensureWebFontsForFontStacks([
      resolveProseFontStack("lxgw-wenkai"),
      resolveCodeFontStack("jetbrains-mono"),
    ]);

    const styles = webfontStyles();
    expect(styles).toHaveLength(1);
    const text = styles[0]?.textContent ?? "";
    expect(countRule(text, WENKAI_KEY)).toBe(1);
    expect(countRule(text, MONO_KEY)).toBe(1);
  });

  it("字体设置为「跟随主题默认」（空串）时不额外注入任何字体", () => {
    ensureWebFontsForFontStacks([resolveProseFontStack(""), resolveCodeFontStack("")]);
    ensureWebFontsForFontStacks(["", null, undefined]);

    expect(webfontStyles()).toHaveLength(0);
    expect(createdStyles).toHaveLength(0);
  });

  it("连续调用两次只注入一份规则（幂等）", () => {
    const stack = resolveProseFontStack("lxgw-wenkai");
    ensureWebFontsForFontStacks([stack]);
    ensureWebFontsForFontStacks([stack]);

    const styles = webfontStyles();
    expect(styles).toHaveLength(1);
    expect(countRule(styles[0]?.textContent ?? "", WENKAI_KEY)).toBe(1);
  });

  it("与主题切换路径不冲突：主题已声明的字体不会被重复挂载", () => {
    // paper-light 的正文栈本身写了霞鹜文楷，主题路径会先挂一次。
    ensureWebFontsForCss(builtInThemeCss("paper-light"));
    const beforeText = webfontStyles()[0]?.textContent ?? "";
    expect(countRule(beforeText, WENKAI_KEY)).toBe(1);

    ensureWebFontsForFontStacks([resolveProseFontStack("lxgw-wenkai")]);

    const styles = webfontStyles();
    expect(styles).toHaveLength(1);
    expect(countRule(styles[0]?.textContent ?? "", WENKAI_KEY)).toBe(1);
  });

  it("屏幕阅读版变体（Screen）同样命中注册表里的基础字形规则", () => {
    ensureWebFontsForFontStacks([`"${WENKAI_KEY} Screen"`]);

    const styles = webfontStyles();
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toContain("@font-face");
  });

  it("document 不可用时安全 no-op（SSR / Node 环境）", () => {
    vi.unstubAllGlobals();
    expect(() => ensureWebFontsForFontStacks([resolveProseFontStack("lxgw-wenkai")])).not.toThrow();
  });
});
