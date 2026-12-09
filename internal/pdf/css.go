package pdf

import (
	"strconv"
	"strings"
)

// stylesheet renders the inline CSS of an exported document: the Inkpoint warm
// paper / graphite palette, typographic rules, print pagination, and nothing
// remote. There is no @import, no url() and no font download anywhere.
func (r *htmlRenderer) stylesheet() string {
	light := cssVarsBlock(&lightPalette, "    ")
	dark := cssVarsBlock(&darkPalette, "    ")

	var b strings.Builder
	b.Grow(8192)
	switch r.opts.Theme {
	case ThemeDark:
		b.WriteString("  :root {\n" + dark + "\n  }\n")
	case ThemeAuto:
		b.WriteString("  :root {\n" + light + "\n  }\n")
		b.WriteString("  @media (prefers-color-scheme: dark) {\n    :root {\n" + dark + "\n    }\n  }\n")
	default:
		b.WriteString("  :root {\n" + light + "\n  }\n")
	}
	b.WriteString(documentCSS(r.opts.FontSizePx, r.opts.MaxWidthPx))
	b.WriteString(cssLayout)
	b.WriteString(cssTypography)
	b.WriteString(cssBlocks)
	b.WriteString(cssTables)
	b.WriteString(cssAlerts)
	b.WriteString(cssMedia)
	b.WriteString(cssTOC)
	b.WriteString(cssPrint)
	return b.String()
}

// cssBase holds the reset and page shell.
const cssBase = `
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--ink-bg);
    color: var(--ink-text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
      "Noto Sans CJK SC", "Microsoft YaHei", Roboto, Helvetica, Arial, sans-serif;
    font-size: FONT_PX;
    line-height: 1.68;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  .ink-doc-wrap { display: flex; justify-content: center; gap: 3rem; padding: 3rem 1.5rem 5rem; }
  .ink-doc { width: 100%; max-width: MAX_PX; min-width: 0; }
  ::selection { background: rgba(138, 75, 42, 0.18); }
`

// cssLayout holds the optional table-of-contents rail.
const cssLayout = `
  @media (max-width: 1180px) {
    .ink-doc-wrap { display: block; padding: 1.75rem 1.25rem 4rem; }
    .ink-toc {
      position: static;
      max-height: none;
      border-right: 0;
      border-bottom: 1px solid var(--ink-rule);
      padding: 0 0 1rem;
      margin-bottom: 2.2rem;
    }
  }
`

// cssTypography covers headings, paragraphs and inline marks.
const cssTypography = `
  .ink-doc h1, .ink-doc h2, .ink-doc h3,
  .ink-doc h4, .ink-doc h5, .ink-doc h6 {
    color: var(--ink-heading);
    font-weight: 650;
    line-height: 1.28;
    margin: 2.1em 0 0.65em;
    letter-spacing: -0.011em;
    scroll-margin-top: 1rem;
  }
  .ink-doc h1 { font-size: 2.05em; margin-top: 0.4em; letter-spacing: -0.02em; }
  .ink-doc h2 { font-size: 1.55em; padding-bottom: 0.28em; border-bottom: 1px solid var(--ink-rule); }
  .ink-doc h3 { font-size: 1.28em; }
  .ink-doc h4 { font-size: 1.1em; }
  .ink-doc h5 { font-size: 1em; color: var(--ink-muted); }
  .ink-doc h6 { font-size: 0.92em; color: var(--ink-muted); text-transform: none; }
  .ink-doc p { margin: 0 0 1.05em; }
  .ink-doc a { color: var(--ink-link); text-decoration: underline; text-underline-offset: 2px; text-decoration-thickness: 1px; }
  .ink-doc a:hover { text-decoration-thickness: 2px; }
  .ink-doc strong { font-weight: 660; color: var(--ink-heading); }
  .ink-doc em { font-style: italic; }
  .ink-doc del { color: var(--ink-muted); }
  .ink-doc mark.ink-highlight {
    background: var(--ink-highlight-bg);
    color: var(--ink-highlight-fg);
    padding: 0.06em 0.16em;
    border-radius: 3px;
  }
  .ink-doc code.ink-inline-code {
    font-family: "SF Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
    font-size: 0.875em;
    color: var(--ink-inline-code-fg);
    background: var(--ink-inline-code-bg);
    padding: 0.12em 0.34em;
    border-radius: 4px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .ink-doc hr {
    border: 0;
    border-top: 1px solid var(--ink-rule);
    margin: 2.4em 0;
  }
  .ink-raw-html { opacity: 0.75; }
`

