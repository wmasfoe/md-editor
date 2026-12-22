/**
 * @file prose-block-design.test.ts
 * @description 正文块级视觉契约（Inkpoint「macOS 原生纸墨风」，见根目录 DESIGN.md §2.2 / §6）。
 *
 * 锁死四类易回退的形态，防止后续重构把旧版 Web 后台观感带回来：
 * 1. 提示卡片（Container Directive / GFM Alert）与普通引用块：左侧竖线 100% 笔直，
 *    只允许「左直右圆」——左侧上下角必须为 0，否则又会出现上下弯钩；
 * 2. 提示卡片语义色必须走 `--theme-*` 语义令牌，不得硬编码 GitHub 高饱和色；
 * 3. 代码块取消四周 1px 实线边框，只用纸面色阶块 + 顶栏发丝线表达边界；
 * 4. GFM 表格取消单元格四面网格线，改为表头 / 数据行两级横向发丝线。
 *
 * 这些断言只读样式片段本身（纯字符串），不依赖 DOM 或 CodeMirror 运行时。
 */
import { describe, expect, it } from "vitest";

import { codeBlockCss } from "../../src/styles/code-block-css.ts";
import { coreEditorCss } from "../../src/styles/core-css.ts";
import { directiveCss } from "../../src/styles/directive-css.ts";
import { tableCss } from "../../src/styles/table-css.ts";

