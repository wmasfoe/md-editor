/**
 * @file directive-css.ts
 * @description 容器指令 / Admonition（渲染器自持样式片段，由 `index.ts` 汇总注入）。
 *
 * 选择器带 `.cm-md-editor.cm-editor` scope 前缀（该 class 由渲染器经
 * `EditorView.editorAttributes` 挂到 `.cm-editor` 上），特异性 (0,2,0) 与
 * CodeMirror 自带 `baseTheme` 的 `.<id> .cm-*` 平级，靠注入顺序取胜。
 * 所有 `var(--theme-*)` 均带 fallback。
 */

export const directiveCss = String.raw`
Container Directive (Admonition) Styling
   ───────────────────────────────────────────────────────────── */
/* 左直右圆（DESIGN.md §2.2-4 / §6）：左侧竖线必须 100% 笔直。
   上下圆角只给右侧一半（首行 top-right、尾行 bottom-right），左侧上下角恒为 0，
   因此这条 2.5px 的 border-left 从首行到末行是一根毫无弯钩的直边。
   圆角数值跟随主题几何（--theme-radius-base），缺省 10px 与终版原型 v4 一致。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert {
  padding-left: 1rem;
  padding-right: 1rem;
  border-left: 2.5px solid var(--directive-border, var(--theme-primary, #9b2c3e));
  background-color: var(--directive-bg, var(--theme-primary-soft, rgba(155, 44, 62, 0.06)));
  box-sizing: border-box;
  /* 每一行都必须从「零圆角」起算：卡片行同时带 .cm-md-block-line--quote
     （普通引用块的 0/10/10/0），若不在更高优先级上重置，首行会带下右圆角、
     次行带上右圆角，两行右缘交界处就会出现内凹小缺口。
     右侧圆角只由下面的 --first（top-right）与 --last（bottom-right）给。 */
  border-radius: 0;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line--first, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--first {
  border-top-left-radius: 0;
  border-top-right-radius: var(--theme-radius-base, 10px);
  padding-top: 0.75rem;
  padding-bottom: 0.25rem;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line--last, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--last {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: var(--theme-radius-base, 10px);
  padding-bottom: 0.75rem;
}
/* The hidden closing fence is a boundary, not an extra empty body line.
   Keep its padding for the card's inset; restore a normal line when editing it. */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive-line--footer-hidden {
  font-size: 0;
  line-height: 0;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--empty {
  min-height: 0.4rem;
  line-height: 0.8;
}
/* 语义色阶（DESIGN.md §3.2）：一律经 --theme-* 注入，随宣纸/炭焙自动调和，
   禁止硬编码 GitHub 高饱和色。fallback 取同一色阶的温润纸墨默认值。 */
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--info, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--note, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--note, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--info {
  --directive-border: var(--theme-info, #2e5c7a);
  --directive-bg: var(--theme-info-bg, rgba(46, 92, 122, 0.07));
  --directive-color: var(--theme-info, #2e5c7a);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--tip, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--tip {
  --directive-border: var(--theme-tip, #2f6b4b);
  --directive-bg: var(--theme-tip-bg, rgba(47, 107, 75, 0.07));
  --directive-color: var(--theme-tip, #2f6b4b);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--important, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--important {
  --directive-border: var(--theme-important, var(--theme-primary, #9b2c3e));
  --directive-bg: var(--theme-important-bg, var(--theme-primary-soft, rgba(155, 44, 62, 0.06)));
  --directive-color: var(--theme-important, var(--theme-primary, #9b2c3e));
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--warning, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--warning {
  --directive-border: var(--theme-warning, #9c631c);
  --directive-bg: var(--theme-warning-bg, rgba(156, 99, 28, 0.08));
  --directive-color: var(--theme-warning, #9c631c);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--danger, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive--caution, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--danger, .cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-alert--caution {
  --directive-border: var(--theme-danger-text, #b53333);
  --directive-bg: var(--theme-danger-bg, rgba(181, 51, 51, 0.09));
  --directive-color: var(--theme-danger-text, #b53333);
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive__header-content {
  /* Keep the widget inside CM's text line: block flex creates extra line boxes
     around the cursor buffers and makes source disclosure collapse the header. */
  display: inline-flex;
  vertical-align: top;
  width: 100%;
  box-sizing: border-box;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.88em;
  font-weight: 600;
  letter-spacing: 0;
  line-height: inherit;
  color: var(--directive-color, var(--theme-primary, #9b2c3e));
  user-select: none;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive__icon-wrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: currentColor;
  flex-shrink: 0;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive__title {
  color: currentColor;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-marker--directive {
  color: var(--theme-marker-dim, var(--theme-muted, #8c959f));
  font-family: var(--theme-mono-font, monospace);
  font-size: 0.9em;
}
.cm-md-editor.cm-editor.cm-md-editor--wysiwyg .cm-md-directive__footer-placeholder {
  display: inline-block;
  height: 0;
  width: 0;
}
/* ==========================================================================
`;
