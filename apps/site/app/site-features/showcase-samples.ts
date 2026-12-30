/**
 * 从改版前的官网模块恢复的真实编辑器示例文稿。
 * 仅依赖模块内的语言类型，不引用任何会被壳层改版删除的共享文件。
 */

import type { SiteFeaturesUiLocale } from "./copy";

export type ShowcaseIconKey = "document" | "pen" | "component";

export interface ShowcaseSample {
  readonly id: string;
  readonly filenameZh: string;
  readonly filenameEn: string;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly iconKey: ShowcaseIconKey;
  readonly markdownZh: string;
  readonly markdownEn: string;
}

export function getSampleFilename(sample: ShowcaseSample, locale: SiteFeaturesUiLocale): string {
  return locale === "zh" ? sample.filenameZh : sample.filenameEn;
}

export function getSampleTitle(sample: ShowcaseSample, locale: SiteFeaturesUiLocale): string {
  return locale === "zh" ? sample.titleZh : sample.titleEn;
}

export function getSampleMarkdown(sample: ShowcaseSample, locale: SiteFeaturesUiLocale): string {
  return locale === "zh" ? sample.markdownZh : sample.markdownEn;
}

export const SHOWCASE_SAMPLES: readonly ShowcaseSample[] = Object.freeze([
  {
    id: "focus",
    filenameZh: "专注写作.md",
    filenameEn: "focus-writing.md",
    titleZh: "专注写作",
    titleEn: "Focus Writing",
    iconKey: "document",
    markdownZh: [
      "# 桌上的清晨",
      "",
      "> 窗外刚亮，纸还带着一点凉。",
      "",
      "把窗推开一点，风先进来，字再慢慢落下。桌面只留一扇窗，光标停在第一行，其余的都先放下。",
      "",
      "### 今天先写三件小事",
      "",
      "- **先写一句真的**：不必漂亮，只要准确",
      "- **再删多余的字**：让每一句都站得住",
      "- **最后读一遍**：把标点放回该在的位置",
      "",
      "试着点击此处，直接敲入你的文字，感受落笔生辉的质感...",
    ].join("\n"),
    markdownEn: [
      "# Morning on the Desk",
      "",
      "> The window is just bright, and the paper still holds a little cool.",
      "",
      "Open the window a little and let the air in before the words settle. One window, warm paper, cursor on the first line. Everything else can wait.",
      "",
      "### Three small things for today",
      "",
      "- **Write one true sentence**: it need not be pretty, only exact",
      "- **Cut what does not help**: let every line stand on its own",
      "- **Read it once more**: put the punctuation back where it belongs",
      "",
      "Click anywhere here to type, edit, or craft your next thought...",
    ].join("\n"),
  },
  {
    id: "craft",
    filenameZh: "纸墨相生.md",
    filenameEn: "paper-and-ink.md",
    titleZh: "纸墨相生",
    titleEn: "Paper & Ink",
    iconKey: "pen",
    markdownZh: [
      "# 纸墨相生，心手相应",
      "",
      "> 笔墨本无言，落纸便成韵。",
      "",
      "从古朴的活字印刷到屏幕上的光影排版，文字的载体在变，但人对**典雅编排**的向往从未改变。",
      "",
      "```ts",
      "interface WritingCanvas {",
      "  readonly paper: 'stone-warm'; // 宣纸暖调底色",
      "  readonly ink: 'deep-charcoal'; // 纯正墨色",
      "  readonly fidelity: 1.0;        // 源码无损保真",
      "}",
      "```",
      "",
      "每一处引用段落、每一行代码片段、每一个字斟句酌的标点，都在这方寸画布之间自成节奏。",
    ].join("\n"),
    markdownEn: [
      "# Harmony of Ink and Canvas",
      "",
      "> Words hold no voice until written; upon the page, they find their cadence.",
      "",
      "From traditional movable type to modern digital typography, medium evolves, but our reverence for **typographic elegance** endures.",
      "",
      "```ts",
      "interface WritingCanvas {",
      "  readonly paper: 'stone-warm'; // Warm paper undertone",
      "  readonly ink: 'deep-charcoal'; // Deep rich charcoal text",
      "  readonly fidelity: 1.0;        // 100% lossless source",
      "}",
      "```",
      "",
      "Every blockquote, every code block, and every carefully weighed word breathes with balanced visual rhythm.",
    ].join("\n"),
  },
]);

/** MDX 展区专用样例：同一篇文档在排版与源码之间切换 */
export const MDX_SHOWCASE_SAMPLE: ShowcaseSample = Object.freeze({
  id: "architecture",
  filenameZh: "架构手记.mdx",
  filenameEn: "architecture.mdx",
  titleZh: "架构手记",
  titleEn: "Architecture Notes",
  iconKey: "component",
  markdownZh: [
    "# 架构手记",
    "",
    "在同一篇 Markdown 文稿里直接写入可交互组件，无需跳出当前书写流，也不用额外维护分离的模板文件。",
    "",
    '<Callout type="info" title="写在文中">',
    "正文、标题与组件都以纯文本形式留在磁盘里，切回源码时标签与属性依然完整可还原，换任何工具都能直接阅读。",
    "</Callout>",
    "",
    "标题、列表、引用与 MDX 组件始终共享同一张纸面，随手改一段文案或调一个属性，排版与源码立即同步更新。",
    "",
    "- **所见即所得**：组件以真实纸墨排版直接呈现在正文里，阅读与编辑不再割裂",
    "- **源码保真**：切回源码时所有标签、属性与缩进都完整保留，不引入任何私有格式",
  ].join("\n"),
  markdownEn: [
    "# Architecture Notes",
    "",
    "Write interactive components in the same Markdown file without leaving your writing flow.",
    "",
    '<Callout type="info" title="Write in place">',
    "Documents and components stay on disk as plain text, so every tag and prop stays recoverable.",
    "</Callout>",
    "",
    "Headings, lists, quotes, and MDX components share one quiet sheet and stay synced as you edit.",
    "",
    "- **WYSIWYG**: Components render directly on the paper alongside prose with zero mode friction",
    "- **Source fidelity**: Switch back anytime and every tag, prop, and line break remains intact",
  ].join("\n"),
});

const FOCUS_DETAIL_ZH = [
  "# 专注写作",
  "",
  "> 一次只写一段。",
  "",
  "只留下正在编辑的段落，其余文字向后退一点。",
  "",
  "关掉无关的窗口，把注意力留给眼前这一句。",
  "",
  "写累了就停一下，再继续。",
].join("\n");

const FOCUS_DETAIL_EN = [
  "# Focus Writing",
  "",
  "> One paragraph at a time.",
  "",
  "Only the paragraph you are editing stays in full ink. Everything else steps back.",
  "",
  "Close the extra windows and give the sentence in front of you your attention.",
  "",
  "Pause when you need to, then keep going.",
].join("\n");

/** 专注细节展示专用的小文稿：多块内容便于呈现专注模式的明暗对比 */
export const FOCUS_DETAIL_SAMPLE: ShowcaseSample = Object.freeze({
  id: "focus-detail",
  filenameZh: "专注小练.md",
  filenameEn: "focus-drill.md",
  titleZh: "专注写作",
  titleEn: "Focus Writing",
  iconKey: "document",
  markdownZh: FOCUS_DETAIL_ZH,
  markdownEn: FOCUS_DETAIL_EN,
});