// cssBlocks covers quotes, code blocks, math and figures.
const cssBlocks = `
  .ink-doc blockquote {
    margin: 1.4em 0;
    padding: 0.15em 0 0.15em 1.1em;
    border-left: 3px solid var(--ink-quote-bar);
    color: var(--ink-quote-text);
  }
  .ink-doc blockquote p:last-child { margin-bottom: 0; }
  .ink-code-block {
    position: relative;
    margin: 1.5em 0;
    background: var(--ink-code-bg);
    border: 1px solid var(--ink-code-border);
    border-radius: 9px;
    overflow: hidden;
  }
  .ink-code-lang {
    display: block;
    padding: 0.5rem 0.95rem 0;
    font-family: "SF Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
    font-size: 0.72em;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-code-lang);
  }
  .ink-code-block pre, .ink-raw-html {
    margin: 0;
    padding: 0.85rem 0.95rem 1rem;
    overflow-x: auto;
    font-family: "SF Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
    font-size: 0.86em;
    line-height: 1.55;
    color: var(--ink-code-text);
    tab-size: 2;
  }
  .ink-code-block code { white-space: pre; }
  .ink-raw-html {
    display: block;
    margin: 1.2em 0;
    background: var(--ink-code-bg);
    border: 1px solid var(--ink-code-border);
    border-radius: 9px;
    color: var(--ink-muted);
  }
  .tok-keyword { color: var(--ink-tok-keyword); }
  .tok-string { color: var(--ink-tok-string); }
  .tok-comment { color: var(--ink-tok-comment); font-style: italic; }
  .tok-number { color: var(--ink-tok-number); }
  .tok-type { color: var(--ink-tok-type); }
  .tok-function { color: var(--ink-tok-function); }
  .tok-operator { color: var(--ink-tok-operator); }
  .tok-punctuation { color: var(--ink-tok-punctuation); }
  .tok-property { color: var(--ink-tok-property); }
  .tok-constant { color: var(--ink-tok-constant); }
  .tok-tag { color: var(--ink-tok-tag); }
  .tok-meta, .tok-invalid { color: var(--ink-tok-comment); }
  .ink-math-block {
    margin: 1.4em 0;
    padding: 0.9rem 1rem;
    background: var(--ink-math-bg);
    border: 1px solid var(--ink-math-border);
    border-radius: 9px;
    text-align: center;
    overflow-x: auto;
  }
  .ink-math-block.inline { display: inline-block; margin: 0; padding: 0; border: 0; background: none; }
  .ink-math-block.ink-math-error { background: var(--ink-math-error-bg); border-color: var(--ink-math-error-text); }
  .ink-math-error-detail { margin: 0.5rem 0 0; font-size: 0.8em; color: var(--ink-math-error-text); }
  .ink-math { max-width: 100%; vertical-align: baseline; }
  .ink-figure { margin: 1.6em 0; text-align: center; }
  .ink-figure img { max-width: 100%; height: auto; border-radius: 8px; }
  .ink-figure-missing { color: var(--ink-muted); font-size: 0.88em; }
  .ink-img-missing {
    display: inline-block;
    padding: 0.1em 0.4em;
    border: 1px dashed var(--ink-rule);
    border-radius: 4px;
    color: var(--ink-muted);
  }
  .ink-task { margin: 0 0.35em 0 0; vertical-align: -0.08em; accent-color: var(--ink-checkbox-fill); }
  .ink-fn-ref a { text-decoration: none; font-size: 0.78em; }
  .ink-footnote {
    margin: 1.4em 0;
    padding: 0.6em 0.9em;
    border-left: 2px solid var(--ink-rule);
    font-size: 0.9em;
    color: var(--ink-muted);
  }
  .ink-footnote-label { margin: 0 0 0.3em; font-weight: 600; }
`

// cssTables covers the GFM table card.
const cssTables = `
  .ink-table-wrap { margin: 1.5em 0; overflow-x: auto; }
  .ink-doc table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.94em;
    background: var(--ink-table-row-bg);
    border: 1px solid var(--ink-table-border);
    border-radius: 8px;
    overflow: hidden;
  }
  .ink-doc th, .ink-doc td {
    padding: 0.5em 0.75em;
    border-bottom: 1px solid var(--ink-table-border);
    border-right: 1px solid var(--ink-table-border);
    vertical-align: top;
    text-align: left;
  }
  .ink-doc th:last-child, .ink-doc td:last-child { border-right: 0; }
  .ink-doc tbody tr:last-child td { border-bottom: 0; }
  .ink-doc thead th {
    background: var(--ink-table-header-bg);
    color: var(--ink-table-header-text);
    font-weight: 640;
    white-space: nowrap;
  }
  .ink-doc tbody tr:nth-child(even) td { background: var(--ink-table-alt-bg); }
`

