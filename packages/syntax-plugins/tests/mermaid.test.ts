import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField, syntaxPluginRegistryFacet } from "@md-editor/editor/internals";
import { SyntaxPluginRegistry } from "@md-editor/plugin-sdk/syntax";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "@md-editor/editor/testing";
import {
  mermaidPlugin,
  mermaidMarkdownExtension,
  MERMAID_NODES,
  MERMAID_DARK_THEME_VARIABLES,
  mermaidThemeConfig,
  renderMermaidSvg,
} from "../src/index.ts";

/** WCAG 2.1 相对亮度（测试用，输入 #rrggbb）。 */
function relativeLuminance(hex: string): number {
  const channels = hex
    .replace("#", "")
    .match(/../g)!
    .map((part) => Number.parseInt(part, 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

describe("mermaidPlugin (@md-editor/syntax-plugins)", () => {
  describe("Incremental safety & fallback", () => {
    it("safely falls back to standard CommonMark FencedCode when plugin is absent", () => {
      const doc = "```mermaid\ngraph TD;\nA-->B;\n```";
      const diagnostics = new WysiwygDiagnostics();
      const state = EditorState.create({
        doc,
        extensions: [markdown(), provideWysiwygDiagnostics(diagnostics), markdownRangeIndexField],
      });

      const index = state.field(markdownRangeIndexField);
      // 未加载插件时，不应产生 MermaidBlock 节点
      const mermaidRecords = index.records.filter((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecords).toHaveLength(0);

      // 但标准代码块正常存在
      const codeRecords = index.records.filter((r) => r.kind === "deferred-code");
      expect(codeRecords).toHaveLength(1);
    });
  });

  describe("Mermaid block parsing & range index", () => {
    it("parses ```mermaid fenced block and extracts diagram code", () => {
      const doc = "```mermaid\ngraph TD\n  Client --> Server\n```";
      const diagnostics = new WysiwygDiagnostics();
      const registry = new SyntaxPluginRegistry([mermaidPlugin]);

      const state = EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [mermaidMarkdownExtension] }),
          syntaxPluginRegistryFacet.of(registry),
          provideWysiwygDiagnostics(diagnostics),
          markdownRangeIndexField,
        ],
      });

      const index = state.field(markdownRangeIndexField);
      const mermaidRecord = index.records.find((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecord).toBeDefined();
      expect(mermaidRecord?.metadata?.mermaid).toEqual(
        expect.objectContaining({
          code: "graph TD\n  Client --> Server",
        }),
      );
      const graphicalCodeBlock = mermaidRecord?.metadata?.graphicalCodeBlock as
        Record<string, unknown> | undefined;
      expect(graphicalCodeBlock).toEqual({
        bodyRange: { from: 11, to: 40 },
        openingFenceRange: { from: 0, to: 10 },
        closingFenceRange: { from: 40, to: 43 },
        fenceCharacter: "`",
        fenceLength: 3,
        infoString: "mermaid",
        isClosed: true,
      });
    });

    it("does not treat other languages like ```ts as MermaidBlock", () => {
      const doc = "```ts\nconst x = 1;\n```";
      const registry = new SyntaxPluginRegistry([mermaidPlugin]);

      const state = EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [mermaidMarkdownExtension] }),
          syntaxPluginRegistryFacet.of(registry),
          markdownRangeIndexField,
        ],
      });

      const index = state.field(markdownRangeIndexField);
      const mermaidRecord = index.records.find((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecord).toBeUndefined();

      const codeRecords = index.records.filter((r) => r.kind === "deferred-code");
      expect(codeRecords).toHaveLength(1);
    });

    it("parses ```mermaid nested inside blockquote and strips quote prefix", () => {
      const doc = "> ```mermaid\n> graph TD\n>   A --> B\n> ```";
      const registry = new SyntaxPluginRegistry([mermaidPlugin]);

      const state = EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [mermaidMarkdownExtension] }),
          syntaxPluginRegistryFacet.of(registry),
          markdownRangeIndexField,
        ],
      });

      const index = state.field(markdownRangeIndexField);
      const mermaidRecord = index.records.find((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecord).toBeDefined();
      expect(mermaidRecord?.metadata?.mermaid).toEqual(
        expect.objectContaining({
          code: "graph TD\n  A --> B",
        }),
      );
      expect(mermaidRecord?.metadata?.graphicalCodeBlock).toBeUndefined();

      const quoteRecord = index.records.find((r) => r.nodeName === "Blockquote");
      expect(quoteRecord).toBeDefined();
      expect(quoteRecord?.markerRanges.length).toBe(4);
    });

    it("strips list-item structural indentation for mermaid block per CommonMark 4.5", () => {
      const doc = "- 列表项\n  ```mermaid\n  graph TD\n    A --> B\n  ```";
      const registry = new SyntaxPluginRegistry([mermaidPlugin]);

      const state = EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [mermaidMarkdownExtension] }),
          syntaxPluginRegistryFacet.of(registry),
          markdownRangeIndexField,
        ],
      });

      const index = state.field(markdownRangeIndexField);
      const mermaidRecord = index.records.find((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecord).toBeDefined();
      // 结构缩进 2 格被剔除，但图表内部相对缩进保留
      expect(mermaidRecord?.metadata?.mermaid).toEqual(
        expect.objectContaining({
          code: "graph TD\n  A --> B",
        }),
      );
      expect(mermaidRecord?.metadata?.graphicalCodeBlock).toBeUndefined();
    });
  });

  describe("WYSIWYG layout decorations", () => {
    it("produces block replace widget when inactive and marker marks when active", () => {
      const doc = "```mermaid\ngraph TD\n  A --> B\n```";
      const registry = new SyntaxPluginRegistry([mermaidPlugin]);
      const state = EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [mermaidMarkdownExtension] }),
          syntaxPluginRegistryFacet.of(registry),
          markdownRangeIndexField,
        ],
      });

      const index = state.field(markdownRangeIndexField);
      const mermaidRecord = index.records.find((r) => r.nodeName === MERMAID_NODES.MermaidBlock);
      expect(mermaidRecord).toBeDefined();

      // 非激活态：整块替换为图表 Widget
      const inactiveDecos = registry.buildDecorations(mermaidRecord!, state, {
        active: false,
        selected: false,
      });
      expect(inactiveDecos).toHaveLength(1);
      expect(inactiveDecos[0].from).toBe(mermaidRecord!.fullRange.from);
      expect(inactiveDecos[0].to).toBe(mermaidRecord!.fullRange.to);

      // 激活态：原位展开源码，高亮首尾 fence
      const activeDecos = registry.buildDecorations(mermaidRecord!, state, {
        active: true,
        selected: false,
      });
      expect(activeDecos).toHaveLength(2); // opening and closing fence marks
    });
  });

  describe("SVG rendering", () => {
    it("handles empty or whitespace gracefully", async () => {
      const result = await renderMermaidSvg("");
      expect(result.svg).toBe("");
    });

    it("isolates syntax errors without throwing unhandled exceptions", async () => {
      const result = await renderMermaidSvg("invalid graph syntax %% %%% broken");
      // 语法错误时应返回 error 说明，不抛出异常
      expect(result.error).toBeDefined();
    });

    it("uses a dark-theme edge label background with >= 4.5:1 contrast", () => {
      const dark = mermaidThemeConfig(true);
      expect(dark.theme).toBe("dark");
      expect(dark.themeVariables?.edgeLabelBackground).toBe(
        MERMAID_DARK_THEME_VARIABLES.edgeLabelBackground,
      );
      expect(mermaidThemeConfig(false)).toEqual({ theme: "default" });

      // Mermaid dark 主题默认连线标签文字 #cccccc；按 WCAG 2.1 计算 sRGB 对比度。
      const lighter = Math.max(
        relativeLuminance("#cccccc"),
        relativeLuminance(dark.themeVariables!.edgeLabelBackground),
      );
      const darker = Math.min(
        relativeLuminance("#cccccc"),
        relativeLuminance(dark.themeVariables!.edgeLabelBackground),
      );
      const contrast = (lighter + 0.05) / (darker + 0.05);
      expect(contrast).toBeGreaterThanOrEqual(4.5);
    });

    it("deduplicates concurrent in-flight requests for the same diagram and theme", async () => {
      const code = "graph TD\n  X --> Y";
      // 并发触发两个相同的渲染请求
      const p1 = renderMermaidSvg(code, false);
      const p2 = renderMermaidSvg(code, false);
      // 应复用同一个进行中的 Promise 实例，彻底避免并发竞争
      expect(p1).toBe(p2);
      const [res1, res2] = await Promise.all([p1, p2]);
      expect(res1).toEqual(res2);
    });
  });
});
