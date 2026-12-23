/**
 * Standard CSS rules aligning with Inkpoint design tokens, typography, and KaTeX offline rendering
 */
export const STATIC_DOCUMENT_BASE_CSS = `
@import url("https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.1.0/style.css");
@import url("https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.1.0/style.css");

:root {
  color-scheme: light;
  --theme-bg: #ffffff;
  --theme-surface: #ffffff;
  --theme-text: #24292f;
  --theme-title: #1f2328;
  --theme-muted: #57606a;
  --theme-border: #d8dee4;
  --theme-border-subtle: rgba(27, 31, 36, 0.08);
  --theme-primary: #0969da;
  --theme-heading-accent: #0969da;
  --theme-strong-accent: #1f2328;
  --theme-em-accent: #0550ae;
  --theme-del-accent: #cf222e;
  --theme-code-accent: #116329;
  --theme-marker-dim: #8c959f;
  --theme-code-bg: #f6f8fa;
  --theme-inline-code-bg: rgba(175, 184, 193, 0.2);
  --theme-quote-bg: rgba(9, 105, 218, 0.05);
  --theme-quote-border: #0969da;
  --theme-table-header: rgba(0, 0, 0, 0.03);
  --theme-table-stripe: rgba(0, 0, 0, 0.015);
  --theme-accent: #0969da;
  --theme-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Segoe UI", Roboto, sans-serif;
  --theme-mono-font: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --theme-bg: #1c1b1a;
    --theme-surface: #222120;
    --theme-text: #e6edf3;
    --theme-title: #f0f6fc;
    --theme-muted: #8b949e;
    --theme-border: rgba(240, 246, 252, 0.14);
    --theme-border-subtle: rgba(240, 246, 252, 0.08);
    --theme-primary: #2f81f7;
    --theme-heading-accent: #2f81f7;
    --theme-strong-accent: #f0f6fc;
    --theme-em-accent: #79c0ff;
    --theme-del-accent: #ff7b72;
    --theme-code-accent: #7ee787;
    --theme-marker-dim: #6e7681;
    --theme-code-bg: #161b22;
    --theme-inline-code-bg: rgba(110, 118, 129, 0.3);
    --theme-quote-bg: rgba(47, 129, 247, 0.08);
    --theme-quote-border: #2f81f7;
    --theme-table-header: rgba(255, 255, 255, 0.06);
    --theme-table-stripe: rgba(255, 255, 255, 0.03);
    --theme-accent: #2f81f7;
  }
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  background-color: var(--theme-bg, #ffffff);
  color: var(--theme-text, #24292f);
  font-family: var(--theme-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif);
  font-size: var(--theme-editor-font-size, 16px);
  line-height: var(--theme-editor-line-height, 1.68);
  letter-spacing: -0.01em;
  padding: 32px 36px 48px;
  max-width: 860px;
  margin: 0 auto;
  word-wrap: break-word;
  -webkit-font-smoothing: antialiased;
}

/* Headings */
.heading-anchor-alias {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
}
h1, h2, h3, h4, h5, h6 {
  color: var(--theme-title, var(--theme-heading-accent, var(--theme-text)));
  font-weight: 700;
  line-height: 1.35;
  margin-top: 1.5em;
  margin-bottom: 0.6em;
  letter-spacing: -0.015em;
  -webkit-font-smoothing: antialiased;
}
h1:first-child, h2:first-child { margin-top: 0; }
h1 {
  font-size: 1.85em;
  line-height: 1.32;
  font-weight: 700;
  letter-spacing: -0.018em;
  border-bottom: 1px solid var(--theme-border-subtle, var(--theme-border, #d8dee4));
  padding-bottom: 0.35em;
}
h2 {
  font-size: 1.5em;
  line-height: 1.35;
  font-weight: 700;
  letter-spacing: -0.014em;
  border-bottom: 1px solid var(--theme-border-subtle, var(--theme-border, #d8dee4));
  padding-bottom: 0.25em;
}
h3 { font-size: 1.28em; font-weight: 650; }
h4 { font-size: 1.14em; font-weight: 600; }
h5 { font-size: 1.05em; font-weight: 600; }
h6 { font-size: 0.95em; color: var(--theme-muted, #57606a); }

/* Inkpoint Inline Syntax Markers */
.cm-md-marker {
  color: var(--theme-marker-dim, #8c959f) !important;
  font-family: var(--theme-mono-font) !important;
  font-size: 0.88em !important;
  font-style: normal;
  font-weight: 550 !important;
  opacity: 0.65;
  text-decoration: none;
  vertical-align: 0.04em;
  user-select: none;
}

.cm-md-bold {
  color: var(--theme-title, var(--theme-strong-accent, inherit)) !important;
  font-weight: 700 !important;
  -webkit-font-smoothing: antialiased;
}

.cm-md-italic {
  color: var(--theme-em-accent, inherit);
  font-style: italic;
}

.cm-md-strikethrough {
  color: var(--theme-del-accent, var(--theme-muted));
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}

.cm-md-highlight {
  background: var(--theme-highlight-bg, rgba(253, 224, 71, 0.38));
  color: var(--theme-highlight-text, inherit);
  border-radius: 3px;
  padding: 0.08em 0.2em;
}

.cm-md-inline-code {
  border-radius: 4px;
  background: var(--theme-inline-code-bg, var(--theme-code-bg));
  color: var(--theme-code-accent, var(--theme-text));
  font-family: var(--theme-mono-font) !important;
  font-size: 0.88em;
  padding: 0.12em 0.35em;
  border: 1px solid var(--theme-border-subtle);
}

/* Inline Elements */
p { margin-bottom: 1em; }
a { color: var(--theme-accent); text-decoration: none; }
a:hover { text-decoration: underline; }

/* Code & Syntax */
code {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
  background-color: var(--theme-code-bg);
  padding: 0.18em 0.42em;
  border-radius: 5px;
  border: 1px solid var(--theme-border-subtle);
}
pre { margin: 1.2em 0; }
pre code {
  display: block;
  padding: 14px 18px;
  font-size: 13px;
  line-height: 1.55;
  background-color: transparent;
  border: none;
  overflow-x: auto;
}

/* Lists */
ul, ol { margin-top: 0.5em; margin-bottom: 1em; padding-left: 1.7em; }
ul.contains-task-list, ol.contains-task-list { list-style-type: none; padding-left: 0.25em; }
li { margin-bottom: 0.35em; }
li.task-list-item { list-style-type: none; position: relative; padding-left: 1.6em; }
li.task-list-item > input[type="checkbox"] {
  position: absolute;
  left: 0;
  top: 0.25em;
  margin: 0;
  accent-color: var(--theme-accent);
  vertical-align: middle;
}
li.task-list-item > p:first-of-type { display: inline; }

/* Blockquotes */
blockquote {
  margin: 1.2em 0;
  padding: 0.8em 1.2em;
  background-color: var(--theme-quote-bg);
  border-left: 3.5px solid var(--theme-quote-border);
  border-radius: 0 6px 6px 0;
}
blockquote > p:last-child { margin-bottom: 0; }

/* Callout / Alerts / Directives */
.cm-callout {
  margin: 1.2em 0;
  border-radius: 8px;
  border: 1px solid var(--theme-border);
  padding: 12px 16px;
  background-color: var(--theme-code-bg);
}
.cm-callout__header {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
  margin-bottom: 6px;
}
.cm-callout__icon {
  display: inline-flex;
  align-items: center;
}
.cm-callout--note { border-left: 4px solid #0071e3; background: rgba(0, 113, 227, 0.05); color: #0071e3; }
.cm-callout--tip { border-left: 4px solid #34c759; background: rgba(52, 199, 89, 0.05); color: #248a3d; }
.cm-callout--important { border-left: 4px solid #af52de; background: rgba(175, 82, 222, 0.05); color: #8944ab; }
.cm-callout--warning { border-left: 4px solid #ff9500; background: rgba(255, 149, 0, 0.05); color: #c97500; }
.cm-callout--danger, .cm-callout--caution { border-left: 4px solid #ff3b30; background: rgba(255, 59, 48, 0.05); color: #d70015; }
.cm-callout__body {
  color: var(--theme-text);
  font-size: 13.5px;
  line-height: 1.55;
}
.cm-callout__body p:last-child { margin-bottom: 0; }

/* Tables */
table {
  border-collapse: collapse;
  width: 100%;
  margin: 1.3em 0;
  font-size: 13.5px;
  border-radius: 7px;
  overflow: hidden;
  border: 1px solid var(--theme-border);
}
th, td { border: 1px solid var(--theme-border); padding: 9px 13px; text-align: left; }
th { background-color: var(--theme-table-header); font-weight: 650; }
tr:nth-child(even) td { background-color: var(--theme-table-stripe); }

/* Images & Divider */
hr { border: none; border-top: 1px solid var(--theme-border); margin: 2em 0; }
img { max-width: 100%; height: auto; border-radius: 6px; border: 1px solid var(--theme-border-subtle); margin: 1em 0; }

/* KaTeX Offline Math Display */
.cm-md-math-block {
  margin: 1.2em 0;
  overflow-x: auto;
  text-align: center;
  padding: 8px 0;
}
.cm-md-math-inline {
  display: inline-block;
  vertical-align: middle;
}
.katex {
  font: normal 1.15em KaTeX_Main, Times New Roman, serif;
  line-height: 1.2;
  text-indent: 0;
  text-rendering: auto;
  border-color: currentColor;
}
.katex-display {
  display: block;
  margin: 0.5em 0;
  text-align: center;
}
.katex-display > .katex {
  display: block;
  text-align: center;
  white-space: nowrap;
}
.katex .katex-html {
  display: inline-block;
}
.katex .base {
  position: relative;
  display: inline-block;
  white-space: nowrap;
  width: min-content;
}
.katex .mord, .katex .mbin, .katex .mrel, .katex .mopen, .katex .mclose, .katex .mpunct {
  position: relative;
}
.katex .mbin { margin-left: 0.2222em; margin-right: 0.2222em; }
.katex .mrel { margin-left: 0.2778em; margin-right: 0.2778em; }
.katex .mopen, .katex .mclose { margin: 0; }
.katex .vlist-t {
  display: inline-table;
  table-layout: fixed;
  border-collapse: collapse;
}
.katex .vlist-r {
  display: table-row;
}
.katex .vlist {
  display: table-cell;
  vertical-align: bottom;
  position: relative;
  height: 100%;
}
.katex .frac-line {
  display: block;
  width: 100%;
  border-bottom-style: solid;
}
.katex-error {
  color: #cf222e;
  background-color: rgba(207, 34, 46, 0.1);
  padding: 2px 6px;
  border-radius: 4px;
}

/* Mermaid Diagram Styling */
.cm-md-mermaid-container {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1.5rem 1.25rem;
  margin: 1.5em 0;
  border-radius: 8px;
  border: 1px solid var(--theme-border, #d8dee4);
  background: var(--theme-surface, #ffffff);
  overflow-x: auto;
  page-break-inside: avoid;
  break-inside: avoid;
}
/* 导出页容器是 flex 居中；内层若不占满可用宽度，SVG 的 width="100%" 会退化成
   替换元素默认 300px 宽（D1）。内层占满宽度后，SVG 保留自身宽度：
   - Mermaid 生成 SVG 自带 width="100%" 与 inline max-width=自然尺寸，取两者较小值；
   - 第三方 renderer 返回的固定宽高 SVG 不被拉伸，容器更窄时仅由 max-width 等比收缩。 */
.cm-md-mermaid-svg {
  display: flex;
  justify-content: center;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.cm-md-mermaid-svg svg {
  max-width: 100%;
  height: auto;
  display: block;
}
/* Mermaid 在 foreignObject 内按自身 SVG 字体/16px 预先量字并写死宽度；
   导出页基础正文/代码样式不得改变标签内部的字体、盒模型或装饰，否则中文、
   <code>/<pre> 以及 raw HTML 标签会超出测量宽度/高度被裁切。
   编辑器内这些标签只受 Tailwind preflight 重置（字号/边距/边框归零），
   这里在图表容器内还原同等的最小重置；Mermaid 自身 #id 级样式仍会覆盖本块。 */
.cm-md-mermaid-container foreignObject :is(h1, h2, h3, h4, h5, h6) {
  margin: 0;
  padding: 0;
  border: 0;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  letter-spacing: inherit;
}
.cm-md-mermaid-container foreignObject :is(p, a, blockquote, ul, ol, li, dl, dt, dd, figure, figcaption) {
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
  line-height: inherit;
  text-decoration: none;
}
.cm-md-mermaid-container foreignObject hr {
  height: 0;
  margin: 0;
  padding: 0;
  color: inherit;
  background: transparent;
  border: 0;
  border-top: 1px solid currentColor;
}
.cm-md-mermaid-container foreignObject :is(ul, ol) {
  list-style: none;
}
.cm-md-mermaid-container foreignObject :is(code, pre, kbd, samp) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  font-size: 1em;
  line-height: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 0;
  margin: 0;
  padding: 0;
  overflow: visible;
}
.cm-md-mermaid-container foreignObject pre code {
  display: inline;
}
.cm-md-mermaid-container foreignObject table {
  width: auto;
  margin: 0;
  border: 0;
  border-radius: 0;
  border-collapse: collapse;
  border-spacing: 0;
  border-color: inherit;
  text-indent: 0;
  font-size: inherit;
  overflow: visible;
}
.cm-md-mermaid-container foreignObject :is(th, td) {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: inherit;
}
.cm-md-mermaid-container foreignObject th {
  font-weight: bold;
  text-align: center;
}
.cm-md-mermaid-container foreignObject td {
  text-align: left;
}
.cm-md-mermaid-container foreignObject tr:nth-child(even) td {
  background: transparent;
}
.cm-md-mermaid-container foreignObject img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0;
  border: 0;
  border-radius: 0;
  vertical-align: middle;
}

/* Highlight.js Syntax Theme */
pre code.hljs { background: var(--theme-code-bg, #f6f8fa); color: var(--theme-code, #24292f); border: 1px solid var(--theme-border-subtle, rgba(27, 31, 36, 0.08)); border-radius: 8px; font-family: var(--theme-mono-font, ui-monospace, monospace); }
.hljs-comment, .hljs-punctuation { color: #6e7781; font-style: italic; }
.hljs-tag, .hljs-subst { color: #24292f; }
.hljs-keyword, .hljs-selector-tag { color: #cf222e; font-weight: 600; }
.hljs-string, .hljs-number, .hljs-type { color: #0a3069; }
.hljs-title, .hljs-title.function_ { color: #8250df; font-weight: 600; }
.hljs-variable { color: #953800; }

@media (prefers-color-scheme: dark) {
  pre code.hljs { background: var(--theme-code-bg, #161b22); color: var(--theme-text, #c9d1d9); border: 1px solid var(--theme-border, rgba(240, 246, 252, 0.1)); }
  .hljs-comment, .hljs-punctuation { color: #8b949e; }
  .hljs-tag, .hljs-subst { color: #c9d1d9; }
  .hljs-keyword, .hljs-selector-tag { color: #ff7b72; }
  .hljs-string, .hljs-number, .hljs-type { color: #a5d6ff; }
  .hljs-title, .hljs-title.function_ { color: #d2a8ff; }
  .hljs-variable { color: #ffa657; }
}

@media print {
  @page {
    margin: 15mm 20mm;
  }
  /* 深色导出在浏览器关闭“背景图形”时默认会丢弃主题纸色，只剩浅色文字落在白纸上。
     仅在深色导出（html[data-export-color-scheme="dark"]）与打印介质内强制绘制主题背景；
     浅色导出仍遵循浏览器“背景图形”开关，屏幕与 WKWebView createPDF 不受影响。 */
  html[data-export-color-scheme="dark"] {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
    background-color: var(--theme-bg, #191715) !important;
  }
  html[data-export-color-scheme="dark"] body,
  html[data-export-color-scheme="dark"] body * {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html[data-export-color-scheme="dark"] body {
    background-color: var(--theme-bg, #191715) !important;
    color: var(--theme-text, #dcd6cc) !important;
  }
  html[data-export-color-scheme="dark"] .cm-md-mermaid-container {
    background: var(--theme-surface, var(--theme-bg, #191715)) !important;
  }
  body {
    background-color: var(--theme-bg, #ffffff) !important;
    color: var(--theme-text, #1f2328) !important;
    font-family: var(--theme-font, inherit) !important;
    font-size: var(--theme-editor-font-size, 11pt) !important;
    padding: 0 !important;
    max-width: 100% !important;
    line-height: var(--theme-editor-line-height, 1.62) !important;
  }
  :is(code, pre, pre code, .cm-md-inline-code):not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *) {
    font-family: var(--theme-mono-font, ui-monospace, monospace) !important;
  }
  pre, blockquote, table, .katex-display, .cm-callout, .cm-md-mermaid-container, figure, img {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  /* 打印字体不进入 Mermaid foreignObject，避免覆盖 SVG 自身 16px 量字结果导致中文/代码标签裁切。 */
  :where(body, p, li, td, th, blockquote, div):not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *) {
    font-family: var(--theme-font, inherit) !important;
  }
  :where(h1, h2, h3, h4, h5, h6):not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *) {
    font-family: var(--theme-font, inherit) !important;
    break-after: avoid;
    page-break-after: avoid;
    color: var(--theme-title, inherit) !important;
  }
  a:not(.cm-md-mermaid-container):not(.cm-md-mermaid-container *) {
    color: var(--theme-primary, inherit);
    text-decoration: underline;
  }
}
`;
