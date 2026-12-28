/** The editor owns this Paper & Ink popover in every host. */
export const footnoteCss = `
.cm-md-editor .cm-md-footnote-layer {
  position: absolute;
  z-index: 20;
  width: max-content;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 8px;
  overflow: hidden;
  border-radius: 12px;
  /* Use a solid surface so underlying document text never shows through the card. */
  background: var(--theme-surface, Canvas);
  box-shadow:
    0 0 0 0.5px var(--theme-glass-border, var(--theme-hairline, transparent)),
    var(--theme-shadow, 0 12px 32px -10px color-mix(in srgb, CanvasText 16%, transparent));
  color: var(--theme-text, CanvasText);
  font: 400 13px/1.45 var(--theme-ui-font, -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif);
  transform-origin: top left;
}
.cm-md-editor .cm-md-footnote-layer[data-side="above"] {
  transform-origin: bottom left;
}
.cm-md-editor .cm-md-footnote-layer[data-side="right"] {
  transform-origin: center left;
}
.cm-md-editor .cm-md-footnote-layer--hover {
  animation: cm-md-footnote-pop-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes cm-md-footnote-pop-in {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1); }
}
.cm-md-editor .cm-md-footnote-layer[hidden],
.cm-md-editor .cm-md-footnote-layer [hidden] {
  display: none;
}
.cm-md-editor .cm-md-footnote-layer__body {
  min-height: 0;
  max-width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 2px 4px;
  user-select: text;
}
.cm-md-editor .cm-md-footnote-layer--return {
  padding: 2px;
  border-radius: 8px;
}
.cm-md-editor .cm-md-footnote-layer__button {
  display: inline-flex;
  align-items: center;
  justify-content: start;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 2px 8px;
  min-width: 0;
  min-height: 32px;
  max-width: 100%;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--theme-text, CanvasText);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  text-align: start;
  transition: background-color 120ms ease-out, transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
}
.cm-md-editor .cm-md-footnote-layer--return .cm-md-footnote-layer__button {
  min-height: 24px;
  border-radius: 6px;
}
.cm-md-editor .cm-md-footnote-layer__button:hover,
.cm-md-editor .cm-md-footnote-layer__button:active {
  background-color: var(--theme-control-hover, var(--theme-bg-muted, Canvas));
}
.cm-md-editor .cm-md-footnote-layer__button:active {
  transform: scale(0.96);
}
.cm-md-editor .cm-md-footnote-layer__button:focus-visible {
  outline: 2px solid var(--theme-focus-ring, var(--theme-primary, currentColor));
  outline-offset: -2px;
}
.cm-md-editor .cm-md-footnote-layer__button kbd {
  color: var(--theme-muted, CanvasText);
  font: 400 11px/1.4 var(--theme-mono-font, ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cm-md-editor .cm-md-footnote-status {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
@media (prefers-reduced-transparency: reduce) {
  .cm-md-editor .cm-md-footnote-layer {
    box-shadow:
      0 0 0 0.5px var(--theme-hairline, transparent),
      var(--theme-shadow, 0 12px 32px -10px color-mix(in srgb, CanvasText 16%, transparent));
  }
}
@media (prefers-reduced-motion: reduce) {
  .cm-md-editor .cm-md-footnote-layer--hover {
    animation: none;
  }
  .cm-md-editor .cm-md-footnote-layer__button {
    transition: background-color 120ms ease-out;
  }
  .cm-md-editor .cm-md-footnote-layer__button:active {
    transform: none;
  }
}
`;