// cssAlerts covers the five GitHub alert cards.
const cssAlerts = `
  .ink-alert {
    margin: 1.4em 0;
    padding: 0.7rem 0.95rem 0.75rem;
    border-left: 3px solid var(--ink-alert-note-accent);
    border-radius: 6px;
    background: var(--ink-alert-note-bg);
  }
  .ink-alert-title {
    margin: 0 0 0.35em;
    font-size: 0.82em;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--ink-alert-note-title);
  }
  .ink-alert-icon { margin-right: 0.4em; }
  .ink-alert-body > :first-child { margin-top: 0; }
  .ink-alert-body > :last-child { margin-bottom: 0; }
  .ink-alert-note { border-left-color: var(--ink-alert-note-accent); background: var(--ink-alert-note-bg); }
  .ink-alert-note .ink-alert-title { color: var(--ink-alert-note-title); }
  .ink-alert-tip { border-left-color: var(--ink-alert-tip-accent); background: var(--ink-alert-tip-bg); }
  .ink-alert-tip .ink-alert-title { color: var(--ink-alert-tip-title); }
  .ink-alert-important { border-left-color: var(--ink-alert-important-accent); background: var(--ink-alert-important-bg); }
  .ink-alert-important .ink-alert-title { color: var(--ink-alert-important-title); }
  .ink-alert-warning { border-left-color: var(--ink-alert-warning-accent); background: var(--ink-alert-warning-bg); }
  .ink-alert-warning .ink-alert-title { color: var(--ink-alert-warning-title); }
  .ink-alert-caution { border-left-color: var(--ink-alert-caution-accent); background: var(--ink-alert-caution-bg); }
  .ink-alert-caution .ink-alert-title { color: var(--ink-alert-caution-title); }
`

// cssMedia covers inline SVG diagrams.
const cssMedia = `
  .ink-mermaid {
    margin: 1.6em 0;
    padding: 0.9rem;
    background: var(--ink-m-canvas-bg);
    border: 1px solid var(--ink-rule);
    border-radius: 9px;
    overflow-x: auto;
    text-align: center;
  }
  .ink-mermaid svg { max-width: 100%; height: auto; }
  .ink-mermaid-error {
    margin: 1.4em 0;
    padding: 0.8rem 0.95rem;
    background: var(--ink-math-error-bg);
    border: 1px solid var(--ink-math-error-text);
    border-radius: 9px;
  }
  .ink-mermaid-error-title { margin: 0 0 0.4em; font-weight: 700; color: var(--ink-math-error-text); }
  .ink-mermaid-error pre { margin: 0; overflow-x: auto; }
  .ink-mermaid-error-detail { margin: 0.4em 0 0; font-size: 0.82em; color: var(--ink-math-error-text); }
`

// cssTOC covers the optional outline rail.
const cssTOC = `
  .ink-toc {
    flex: 0 0 232px;
    align-self: flex-start;
    position: sticky;
    top: 3rem;
    max-height: calc(100vh - 6rem);
    overflow-y: auto;
    padding-right: 0.5rem;
    font-size: 0.86em;
    border-right: 1px solid var(--ink-rule);
  }
  .ink-toc-title {
    margin: 0 0 0.7em;
    font-size: 0.78em;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }
  .ink-toc ul { list-style: none; margin: 0; padding: 0; }
  .ink-toc li { margin: 0.22em 0; }
  .ink-toc a { color: var(--ink-muted); text-decoration: none; }
  .ink-toc a:hover { color: var(--ink-link); }
  .ink-toc-l1 { padding-left: 0.85em; }
  .ink-toc-l2 { padding-left: 1.7em; }
`

// cssPrint keeps printed pages readable and avoids orphaned cards.
const cssPrint = `
  @media print {
    body { background: #ffffff; color: #111111; font-size: 10.5pt; }
    .ink-doc-wrap { display: block; padding: 0; }
    .ink-doc { max-width: none; }
    .ink-toc { display: none; }
    .ink-doc h1, .ink-doc h2, .ink-doc h3, .ink-doc h4 { break-after: avoid-page; page-break-after: avoid; }
    .ink-code-block, .ink-math-block, .ink-mermaid, .ink-table-wrap, .ink-alert, .ink-doc figure {
      break-inside: avoid; page-break-inside: avoid;
    }
    .ink-doc table { page-break-inside: auto; }
    .ink-doc thead { display: table-header-group; }
    .ink-doc a { color: #1f4468; }
  }
`

// documentCSS substitutes the caller's font size and column width into the
// static CSS constants.
func documentCSS(fontPx, maxWidthPx int) string {
	repl := strings.NewReplacer(
		"FONT_PX", strconv.Itoa(fontPx)+"px",
		"MAX_PX", strconv.Itoa(maxWidthPx)+"px",
	)
	return repl.Replace(cssBase)
}