/** 取出第一条命中选择器的规则声明体（花括号之间的内容）。 */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`缺少选择器：${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) throw new Error(`规则未闭合：${selector}`);
  return css.slice(open + 1, close);
}

const DIRECTIVE_BASE =
  ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert {";
const DIRECTIVE_FIRST =
  ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line--first, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--first {";
const DIRECTIVE_LAST =
  ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line--last, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--last {";
const BLOCKQUOTE = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-block-line--quote {";

describe("提示卡片与引用块：左侧竖线必须 100% 笔直", () => {
  it("首行左直右圆：左侧上下角恒为 0，圆角只给右侧", () => {
    const body = ruleBody(directiveCss, DIRECTIVE_FIRST);
    expect(body).toMatch(/border-top-left-radius:\s*0;/u);
    expect(body).toMatch(/border-top-right-radius:\s*var\(--theme-radius-base, 10px\);/u);
  });

  it("尾行同理：底左角 0、底右角圆", () => {
    const body = ruleBody(directiveCss, DIRECTIVE_LAST);
    expect(body).toMatch(/border-bottom-left-radius:\s*0;/u);
    expect(body).toMatch(/border-bottom-right-radius:\s*var\(--theme-radius-base, 10px\);/u);
  });

  it("2.5px 笔直左侧色条 + 保留上下 0.75rem / 左右 1rem / 标题间距 0.25rem 的既有留白", () => {
    const base = ruleBody(directiveCss, DIRECTIVE_BASE);
    expect(base).toMatch(/border-left:\s*2\.5px solid var\(--directive-border/u);
    expect(base).toMatch(/padding-left:\s*1rem;/u);
    expect(base).toMatch(/padding-right:\s*1rem;/u);
    const first = ruleBody(directiveCss, DIRECTIVE_FIRST);
    expect(first).toMatch(/padding-top:\s*0\.75rem;/u);
    expect(first).toMatch(/padding-bottom:\s*0\.25rem;/u);
    expect(ruleBody(directiveCss, DIRECTIVE_LAST)).toMatch(/padding-bottom:\s*0\.75rem;/u);
  });

  it("普通引用块共用同一几何：笔直 2.5px 半透墨线 + 1rem 左缩进 + 行级零圆角", () => {
    const body = ruleBody(coreEditorCss, BLOCKQUOTE);
    expect(body).toMatch(
      /border-left:\s*var\(\s*--theme-blockquote-border,\s*2\.5px solid color-mix\(in srgb, var\(--theme-primary/u,
    );
    expect(body).toMatch(/padding-left:\s*1rem;/u);
    // 行级零圆角（防「多行块行交界内凹缺口」）：右圆角只由 directive-css 的
    // --first / --last 各给一半，左侧上下角恒为 0。
    expect(body).toMatch(/border-radius:\s*0;/u);
    // 默认不套卡片底：引用块只在主题显式提供 --theme-blockquote-bg 时才有背景。
    expect(body).toMatch(/background:\s*var\(--theme-blockquote-bg, transparent\);/u);
  });

  it("卡片基础行显式清零圆角，右圆角只由 --first / --last 逐侧给（防行交界缺口）", () => {
    const base = ruleBody(directiveCss, DIRECTIVE_BASE);
    expect(base).toMatch(/border-radius:\s*0;/u);
  });
});

describe("提示卡片语义色：禁止硬编码 GitHub 高饱和色", () => {
  it("info / tip / important / warning / danger 全部经 --theme-* 语义令牌注入", () => {
    const expected = [
      /--directive-border:\s*var\(--theme-info, #2e5c7a\);/u,
      /--directive-bg:\s*var\(--theme-info-bg, rgba\(46, 92, 122, 0\.07\)\);/u,
      /--directive-border:\s*var\(--theme-tip, #2f6b4b\);/u,
      /--directive-border:\s*var\(--theme-important, var\(--theme-primary, #9b2c3e\)\);/u,
      /--directive-border:\s*var\(--theme-warning, #9c631c\);/u,
      /--directive-border:\s*var\(--theme-danger-text, #b53333\);/u,
      /--directive-bg:\s*var\(--theme-danger-bg, rgba\(181, 51, 51, 0\.09\)\);/u,
    ];
    for (const pattern of expected) expect(directiveCss).toMatch(pattern);
  });

  it("不再残留旧版 GitHub 调色板（#0969da / #1a7f37 / #8250df / #d97706 / #d1242f）", () => {
    expect(directiveCss).not.toMatch(/#0969da|#1a7f37|#8250df|#d97706|#d1242f/u);
  });

  it("标题：单行内布局保留，字重收敛到 600 且不做加宽字距", () => {
    const header = ruleBody(
      directiveCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive__header-content {",
    );
    expect(header).toMatch(/font-weight:\s*600;/u);
    expect(header).toMatch(/letter-spacing:\s*0;/u);
  });
});

describe("代码块：取消四周硬边框，只用纸面色阶块", () => {
  const TOOLBAR = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-code-toolbar {";
  const CODE_LINE = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-code-line {";
  const CODE_LAST = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-code-line--last {";

  it("顶栏无四周硬边，只保留顶部圆角与底部发丝线", () => {
    const body = ruleBody(codeBlockCss, TOOLBAR);
    expect(body).toMatch(/^\s*border:\s*0;/mu);
    expect(body).not.toMatch(/border:\s*1px solid/u);
    expect(body).toContain("border-bottom: 1px solid var(--theme-hairline-soft");
    expect(body).toMatch(/border-top-left-radius:\s*var\(--theme-radius-base, 11px\);/u);
    expect(body).toMatch(/border-top-right-radius:\s*var\(--theme-radius-base, 11px\);/u);
    // 顶栏必须消费代码块专用色阶令牌，而不是通用 bg-muted。
    expect(body).toMatch(/background:\s*var\(--theme-code-head, var\(--theme-code-gutter-bg/u);
  });

  it("代码行无左右硬边框，末行无底硬边但收底圆角", () => {
    const line = ruleBody(codeBlockCss, CODE_LINE);
    expect(line).toMatch(/border-left:\s*0;/u);
    expect(line).toMatch(/border-right:\s*0;/u);
    expect(line).not.toMatch(/border-(?:left|right):\s*1px solid/u);
    const last = ruleBody(codeBlockCss, CODE_LAST);
    expect(last).toMatch(/border-bottom:\s*0;/u);
    expect(last).toMatch(/border-bottom-left-radius:\s*var\(--theme-radius-base, 11px\);/u);
    expect(last).toMatch(/border-bottom-right-radius:\s*var\(--theme-radius-base, 11px\);/u);
  });

  it("活动编辑态只做极微弱色阶抬升，不恢复任何硬边框", () => {
    const active = ruleBody(
      codeBlockCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-code-line--active {",
    );
    expect(active).toMatch(/background:\s*color-mix\(/u);
    expect(active).not.toMatch(/border(?:-(?:left|right|bottom|top))?:/u);
  });
});

describe("GFM 表格：清透横向发丝线，告别四面网格", () => {
  const CELL = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget__cell {";
  const HEAD_CELL =
    ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget__grid th.cm-md-table-widget__cell {";
  const BODY_CELL =
    ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget__grid td.cm-md-table-widget__cell {";

  it("单元格基类清空四面边框，不再用 !important 硬压", () => {
    const body = ruleBody(tableCss, CELL);
    expect(body).toMatch(/border:\s*0;/u);
    expect(body).not.toMatch(/border:\s*1px solid/u);
    expect(body).not.toMatch(/!important/u);
  });

  it("表头：无左右硬边、只留发丝底线 + 500 字重 + 柔和文字色", () => {
    const body = ruleBody(tableCss, HEAD_CELL);
    expect(body).toMatch(/font-weight:\s*500;/u);
    expect(body).toMatch(/color:\s*var\(--theme-muted/u);
    expect(body).toContain("border-bottom: 1px solid var(--theme-hairline,");
    expect(body).toMatch(/padding:\s*0\.45rem 0\.65rem;/u);
    // UA 样式表给 th 的默认值是 center；未显式对齐的列必须回到左对齐（v4 原型）。
    expect(body).toMatch(/text-align:\s*left;/u);
    expect(body).not.toMatch(/border-(?:left|right|top):/u);
  });

  it("数据行：更淡的发丝底线 + 0.5rem 纵向内边距", () => {
    const body = ruleBody(tableCss, BODY_CELL);
    expect(body).toContain("border-bottom: 1px solid var(--theme-hairline-soft,");
    expect(body).toMatch(/padding:\s*0\.5rem 0\.65rem;/u);
    expect(body).not.toMatch(/border-(?:left|right|top):/u);
  });

  it("聚焦编辑单元格保留清晰内环与柔和底色", () => {
    expect(tableCss).toMatch(
      /\.cm-md-table-widget__cell--editing, [^{]*\.cm-md-table-widget__cell:focus, [^{]*\.cm-md-table-widget__cell:focus-within \{[^}]*box-shadow:\s*inset 0 0 0 1\.5px var\(--theme-primary/u,
    );
  });

  it("表格卡片本身无外框（边界只由横向发丝线表达），选中态保留 outline", () => {
    const widget = ruleBody(
      coreEditorCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget {",
    );
    expect(widget).toMatch(/border:\s*0;/u);
    expect(widget).not.toMatch(/border:\s*1px solid/u);
    const selected = ruleBody(
      coreEditorCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget--selected {",
    );
    expect(selected).toMatch(/outline:\s*2px solid/u);
  });
});

describe("正文段落分隔空行：段间基线必须等于行高 × 1.5", () => {
  const SEPARATOR = ".cm-md-editor.cm-editor .cm-line.cm-md-prose-paragraph-separator {";

  it("分隔空行行高 = 主题行高 × 0.5，与正文 1 行相加得 1.5 倍基线（普通 Enter 段间距）", () => {
    const body = ruleBody(coreEditorCss, SEPARATOR);
    // 1 行正文 + 0.5 行分隔 = 1.5 倍行高；Shift+Enter 软换行不经过该行装饰，仍为 1.0。
    expect(body).toMatch(
      /line-height:\s*calc\(var\(--theme-editor-line-height, 1\.68\) \* 0\.5\);/u,
    );
    // 高度图契约：只压缩行高，不得用 margin/padding 伪造间距。
    expect(body).not.toMatch(/margin|padding/u);
  });

  it("不得回退到 0.2（1.2 倍）、0.4（1.4 倍）或 0.8（1.8 倍）基线", () => {
    const body = ruleBody(coreEditorCss, SEPARATOR);
    expect(body).not.toMatch(/\*\s*0\.2\)/u);
    expect(body).not.toMatch(/\*\s*0\.4\)/u);
    expect(body).not.toMatch(/\*\s*0\.8\)/u);
  });
});

describe("正文默认行高：所见即所得 1.68，且不得拖走源码模式", () => {
  const WYSIWYG_LINE = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-line {";
  const SOURCE_LINE = ".cm-md-editor.cm-editor.cm-md-editor--source .cm-line {";

  it("所见即所得正文行高 fallback 为 1.68（与出厂宣纸/炭焙主题令牌同值）", () => {
    expect(ruleBody(coreEditorCss, WYSIWYG_LINE)).toMatch(
      /line-height:\s*var\(--theme-editor-line-height, 1\.68\);/u,
    );
  });

  it("源码模式行高只消费源码专用令牌，不被正文 fallback 影响", () => {
    expect(ruleBody(coreEditorCss, SOURCE_LINE)).toMatch(
      /line-height:\s*var\(--theme-source-line-height, 1\.66\);/u,
    );
  });

  it("基础 .cm-line 规则不得再声明行高，否则两种模式无法独立取值", () => {
    expect(ruleBody(coreEditorCss, ".cm-md-editor.cm-editor .cm-line {")).not.toMatch(
      /line-height/u,
    );
  });
});

describe("正文排版细节（v4 原型对齐）", () => {
  it("行内代码：5px 圆角 + 0.08em/0.32em 内边距 + 纸面色阶底", () => {
    const body = ruleBody(
      coreEditorCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-inline-code {",
    );
    expect(body).toMatch(/border-radius:\s*5px;/u);
    expect(body).toMatch(/padding:\s*0\.08em 0\.32em;/u);
    expect(body).toMatch(/background:\s*var\(--theme-inline-code-bg, var\(--theme-code-bg/u);
  });

  it("标题：H1 下划线走极淡发丝线，字重默认 600（不再堆 750）", () => {
    const h1 = ruleBody(
      coreEditorCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-1 {",
    );
    expect(h1).toMatch(/font-weight:\s*var\(--theme-heading-font-weight, 600\);/u);
    expect(h1).toMatch(/letter-spacing:\s*-0\.02em;/u);
    expect(h1).toContain("var(--theme-hairline");
    const h2 = ruleBody(
      coreEditorCss,
      ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-2 {",
    );
    expect(h2).toMatch(/font-size:\s*1\.28em;/u);
    expect(h2).toMatch(/letter-spacing:\s*-0\.012em;/u);
  });
});
