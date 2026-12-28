export const propertyCss = String.raw`
.cm-md-editor .cm-md-frontmatter-properties {
  padding-inline-start: 0.8rem;
  border-inline-start: 1px solid var(--theme-hairline, currentColor);
  font-family: var(--theme-ui-font, inherit);
  font-size: 0.83em;
  line-height: 1.45;
  white-space: normal;
}
.cm-md-editor .cm-md-frontmatter-properties > summary {
  width: fit-content;
  max-width: 100%;
  padding: 0.25rem 0.5rem;
  border-radius: 0.375rem;
  color: var(--theme-muted, currentColor);
  cursor: pointer;
}
.cm-md-editor .cm-md-frontmatter-properties__body {
  padding: 0.25rem 0.5rem 0.5rem;
}
.cm-md-editor .cm-md-frontmatter-properties__body > p {
  margin: 0.25rem 0;
  color: var(--theme-muted, currentColor);
  overflow-wrap: anywhere;
}
.cm-md-editor .cm-md-property {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  align-items: baseline;
  gap: 0 0.5rem;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.cm-md-editor .cm-md-property__key {
  color: var(--theme-muted, currentColor);
}
.cm-md-editor .cm-md-property__edit {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}
.cm-md-editor :is(.cm-md-property__edit, .cm-md-property-button)[hidden] {
  display: none;
}
.cm-md-editor .cm-md-property__edit > input {
  box-sizing: border-box;
  flex: 1 1 8em;
  min-width: 0;
  max-width: 100%;
  border: 0;
  border-radius: 0.375rem;
  padding: 0.25rem 0.5rem;
  color: var(--theme-text, currentColor);
  background: var(--theme-bg-muted, transparent);
  font: inherit;
}
.cm-md-editor .cm-md-property__error {
  grid-column: 2;
  color: var(--theme-danger-text, currentColor);
}
.cm-md-editor .cm-md-property-button {
  justify-self: start;
  max-width: 100%;
  padding: 0.25rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--theme-text, currentColor);
  font: inherit;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.cm-md-editor .cm-md-property-button.cm-md-frontmatter-properties__source {
  margin-top: 0.25rem;
  color: var(--theme-muted, currentColor);
}
.cm-md-editor :is(.cm-md-property-button, .cm-md-frontmatter-properties > summary, .cm-md-property__edit > input):focus-visible {
  outline: 2px solid var(--theme-focus-ring, currentColor);
  outline-offset: 1px;
}
@media (hover: hover) and (pointer: fine) {
  .cm-md-editor :is(.cm-md-property-button, .cm-md-frontmatter-properties > summary):hover {
    background: var(--theme-control-hover, transparent);
  }
}
.cm-md-editor :is(.cm-md-property-button, .cm-md-frontmatter-properties > summary):active {
  background: var(--theme-control-active, transparent);
}
@media (prefers-reduced-motion: no-preference) {
  .cm-md-editor :is(.cm-md-property-button, .cm-md-frontmatter-properties > summary):active {
    transform: scale(0.98);
  }
}
`;
