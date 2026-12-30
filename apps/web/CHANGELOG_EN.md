# Changelog - Web Playground

## 0.7.0 - 2026-12-30 (#358, #381, #383, #385, #388, #390, #401, #405, #407, #420, #422, #424, #429, #443)

- Reworked AI settings and writing capabilities: a Cloud AI switch, OpenAI/Anthropic/Google protocols, quick presets, connection testing, writing capabilities that progressively disclose with the switch, and an activation glow when enabled (with reduced-motion and reduced-transparency fallbacks).
- Non-AI settings sections now use progressive disclosure and expand only fields relevant to the current choices; the shortcuts page gains grouped sections, search by feature or shortcut, changed markers, and reset.
- Edit simple scalar YAML frontmatter properties (string, number, boolean, null) inline in WYSIWYG while preserving quotes, comments, key order, and surrounding source; complex YAML stays in raw source editing.
- Edit static MDX Callout title/type literal properties in WYSIWYG while preserving source and quoting; dynamic expressions and module boundaries stay source-only.
- Added footnote previews and navigation: hover or select a footnote reference to preview its definition, jump to the definition and return to the reference while preserving selection direction and undo history; warn on missing or conflicting definitions and arbitrate Tab/Esc.
- Improved Markdown editing and fidelity: render and round-trip backslash, double-space, and `<br>` hard breaks; table cells support Shift+Enter breaks, lossless commits, and per-cell undo, with fixed table selection paste and preserved overflow source bytes; more reliable Enter splitting for quote continuations, quotes inside lists, and hard-break boundaries; fixed task checkbox styling, focus, undo viewport, and duplicate bullets; improved link destination decoding and protocol checks, hidden reference definitions, ordered lists starting at 0, and single/double-tilde strikethrough.
- Refined the Tab/Esc hints and out-of-viewport placement bar for inline AI completions and suggestions, eliminating line-height shifts and supporting Paper/Charcoal plus reduced-motion and reduced-transparency settings; fixed refreshed suggestion and Mermaid copy after language changes, focus order for media viewers and nested dialogs, and fence-language routing for graphical editing shortcuts.
- Reworked Web file opening, saving, and recovery: saves bind to the user-confirmed file handle and document revision, and clear the modified marker only after a confirmed write; edits during a write, document switches, denied access, or uncertain outcomes keep pending content; recover failed saves when the original is verified, keep exportable in-memory copies when identity is uncertain or the file changed externally, and reject creating files that already exist.
- Web rename now provides system file manager instructions: export unsaved edits first, rename in the system file manager, refresh, and reopen; the original is still verified before reopening, and saving stops with a notice if it changed or cannot be confirmed.
- Fixed menu/list hover and selected styling, localized the code block toolbar, auto-cleared the copy status, and added related copy in all four languages.

## 0.6.1 - 2026-12-10 (#353)

- The settings dialog picks up the same fix: field labels no longer collapse to one character per line, long hints such as Endpoint and the image asset directory stay on one line, and fixed-width controls are back to 220px

## 0.6.0 - 2026-12-09 (#350)

- The web editor now uses the same Paper & Ink visual system: a borderless sidebar, title bar, settings panel and command palette with restrained frosted overlays.
- Two new themes, Paper and Charcoal, with light, dark and follow-system switching; secondary text and code comments meet WCAG 2.1 AA contrast.
- Choose the prose font (including LXGW WenKai) and a 13–22 px size; fonts load on demand.
- Fix the font ID being written straight into `--theme-font`, which made fonts fall back silently.

## 0.5.3 - 2026-12-08 (#334)

- Sync core editor fixes for terminal blockquotes and lists: restore Enter/Backspace/Delete on the real trailing empty line, stop ArrowLeft/ArrowUp from selecting the whole block there, keep virtual trailing line state intact across Source/WYSIWYG mode switches, and fix Chinese IME composition candidate stalls on empty quote lines.

## 0.5.2 - 2026-12-07 (#329, #331)

- Link validation and reference extraction now share the same Markdown grammar, including plugin extensions, workspace-root absolute paths, candidate chains and permission-aware diagnostics.
- Large-document reference extraction no longer blocks typing.

## 0.5.1 - 2026-12-04 (#300, #311)

- Fix a crash when reopening the document find panel and reveal the replacement field when opening Replace.
- Use Cmd+/ or Ctrl+/ while the editor is focused to switch between Source and WYSIWYG while preserving pending input.

## 0.5.0 - 2026-11-23 (#298)

- Shortcuts now come from the single @md-editor/core keymap table: Cmd+B is bold again and the sidebar is Cmd+Shift+B (Cmd+B used to toggle the sidebar, which disagreed with the desktop app). The cheat sheet and the dispatcher read the same table instead of hard-coded chords.

## 0.4.1 - 2026-11-22 (#295)

