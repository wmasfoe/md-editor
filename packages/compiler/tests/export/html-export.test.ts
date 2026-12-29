import { describe, expect, it } from "vitest";
import { exportDocumentHtml, renderFragmentHtml } from "../../src/export/html-export.ts";

describe("html-export", () => {
  it("renders fragment html for clipboard copy", () => {
    const md = "# Title\n\nHello **world**!";
    const html = renderFragmentHtml(md);
    expect(html).toContain("<h1");
    expect(html).toContain("Title</h1>");
    expect(html).toContain("<strong>world</strong>");
    // 不应包含完整的 doctype 和 html 头
    expect(html).not.toContain("<!doctype html>");
  });

  it("exports both standalone and linked html simultaneously", async () => {
    const md = "# My Document\n\n![Logo](./assets/logo.png)\n\n![Web](https://example.com/pic.png)";
    const result = await exportDocumentHtml(md, {
      resolveImageDataUrl: async (src) => {
        if (src === "./assets/logo.png") {
          return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
        }
        return null;
      },
    });

    expect(result.title).toBe("My Document");

    // standalone 应包含 base64 内联
    expect(result.standaloneHtml).toContain('src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="');
    expect(result.standaloneHtml).toContain("<!doctype html>");
    // standalone 不应替换网络图片
    expect(result.standaloneHtml).toContain('src="https://example.com/pic.png"');

    // linked 应保留原始相对路径
    expect(result.linkedHtml).toContain('src="./assets/logo.png"');
    expect(result.linkedHtml).toContain('src="https://example.com/pic.png"');
    expect(result.linkedHtml).toContain("<!doctype html>");
  });

  it("injects custom printPageCss into @media print", async () => {
    const md = "# Printable Note";
    const result = await exportDocumentHtml(md, {
      printPageCss: "@page { size: Letter portrait; }",
    });

    expect(result.standaloneHtml).toContain("@media print { @page { size: Letter portrait; } }");
    expect(result.linkedHtml).toContain("@media print { @page { size: Letter portrait; } }");
  });

  it("inlines mermaid diagrams as vector SVG when renderer provided", async () => {
    const md = "# Chart\n\n```mermaid\ngraph TD;\nA-->B;\n```";
    const result = await exportDocumentHtml(md, {
      renderMermaidSvg: async (code) => {
        expect(code).toContain("graph TD");
        return { svg: '<svg id="test-mermaid"><rect width="100" height="50"/></svg>' };
      },
    });

    expect(result.standaloneHtml).toContain('<div class="cm-md-mermaid-container">');
    expect(result.standaloneHtml).toContain('<svg id="test-mermaid">');
    expect(result.linkedHtml).toContain('<div class="cm-md-mermaid-container">');
    expect(result.linkedHtml).toContain('<svg id="test-mermaid">');
  });

  it("lets exported mermaid SVGs keep natural dimensions and fit narrow containers", async () => {
    const result = await exportDocumentHtml("# Chart\n\n```mermaid\ngraph TD\nA-->B\n```", {
      renderMermaidSvg: async () => ({
        svg: '<svg width="100%" viewBox="0 0 632 174" style="max-width: 632px"></svg>',
      }),
    });

    // 容器内层占满可用宽度，修复 width="100%" 无包含块时退化成 300px
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-svg\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0/s,
    );
    // 不强制 SVG width:100%：Mermaid 靠 inline max-width 取自然宽，固定尺寸 SVG 保持固有尺寸
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-svg svg\s*\{[^}]*max-width:\s*100%[^}]*height:\s*auto/s,
    );
    expect(result.standaloneHtml).not.toMatch(
      /\.cm-md-mermaid-svg svg\s*\{[^}]*[;{]\s*width:\s*100%/s,
    );
  });

  it("prints readable dark paper with backgrounds disabled while scoping overrides to dark exports", async () => {
    const dark = await exportDocumentHtml("# Print\n\nBody", {
      isDark: true,
      customCss: ":root { --theme-bg: #191715; --theme-text: #dcd6cc; --theme-surface: #191715; }",
    });
    const light = await exportDocumentHtml("# Print\n\nBody", {
      isDark: false,
      customCss: ":root { --theme-bg: #faf8f4; --theme-text: #34302b; --theme-surface: #faf8f4; }",
    });

    expect(dark.standaloneHtml).toContain('<html lang="en" data-export-color-scheme="dark">');
    expect(light.standaloneHtml).toContain('<html lang="en" data-export-color-scheme="light">');
    // 仅深色导出注入 @page 背景与强制打印色彩；浅色保留浏览器“背景图形”开关
    expect(dark.standaloneHtml).toContain(
      "@media print { @page { background: var(--theme-bg, #191715); } }",
    );
    expect(light.standaloneHtml).not.toContain("@page { background:");
    expect(dark.standaloneHtml).toMatch(
      /@media print\s*\{[\s\S]*html\[data-export-color-scheme="dark"\]\s*\{[^}]*print-color-adjust:\s*exact/s,
    );
    // 全局打印色彩规则只挂在深色导出属性下，不能无条件作用于 body *
    expect(dark.standaloneHtml).not.toMatch(/@media print\s*\{?\s*html, body, body \*\s*\{/s);
    // 屏幕规则保持主题变量驱动，不被打印兜底覆盖
    expect(dark.standaloneHtml).toContain("body {\n  background-color: var(--theme-bg, #ffffff);");
  });

  it("scopes exported typography and print code fonts away from mermaid foreignObject labels", async () => {
    const result = await exportDocumentHtml("# Fonts\n\n```mermaid\ngraph TD\nA-->B\n```", {
      proseFontFamily: '"Test Serif", serif',
      codeFontFamily: '"Test Mono", monospace',
      fontSize: 17,
    });

    // 防止 17px / 主题字体覆盖 Mermaid 按 16px 测量好的 foreignObject 宽度，裁切中文末字
    expect(result.standaloneHtml).toContain(
      "p:not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *)",
    );
    expect(result.standaloneHtml).toContain(
      "div:not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *)",
    );
    expect(result.standaloneHtml).not.toMatch(/\n\s*div \{ font-size:/);
    // 打印等宽字体同样排除图表内部，避免屏幕/打印 code 标签字体不一致导致溢出
    expect(result.standaloneHtml).toContain(
      ":is(code, pre, pre code, .cm-md-inline-code):not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *)",
    );
    // 图表容器内还原基础 HTML/代码标签样式，避免导出正文规则撑宽/撑高 foreignObject
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-container foreignObject :is\(h1, h2, h3, h4, h5, h6\)\s*\{[^}]*font-size:\s*inherit/s,
    );
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-container foreignObject :is\(code, pre, kbd, samp\)\s*\{[^}]*font-family:\s*ui-monospace[^}]*padding:\s*0/s,
    );
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-container foreignObject pre code\s*\{\s*display:\s*inline/s,
    );
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-container foreignObject table\s*\{[^}]*border-collapse:\s*collapse[^}]*border-spacing:\s*0/s,
    );
    expect(result.standaloneHtml).toMatch(
      /\.cm-md-mermaid-container foreignObject img\s*\{[^}]*display:\s*block[^}]*vertical-align:\s*middle/s,
    );
  });

  it("injects prose and code fonts and font sizes into document", async () => {
    const md = "# Font Document\n\nText here.";
    const result = await exportDocumentHtml(md, {
      proseFontFamily: '"LXGW WenKai", sans-serif',
      codeFontFamily: '"JetBrains Mono", monospace',
      fontSize: 18,
      customCss: ':root { --theme-font: "Default Theme Font"; }',
    });

    expect(result.standaloneHtml).toContain('--theme-font: "LXGW WenKai", sans-serif !important;');
    expect(result.standaloneHtml).toContain(
      '--theme-mono-font: "JetBrains Mono", monospace !important;',
    );
    expect(result.standaloneHtml).toContain("--theme-editor-font-size: 18px !important;");
    expect(result.standaloneHtml).toContain("font-family: var(--theme-font) !important;");

    // Ensure user font is cascaded AFTER customCss
    const themeFontPos = result.standaloneHtml.indexOf('"Default Theme Font"');
    const userFontPos = result.standaloneHtml.indexOf('"LXGW WenKai"');
    expect(themeFontPos).toBeGreaterThan(-1);
    expect(userFontPos).toBeGreaterThan(themeFontPos);
  });

  it("leaves existing footnote syntax uncompiled and unrenumbered in exported HTML", async () => {
    const md = "First [^note] and second [^note].\n\n[^note]: Literal **body**";
    const fragment = renderFragmentHtml(md);
    const exported = await exportDocumentHtml(md);

    expect(fragment).toContain("[^note]");
    expect(fragment).toContain("[^note]: Literal <strong>body</strong>");
    expect(fragment).not.toContain("footnote-preview");
    expect(exported.standaloneHtml).toContain("[^note]");
    expect(exported.linkedHtml).toContain("[^note]");
  });
});
