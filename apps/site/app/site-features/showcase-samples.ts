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
      "# 静水流深，字字生香",
      "",
      "> 好的工具如水，润物无声，从不争夺写作者的注意力。",
      "",
      "写作本是一场沉静的对话。在喧嚣的信息洪流之外，总需要有一方沉静的书桌。",
      "当手指敲下按键，文字随墨迹在白纸上徐徐舒展；没有繁杂的浮窗打扰，只有光标在呼吸。",
      "",
      "### 排版之美，随手可得",
      "",
      "- **所见即所得**：双星号与标记符号悄然隐退，一眼即成文章",
      "- **纯文本之魂**：底层依然是纯粹洁净的 CommonMark / GFM 语法",
      "- **纸上呼吸感**：特别调校的行高与字距，让长篇写作不再疲劳",
      "",
      "==试着点击此处，直接敲入你的文字，感受落笔生辉的质感...==",
    ].join("\n"),
    markdownEn: [
      "# The Art of Quiet Writing",
      "",
      "> The finest tools are like water — nourishing your thoughts without competing for attention.",
      "",
      "Writing is an intimate conversation with oneself. Beyond the endless digital chatter, you deserve a quiet sanctuary.",
      "As your fingers touch the keys, words flow effortlessly across the canvas. No cluttered floating menus, only the steady rhythm of your cursor.",
      "",
      "### Typography at Your Fingertips",
      "",
      "- **Seamless WYSIWYG**: Raw asterisks and markers softly recede into pure typography",
      "- **Pure Markdown Soul**: Underneath remains 100% faithful, standard CommonMark / GFM",
      "- **Generous Breath**: Thoughtfully tuned line heights and margins for effortless long-form essays",
      "",
      "==Click anywhere here to type, edit, or craft your next thought...==",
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
    "在同一篇 Markdown 里写入组件，不必离开书写流。",
    "",
    '<Callout type="info" title="写在文中">',
    "文档与组件都留在磁盘上，源码始终可还原。",
    "</Callout>",
    "",
    "标题、列表、引用与 MDX 组件共享同一画布。",
    "",
    "- **所见即所得**：组件以真实排版呈现",
    "- **源码保真**：切回源码时标签完整可还原",
  ].join("\n"),
  markdownEn: [
    "# Architecture Notes",
    "",
    "Write components in the same Markdown file — never leave the flow.",
    "",
    '<Callout type="info" title="Write in place">',
    "Documents and components stay on disk. Source is always recoverable.",
    "</Callout>",
    "",
    "Headings, lists, quotes, and MDX components share one canvas.",
    "",
    "- **WYSIWYG**: Components render as real typography",
    "- **Source fidelity**: Switch back and the tags remain intact",
  ].join("\n"),
});

const FOCUS_DETAIL_ZH = [
  "# 专注写作",
  "",
  "> 一次只写一段。",
  "",
  "只留下正在编辑的段落，其余文字向后退一点。",
  "",
  "- 关掉无关的窗口",
  "- 留下眼前这一句",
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
  "- Close the extra windows",
  "- Keep the sentence in front of you",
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