- Fix MDX components rendering as HTML when the parser loads after the document opens, which previously never recovered.
- Fix anchor links for nested headings inside list items and blockquotes jumping to the wrong place, and outline entries whose ids did not match the exported HTML.

## 0.4.0 - 2026-11-19 (#261, #265, #275)

- Add graphical editing for Mermaid flowcharts and sequence diagrams. Drag to connect nodes, double-click to edit text or add nodes, and undo applied changes in one step.
- Fix missing selection highlighting on the first Select All after opening a WYSIWYG document with YAML frontmatter.

## 0.3.1 - 2026-11-14 (#226, #250, #254, #259)

- Sync core editor fix: resolve CodeMirror tile tree corruption caused by multiline Setext heading widgets
- Improve callout and GFM alert header editing and balance card padding
- Fix caret visibility in table cells
- Improve image insertion undo
- Refine UI visual style and layout details

## 0.3.0 - 2026-11-07 (#224)

- Plugin playground: new /playground/plugins page to browse plugins from a GitHub repository, try the selected plugin in an isolated sandbox (with example switching, enable/disable, source mode, undo and theme toggle), and copy an install link for the desktop app.

## 0.2.4 - 2026-11-04 (#213)

- Prevent CodeMirror geometry query errors during view updates with requestMeasure and defensive fallback.
- Unify official site and service domain endpoints to jiaqi.im.

## 0.2.3 - 2026-11-02 (#209)

- Out-of-viewport AI suggestion navigation with two-step Tab: accurately detect whether suggestions lie outside the visible screen viewport via DOM and pixel geometry, show floating frosted-glass indicators (press Tab to smooth-scroll and center, press Tab again to apply), and preserve suggestions via cursor anchor tracking.
- Filter out redundant identical edits: automatically prune suggestions where the proposed replacement matches the original document text.
- Editor kernel & typography optimizations: enhanced CodeMirror editor stability and formatting experience across WYSIWYG and Source modes.

## 0.2.2 - 2026-10-20

- Inline format markers (bold, italic, strikethrough, inline code) are now hidden by default and appear only when the caret or selection touches them. Turn on "Show inline format markers" in Appearance settings to always see them.

## 0.2.1 - 2026-10-17 (#159)

- Brings the CJK-friendly emphasis fix from desktop 0.13.2: bold/italic/strikethrough/highlight adjacent to CJK punctuation no longer degrade into literal text or mis-pair with later markers; the ==highlight== boundary rule now shares the same flanking logic as emphasis and strikethrough (non-CJK text is unaffected).

All notable changes to the Inkpoint Web Playground will be documented in this file.

## 0.2.0 - 2026-09-26 (#138, #140)

- Added full internationalization (i18n) support for Traditional Chinese and Japanese with a dropdown language selector and browser language detection
- Added multilingual showcase document presets with real-time locale switching and preview
- Fully localized sidebar, file tree, context menus, and preferences modal
- Enabled dynamic reactive hot-switching for inline AI ghost suggestion hints (Tab Accept · Esc Dismiss)

## 0.1.3 - 2026-09-25 (#128, #129, #130, #131, #132)

- Fixed: Tab in body text did not indent and moved focus out of the editor (now a two-space line indent with focus kept; Shift-Tab outdents; protected regions are untouched)
- Fixed: bare links, angle autolinks and reference-style links could not be edited or deleted
- New: Cmd/Ctrl + left click opens links in the system default browser (bare / angle / inline / reference-style; dangerous protocols rejected)

## 0.1.2 - 2026-09-18 (#90)

- Silenced success toast notifications for ordinary operations to optimize the immersive writing experience.

## 0.1.1 - 2026-09-18 (#88, #89)

- Fixed severe viewport jumps and cursor loss when toggling between WYSIWYG and Source modes in scrolled documents, achieving pixel-stable transitions.
- Fixed a phantom extra empty line rendered visually above thematic breaks (`---`) and cursor vertical drift.
- Fixed image zoom viewer button escaping to the top-right corner of the editor viewport, and hidden when preview is absent.
- Fixed unwanted blue text selection background rendered above thematic break block widgets.

## 0.1.0 - 2026-09-09

- Initial public release of Inkpoint Web Playground
- Built on a single CodeMirror 6 state stack isomorphic to the desktop app, with zero-latency switching between WYSIWYG and Source modes
- Built-in official MDX interactive components (Callout alerts, code syntax highlighting, GFM tables, task lists) out of the box
- Clean, full-width canvas design focusing purely on the writing experience without a file tree
- Top bar lightweight dark/light theme toggle and settings modal (100% aligned with desktop configuration options)
- Pure client-side integration with OpenAI-compatible APIs and DeepSeek via native fetch, supporting inline ghost text completions at the cursor
- Draft auto-persistence and accident recovery via localStorage
- Real-time table of contents (TOC) slide-over drawer with keyboard shortcut navigation
