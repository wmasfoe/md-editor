/**
 * @file core-css.ts
 * @description 编辑器基础排版、选区、光标与行内投影（渲染器自持样式片段，由 `index.ts` 汇总注入）。
 *
 * 选择器带 `.cm-md-editor.cm-editor` scope 前缀（该 class 由渲染器经
 * `EditorView.editorAttributes` 挂到 `.cm-editor` 上），特异性 (0,2,0) 与
 * CodeMirror 自带 `baseTheme` 的 `.<id> .cm-*` 平级，靠注入顺序取胜。
 * 所有 `var(--theme-*)` 均带 fallback。
 */

export const coreEditorCss = String.raw`
.cm-md-editor.cm-editor {
  height: 100%;
  background: transparent;
  /* 窄窗口侧栏折叠时,编辑器必须位于左侧唤起热区之上才能命中 toolbar;
     侧栏打开时遮罩 z-index 29 / aside z-index 30 仍会覆盖编辑器。 */
  z-index: 16;
}
.cm-md-editor.cm-editor .cm-scroller {
  overflow: auto;
  background: transparent;
  /* 文末留白仍属于编辑画布，应保持文本输入指针。 */
  cursor: text;
  font-family: var(
    --theme-font,
    -apple-system,
    BlinkMacSystemFont,
    "PingFang SC",
    system-ui,
    sans-serif
  );
  /* 正文字号的唯一消费者：fallback 取 inherit，保持"裸用"时继承页面字号的既有行为。 */
  font-size: var(--theme-editor-font-size, inherit);
  /* 正文默认行高 fallback：1.68（与出厂宣纸/炭焙主题令牌同值）。
     只作用于所见即所得正文（下方 .cm-md-editor--wysiwyg .cm-line 是唯一消费者）；
     源码模式由 --theme-source-line-height 独立约束，标题/代码/表格等特殊块各自
     声明 line-height，均不受此 fallback 影响。 */
  line-height: var(--theme-editor-line-height, 1.68);
  letter-spacing: var(--theme-letter-spacing, 0);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
.cm-md-editor.cm-editor .cm-content {
  box-sizing: border-box;
  width: 100%;
  min-height: 100%;
  /* 正文居中：两侧同时取居中公式；窗口窄到公式低于下限时退回对称下限。

     为什么左右下限必须相等（曾经是 5.5rem / 1.25rem 的不对称对）：
     不对称时正文会被系统性推右。实测 1000px 窗口下左留白 88px、右留白 20px，
     正文整体偏右 34px 且右侧紧贴滚动条（用户报告的“编辑区整体向右偏”）。

     下限取值依据（实测所有行首控件的负偏移）：
     - 折叠按钮 marginInlineStart: -1.75rem = 28px（唯一超出正文起点的控件）；
     - 表格行手柄 left: -1.35rem = 21.6px；
     因此 2.5rem = 40px 足够容纳并留出 12px 余量。
     历史上的 5.5rem 是为已删除的 -5.5rem 块工具栏预留的，早已多余。 */
  padding: 3.25rem max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2)) 30vh;
  padding-left: max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2));
  caret-color: var(--theme-text, currentColor);
  cursor: text;
}
.cm-md-editor.cm-editor .cm-line {
  padding-inline: 0;
  /* 换行兜底:CM 的 white-space: break-spaces 在部分 WebKit 版本
     (Tauri macOS)不受支持时会退化,连续中文(无空格)因此不断行、
     右侧溢出被裁;pre-wrap + overflow-wrap 兜底保证任意字符处可断行 */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
/* 正文行高按模式分流：--theme-editor-line-height 是所见即所得正文的行高令牌，
   --theme-source-line-height 是源码模式的专用令牌。基础 .cm-line 若直接声明行高，
   会以 (0,2,0) 盖过源码模式挂在 .cm-scroller 上的同名声明，使源码专用令牌失效；
   因此行高必须由两个模式各自限定消费，不得写在共用规则里。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-line {
  line-height: var(--theme-editor-line-height, 1.68);
}
.cm-md-editor.cm-editor.cm-md-editor--source .cm-line {
  line-height: var(--theme-source-line-height, 1.66);
}
/* 正文段落分隔空行：单次 Enter 分段 = 1 行 + 0.5 行 = main 单次换行的 1.5 倍基线距离。
   只压缩分隔空行自身的行高（不用 margin/padding，遵守高度图契约），且随主题行高/字号等比缩放。
   两个 fallback 必须与上方正文 fallback 同值，否则裸用
   （宿主未注入正文行高令牌）时段距比会漂移。 */
.cm-md-editor.cm-editor .cm-line.cm-md-prose-paragraph-separator {
  line-height: calc(var(--theme-editor-line-height, 1.68) * 0.5);
}
.cm-md-editor.cm-editor .cm-focused {
  outline: none;
}
/* CodeMirror 自绘选区背景（支持代码块文本列垂直对齐）与光标 */
.cm-md-editor.cm-editor .cm-selectionLayer, .cm-md-editor.cm-editor .cm-md-selectionLayer {
  width: 100%;
  /* 提升选区层至内容层（.cm-content）之上，避免被代码块等带有不透明背景的块级行（.cm-md-code-line）遮挡 */
  z-index: 1 !important;
  /* 确保选区层绝不拦截任何鼠标与指针交互事件，点击与划选事件无损透传至内容层 */
  pointer-events: none !important;
  /* 严格约束选区背景的水平范围与正文内容对齐，杜绝跨行选区向左击穿至 Gutter 或向右溢出。
     两侧表达式必须与 .cm-content 的 padding 保持 100% 同步（见上方同一对公式）。 */
  clip-path: polygon(
    max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2)) -99999px,
    calc(100% - max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2))) -99999px,
    calc(100% - max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2))) 999999px,
    max(2.5rem, calc((100% - var(--theme-content-width, 860px)) / 2)) 999999px
  );
}
/* 选区色不标 important，宿主的 important 规则可以覆盖。
   未聚焦 (0,3,0) 高于 CM6 baseTheme 的 (0,2,0)。
   聚焦时 CM6 是 (0,5,0)，下一条 (0,6,0) 盖过它。 */
.cm-md-editor.cm-editor .cm-selectionBackground,
.cm-md-editor.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground {
  background: var(--theme-primary-selected, rgba(9, 105, 218, 0.24));
}
.cm-md-editor.cm-editor .cm-cursor {
  border-left-color: var(--theme-text, currentColor);
}
/* 插入范围临时高亮（DESIGN.md §8.4）：只改背景与圆角，零布局抖动、零换行重排。 */
.cm-md-editor.cm-editor .cm-md-insertion-highlight {
  background-color: var(--theme-primary-soft, rgba(155, 44, 62, 0.09));
  border-radius: 3px;
  animation: md-insertion-highlight-fade 480ms ease-out forwards;
}
@keyframes md-insertion-highlight-fade {
  from {
    background-color: var(--theme-primary-soft, rgba(155, 44, 62, 0.09));
  }
  to {
    background-color: transparent;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cm-md-editor.cm-editor .cm-md-insertion-highlight {
    animation: none;
    background-color: var(--theme-primary-soft, rgba(155, 44, 62, 0.09));
  }
}


@media (max-width: 760px) {.cm-md-editor.cm-editor .cm-content {
    padding-top: 2rem;
    padding-bottom: 24vh;
  }

}
.cm-md-editor.cm-editor.cm-md-editor--source .cm-scroller {
  font-family: var(
    --theme-mono-font,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace
  );
  line-height: var(--theme-source-line-height, 1.66);
}
/* 源码模式：仅对真实硬换行的行尾反斜杠做浅色弱化，保留原字符与原生编辑手感。
   内层 .tok-meta 继承外层颜色且不重复降不透明度，兼容 CM6 任意嵌套/合并顺序。 */
.cm-md-editor.cm-editor.cm-md-editor--source .cm-md-source-hard-break-backslash {
  color: var(--theme-marker-dim, var(--theme-muted, #8c959f));
  opacity: 0.45;
}
.cm-md-editor.cm-editor.cm-md-editor--source .cm-md-source-hard-break-backslash .tok-meta {
  color: inherit;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-marker, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-marker--heading-atx, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading-prefix-visible {
  color: var(--theme-marker-dim, var(--theme-control-text, #57606a)) !important;
  font-family: var(
    --theme-mono-font,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace
  ) !important;
  font-size: 0.88em !important;
  font-style: normal;
  font-weight: 550 !important;
  opacity: 0.75;
  text-decoration: none;
  vertical-align: 0.04em;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-bold, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-bold * {
  color: var(--theme-title, var(--theme-strong-accent, #111827)) !important;
  font-weight: var(--theme-bold-font-weight, 700) !important;
  -webkit-font-smoothing: antialiased;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-italic {
  color: var(--theme-em-accent, currentColor);
  font-style: italic;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-strikethrough {
  color: var(--theme-del-accent, currentColor);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-highlight {
  background-color: var(--theme-highlight-bg, rgba(253, 224, 71, 0.38));
  color: var(--theme-highlight-text, inherit);
  border-radius: 3px;
  padding: 0.08em 0.2em;
}
:root.dark .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-highlight, .dark .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-highlight {
  background-color: var(--theme-highlight-bg, rgba(234, 179, 8, 0.28));
}
/* 行内代码（DESIGN.md §6 / v4 原型）：5px 圆角 + 柔和内边距 + 纸面色阶底，
   不靠边框；背景优先 --theme-inline-code-bg，退化到代码块底色色阶。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-inline-code {
  border-radius: 5px;
  padding: 0.08em 0.32em;
  background: var(--theme-inline-code-bg, var(--theme-code-bg, rgba(34, 29, 24, 0.06)));
  color: var(--theme-code-accent, currentColor);
  font-family: var(
    --theme-mono-font,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace
  );
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading {
  font-family: var(--theme-heading-font, var(--theme-font, inherit));
  color: var(--theme-title, #111827);
  -webkit-font-smoothing: antialiased;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-1 {
  /* 1.65em 是 e2e 锁定的字号比例（apps/desktop/e2e/settings-font-size-editor.spec.ts），
     不得为了追赶原型而钉成固定 px：基准字号变化时 H1 仍按 em 等比缩放。 */
  font-size: 1.65em;
  line-height: 1.3;
  font-weight: var(--theme-heading-font-weight, 600);
  letter-spacing: -0.02em;
  background: var(
    --theme-heading-divider,
    linear-gradient(
        var(--theme-hairline, rgba(34, 29, 24, 0.06)),
        var(--theme-hairline, rgba(34, 29, 24, 0.06))
      )
      bottom 0.4rem left 0 / 100% 1px no-repeat
  );
  padding-top: 0.7em;
  padding-bottom: 0.7rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-2 {
  font-size: 1.28em;
  line-height: 1.35;
  font-weight: var(--theme-heading-font-weight, 600);
  letter-spacing: -0.012em;
  padding-top: 0.66em;
  padding-bottom: 0.5rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-3 {
  font-size: 1.15em;
  line-height: 1.45;
  font-weight: var(--theme-heading-font-weight, 600);
  letter-spacing: -0.008em;
  padding-top: 0.6em;
  padding-bottom: 0.44rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-4 {
  font-size: 1.06em;
  line-height: 1.5;
  font-weight: var(--theme-heading-font-weight, 600);
  padding-top: 0.5em;
  padding-bottom: 0.34rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-5 {
  font-size: 1.02em;
  line-height: 1.5;
  font-weight: var(--theme-heading-font-weight, 600);
  padding-top: 0.35em;
  padding-bottom: 0.28rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--level-6 {
  font-size: 0.95em;
  line-height: 1.55;
  font-weight: var(--theme-heading-font-weight, 600);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--theme-muted, #656d76);
  padding-top: 0.3em;
  padding-bottom: 0.23rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-heading--source-only {
  text-decoration-color: var(--theme-heading-accent, currentColor);
  text-decoration-line: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.2em;
}
/* 普通引用块（DESIGN.md §6）：与提示卡片同一几何契约 —— 笔直左侧竖线 + 左直右圆。
   默认不铺背景（只靠 2.5px 半透墨线与降一阶的文字色表达引用），
   主题可通过 --theme-blockquote-bg / --theme-blockquote-border 接管（card / borderless 预设）。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-block-line--quote {
  border-left: var(
    --theme-blockquote-border,
    2.5px solid color-mix(in srgb, var(--theme-primary, #9b2c3e) 55%, transparent)
  );
  padding-left: 1rem;
  background: var(--theme-blockquote-bg, transparent);
  /* 行级零圆角：引用块与提示卡片都是「逐行」的块，逐行画右圆角会让多行块的
     行交界处出现内凹缺口（弯钩）。右圆角只由 directive-css 里的 --first / --last
     各给一半，左侧上下角恒为 0 ⇒ 左侧竖线 100% 笔直。 */
  border-radius: 0;
  color: var(--theme-blockquote-text, var(--theme-muted, currentColor));
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-block-marker {
  display: inline-flex;
  box-sizing: border-box;
  min-width: 1.25em;
  height: 1em;
  align-items: center;
  justify-content: flex-start;
  color: var(--theme-list-marker, var(--theme-muted, currentColor));
  font-family: var(
    --theme-mono-font,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace
  );
  font-size: 0.9em;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  vertical-align: baseline;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-block-marker--quote {
  display: none;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-block-marker--list-item-ordered {
  min-width: 2em;
}
/* 任务复选框：外层 span 只负责固定尺寸/基线/命中区；视觉框与勾选符都在
   绝对定位的 ::after 上（脱离文档流），因此 checked/unchecked 的基线一致，
   按压缩放也只作用内部视觉而不缩小鼠标命中区。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox {
  position: relative;
  display: inline-block;
  box-sizing: border-box;
  width: 0.95em;
  height: 0.95em;
  margin-right: 0.35em;
  color: var(--theme-checkbox-check, var(--theme-primary, currentColor));
  cursor: pointer;
  line-height: 1;
  vertical-align: -0.08em;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox::after {
  content: "";
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--theme-checkbox-border, var(--theme-border, currentColor));
  border-radius: 3px;
  background-color: var(--theme-checkbox-bg, transparent);
  color: inherit;
  font-size: 0.78em;
  font-weight: 700;
  line-height: 1;
  pointer-events: none;
  transition:
    background-color var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1)),
    border-color var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1)),
    color var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1));
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox:hover::after {
  border-color: var(--theme-primary, currentColor);
  background-color: var(--theme-primary-soft, rgba(110, 31, 44, 0.08));
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox:active::after {
  transform: scale(0.92);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox--checked {
  color: var(--theme-checkbox-check, #ffffff);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox--checked::after {
  content: "\2713";
  background-color: var(--theme-primary-fill, var(--theme-primary, #6e1f2c));
  border-color: var(--theme-primary, #6e1f2c);
}
/* 选中态悬停必须保持实心填充与高对比勾选色，不能被 :hover 的柔底覆盖
   （柔底叠加会吞掉实心填充，浅/深色下勾选符对比度都会骤降）。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox--checked:hover::after {
  border-color: var(--theme-primary, currentColor);
  background-color: var(--theme-primary-fill, var(--theme-primary, #6e1f2c));
}
@media (prefers-reduced-motion: reduce) {
  .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox::after {
    transition: none;
  }
  .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-task-checkbox:active::after {
    transform: none;
  }
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-link-label {
  color: var(--theme-link, var(--theme-accent, currentColor));
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.14em;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget {
  position: relative;
  display: inline-flex;
  box-sizing: border-box;
  width: fit-content;
  max-width: 100%;
  min-width: min(12rem, 100%);
  min-height: 4rem;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid var(--theme-border, currentColor);
  border-radius: 6px;
  margin: 0.2em 0;
  background: var(--theme-bg-muted, var(--theme-surface, transparent));
  cursor: pointer;
  vertical-align: middle;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--active {
  display: flex;
  margin-top: 0.7rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--selected {
  border-color: var(--theme-primary, currentColor);
  outline: 2px solid var(--theme-primary-soft, var(--theme-primary, currentColor));
  outline-offset: 2px;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__image {
  display: block;
  width: auto;
  max-width: 100%;
  height: auto;
  max-height: 22rem;
  object-fit: contain;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder {
  display: flex;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.15rem 0.5rem;
  padding: 0.2rem 0;
  overflow: hidden;
  color: var(--theme-muted, currentColor);
  font-size: 0.84em;
  line-height: 1.45;
  overflow-wrap: anywhere;
  text-align: left;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder[hidden] {
  display: none;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder-title {
  color: var(--theme-muted, currentColor);
  font-family: var(--theme-ui-font, var(--theme-font, system-ui, sans-serif));
  font-size: 0.86rem;
  font-weight: 500;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder-title::after {
  content: "\00b7";
  margin-left: 0.5rem;
}
/* 放大查看器按钮(图片右上角,hover 显示) */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__viewer {
  position: absolute;
  top: 0.3rem;
  right: 0.3rem;
  border: 0;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  cursor: pointer;
  font-size: 0.9rem;
  line-height: 1;
  padding: 0.3rem 0.45rem;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1)),
    background var(--cm-transition-fast, 120ms cubic-bezier(0.22, 1, 0.36, 1));
  z-index: 2;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget:hover .cm-md-image-widget__viewer {
  opacity: 1;
  pointer-events: auto;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__viewer:hover {
  background: rgba(0, 0, 0, 0.65);
}
/* 图片源码编辑行(选中时显示在图片下方) */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__source-row {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 0.3rem 0.4rem;
  border-top: 1px solid var(--theme-border, currentColor);
  background: var(--theme-surface, transparent);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__source-row[hidden] {
  display: none;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__source {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--theme-border, currentColor);
  border-radius: 4px;
  background: var(--theme-bg, #fff);
  color: var(--theme-text, currentColor);
  font-family: var(--theme-mono-font, ui-monospace, monospace);
  font-size: 0.82em;
  line-height: 1.4;
  padding: 0.25rem 0.4rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--source-invalid .cm-md-image-widget__source {
  border-color: #d33;
}
/* 放大查看器浮层样式已迁出：
   原 \`.cm-md-image-viewer*\` 规则挂在 React 宿主 div 上，
   而浮层是 \`document.body\` 的子节点 ⇒ 规则永不匹配（浮层长期“全裸”，见 PR 的 fix commit）。
   现由 \`@md-editor/editor\` 的 \`media-viewer/styles.ts\` 自持注入
   （无祖先前缀 \`.cm-md-media-viewer*\`）。改动此块前请先读
   docs/agent/architecture/markdown_syntax_plugin_architecture.md。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder-alt {
  display: block;
  max-width: 100%;
  align-self: center;
  overflow: hidden;
  color: var(--theme-text, currentColor);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget__placeholder-source {
  display: block;
  flex-basis: 100%;
  width: 100%;
  margin-top: 0;
  padding-top: 0;
  overflow: hidden;
  color: var(--theme-control-subtle, var(--theme-muted, currentColor));
  font-family: var(
    --theme-mono-font,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Monaco,
    Consolas,
    monospace
  );
  font-size: 0.88em;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--failed {
  width: 100%;
  min-width: 0;
  justify-content: flex-start;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--failed.cm-md-image-widget--selected {
  outline: 0;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-image-widget--failed.cm-md-image-widget--selected .cm-md-image-widget__placeholder {
  padding-left: 0.65rem;
  border-left: 2px solid var(--theme-primary, currentColor);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-thematic-break-widget {
  display: flex;
  align-items: center;
  /* 不用 border-box：统一间距由核心层（block-replacement.ts）以 **padding** 交付，
     而 padding 必须计进 border-box 才算入 CM6 高度图。若在此声明 border-box，
     1.85rem 会把那 2×8px padding 吃回去（间距消失），且高度图依旧漏算 ⇒ 点击偏行。 */
  box-sizing: content-box;
  width: 100%;
  /* 这里只是"符号本体"（那根线）的高度，不含统一间距。 */
  height: 1.85rem;
  /* 垂直间距不在本 widget 声明：分割线属于"符号型块"（data-md-block-category="symbol"），
     由 renderer 核心层 block-replacement.ts 统一提供（--theme-block-symbol-gap）。
     在此写间距会覆盖统一规则，导致逐 widget 硬编码。 */
  cursor: pointer;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-thematic-break-widget::before {
  content: "";
  display: block;
  width: 100%;
  border-top: 1px solid var(--theme-border, currentColor);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-thematic-break-widget--selected {
  outline: 2px solid var(--theme-focus-ring, var(--theme-accent, currentColor));
  outline-offset: -2px;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget {
  box-sizing: border-box;
  position: relative;
  /* 表格默认撑满正文列：与段落同宽，视觉上不是一个“小块”。
     宽度不足时由内层 viewport 承接横向滚动（见 table-css.ts）。 */
  width: 100%;
  max-width: 100%;
  /* 手柄与行操作菜单溢出到表格外侧，wrapper 本身绝不可成为滚动容器。 */
  overflow: visible;
  margin: 0;
  /* 无外框（DESIGN.md §6 / 终版原型 v4）：边界只由横向发丝线表达，
     圆角仅用于 selected 态的 outline 形状。 */
  border: 0;
  border-radius: var(--theme-radius-base, 6px);
  cursor: default;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-table-widget--selected {
  outline: 2px solid var(--theme-primary-soft, var(--theme-primary, currentColor));
  outline-offset: 2px;
}
`;
