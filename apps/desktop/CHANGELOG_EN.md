# Changelog

## 0.33.0 - 2026-12-30 (#417, #418, #419, #420, #421, #422, #423, #424, #426, #427, #428, #429, #431, #432, #434, #443)

- Pin frequently used commands in the command palette: toggle a pushpin with mouse or keyboard, show pinned commands once in a Pinned group in pin order for empty queries, and persist stable command IDs with settings.
- Added workspace full-text search in the sidebar: search file names and content across the open workspace (including unsaved drafts), with a case-sensitive toggle, keyboard navigation, in-result rename, return-to-origin navigation, and Cmd/Ctrl+Shift+F; results and focus stay stable across the first save and file changes.
- Full keyboard navigation for the sidebar file tree: arrow/Home/End focus movement, folder expand/collapse, inline create and rename, keyboard navigation for the in-page context menu, and focus restoration after mutations; refreshed tree indentation, MD/MDX icons, and selection styling.
- Added a session-scoped document edit lock: set the active document read-only from the title-bar More actions menu while preserving selection, scroll position, and undo history; blocks input, paste, task toggles, undo/redo, and in-flight async edits, and restores editing when unlocked.
- Edit simple scalar YAML frontmatter properties (string, number, boolean, null) inline in WYSIWYG while preserving quotes, comments, key order, and surrounding source; complex YAML stays in raw source editing.
- Edit static MDX Callout title/type literal properties in WYSIWYG while preserving source and quoting; dynamic expressions and module boundaries stay source-only, with faster incremental Callout projection validation.
- Added footnote previews and navigation: hover or select a footnote reference to preview its definition, jump to the definition and return to the reference while preserving selection direction and undo history; warn on missing or conflicting definitions and arbitrate Tab/Esc in lists, quotes, and tables.
- Refined the Tab/Esc hints on inline AI completions and suggestions with frameless micro-keycaps and light action labels, unified out-of-viewport hint material, eliminated line-height shifts, and supported Paper/Charcoal themes plus reduced-motion and reduced-transparency settings.
- Reduced startup cost by lazy-loading workspace search, link repair, settings, AI/style learning, and Sentry modules; fixed file-tree/search focus ownership, IME composition, first-save, and deletion/rename receipt races.

## 0.32.3 - 2026-12-27 (#414)

- Added a native Windows ARM64 installer with automatic updates. The native build avoids the overhead of x64 emulation.

## 0.32.2 - 2026-12-27 (#413)

- Added a native Windows ARM64 installer with automatic updates. The native build avoids the overhead of x64 emulation.

## 0.32.1 - 2026-12-27 (#412)

- The desktop app now checks the new download center first for updates, with the original address and GitHub available as fallback sources.

## 0.32.0 - 2026-12-27 (#401, #402, #403, #407)

- The title bar stays visible as you scroll. A red dot beside the file name appears only when there are unsaved changes.
- Improved pasting into selected table cells and fixed missed first keystrokes when inserting tables or MDX components.
- Restored natural-size Mermaid exports and improved print legibility in dark mode.
- Fixed theme and font size previews when reopening Settings.

## 0.31.0 - 2026-12-22 (#390)

- Added macOS hold-to-dictate: hold the trackpad or left mouse button for about half a second to start on-device speech input, release to insert and press Esc to cancel; punctuation and CJK/Latin spacing are added automatically while URLs, code spans and Markdown hard breaks are preserved; works in WYSIWYG and source modes, with language, permissions and trackpad haptics managed from the title-bar mic and Editor → Speech Input settings
- AI engines now use separate Cloud AI and Local AI switches, choosing the execution side from the switch combination and task capabilities without silently falling back across sides; writing capabilities, runtime, local models and writing preferences unfold progressively, enabling Local AI downloads the runtime on demand with cancel, timeout and retry, and turning it off offers cleanup of runtime, models and profile data
- Appearance, editor, updates, plugins and shortcuts settings now use progressive disclosure and only expand fields relevant to the current choices; shortcut settings on Desktop, Web and uTools gain grouped sections, search by feature or shortcut, changed markers and reset
- The AI engine activation glow now covers Desktop, Web and uTools and stays synchronized across the settings and editor windows; macOS uses WKWebView self-snapshots with single-pass WebGL RGB refraction for much lower overhead, with SVG, 2D, reduced-motion and reduced-transparency fallbacks preserved
- WYSIWYG mode renders and round-trips backslash, double-space and valid `<br>` hard breaks; table cells support Shift+Enter breaks, lossless commits and per-cell undo, overflow cells keep their original source bytes; Enter exits and splits for quote lazy continuations, quotes inside lists and hard-break boundaries are more reliable
- Markdown compiler and parser fidelity fixed: link destinations decode once with protocol checks, character references decode correctly, reference definitions stay hidden, ordered lists honor start 0, single/double-tilde strikethrough works, and automatic MDX mode activates only when needed
- Fixed WYSIWYG task-list interactions: checked and hover contrast in light/dark themes, stable checkbox size, baseline and hit area, focus moves to the editor on click, task-toggle undo/redo no longer scrolls the viewport back, and task items no longer show duplicate unordered-list bullets

## 0.30.0 - 2026-12-17 (#379, #378)

- Desktop installers no longer bundle the llama.cpp runtime and are much smaller; enabling local inference now offers an on-demand runtime component
- Added a Local inference runtime card in AI settings with version, download size and disk usage, plus download, cancel, update and confirmed delete
- Runtime downloads verify the signed manifest and SHA-256, support resume and safe extraction, and report clear errors; background style analysis skips quietly when the runtime is missing
- Existing local models are kept and work again once the runtime is installed

## 0.29.2 - 2026-12-12

- Rebuilt the collapsed sidebar: the panel slides out as one sheet and the edge handle fades in, with no flight path. Fixed the handle not appearing on the first hover, clicks on the left edge being ignored while the sidebar animates, and the resting hit zone swallowing clicks at the editor's left edge
- Collapse announcements and focus hand-back are reliable now: every collapse is announced, and focus no longer falls back to the top of the page when it sat on the title-bar collapse button, the drawer overlay or the edge handle; with no document open it lands on the edge handle
- Hover and keyboard-selected backgrounds are back in menus and lists: the title-bar "More actions" and document-metric menus highlight the active item again, and the current file-tree row, search hit and outline item show their selected capsule
- The current file row shows a visible focus ring when reached with the keyboard
- The code block toolbar is localised (Select / Copy / Copied / Copy failed) and the copy status clears itself after about 1.5 seconds
- The narrow-window drawer closes with Escape, and keyboard focus no longer escapes into the dimmed editor behind the overlay
- The image viewer's close button now sits below the title bar instead of covering the top-bar buttons
- The mode toggle announces the action only, without contradicting a pressed state
- Image assets can be renamed from the file tree, and the asset preview follows renames and deletes

## 0.29.1 - 2026-12-10 (#353)

- Settings field labels no longer collapse to one character per line; long hints such as Endpoint and the image asset directory stay on one line and fixed-width controls are back to 220px

## 0.29.0 - 2026-12-09 (#350)

- A new Paper & Ink visual system: the sidebar, title bar, settings window, command palette and welcome screen now share borderless quiet controls and restrained frosted overlays instead of glassy floating orbs.
- Two new factory themes, Paper and Charcoal, with light, dark and follow-system switching; secondary text, code comments and line numbers all meet WCAG 2.1 AA contrast.
- The sidebar is now full height, with the Files, Outline and Search icons on a single 44px top bar and edit-mode plus settings entries docked at the bottom.
- Drag to resize the sidebar (220–420 px); dragging below 140 px fades it left with a collapse hint, and only releasing collapses it.
- The hairline divider between sidebar and editor now runs the full height instead of breaking across the title bar and bottom dock.
- When the sidebar is collapsed, its toggle moves into the editor title bar and aligns with the macOS traffic lights.
- The settings window was rebuilt as Apple-style grouped inset cards: Appearance, Editor and AI now use segmented controls, soft switches and steppers, without extra outlines or a glass toggle.
- Closing settings now hides the window instead of destroying it, so reopening is instant and the theme and drafts are hydrated before the first frame — no more flash of the previous theme.
- Choose the prose font (including LXGW WenKai) and a 13–22 px size; fonts load on demand and apply identically on desktop, web and the uTools plugin.
- The command palette, outline popover, menus and confirm dialogs use restrained frosted material that follows the system reduce-transparency setting.
- Body typography refined: H1–H4 separate levels by size and spacing, blockquotes and callouts use a straight left rule without a hooked corner, code blocks gain a language and copy toolbar, and tables are framed.
- The welcome screen uses a paper wordmark and splits shortcut hints into individual keycaps.
- Fix typewriter mode pulling the viewport back to the caret after you scroll.
- Fix web and uTools writing the font ID straight into `--theme-font`, which made fonts fall back silently.

## 0.28.1 - 2026-12-08 (#334, #336, #337, #339)

- Add pointer-based file-tree drag moves and case-only renames.
- Moving or renaming rescans the affected Markdown links: references surface in a non-blocking review dialog, apply as a single version-checked transaction with rollback, and can be undone in one step.
- Fix Enter/Backspace/Delete being ignored on the real trailing empty line below terminal blockquotes and lists, and stop ArrowLeft/ArrowUp from selecting the whole block there.
- Fix the virtual trailing line not surviving Source/WYSIWYG round-trips, and change protection blocking Chinese IME candidate updates on empty quote lines.
- Restore the single sidebar mode toggle button in the desktop header so Files and Outline switch from one icon and the header title stays centered.
- Align desktop file-tree icon columns across sibling files and folders with a 16px per-level indent step and subtle 1px vertical indent guides inside expanded directories.

## 0.28.0 - 2026-12-07 (#329, #331)

- A document reference graph now lives in the main editor area: the workspace overview clusters files into folder circles and the local graph layers incoming and outgoing links by direction. Drag pans the canvas, wheel or trackpad gestures zoom with the pointer anchored, and every reference jumps to its exact source line.
- The title bar keeps the metric, outline and a new More-actions menu, and only shows an animated AI indicator while AI work runs.
- Fix reference jumps across workspace read boundaries, CRLF line endings and inserted lines.
- Fix large-document reference extraction blocking input.
- Fix link validation candidates and permission errors.

## 0.27.1 - 2026-12-06 (#328)

- Unify the settings page section hierarchy so group headings are easier to identify with consistent spacing between groups.
- Improve the narrow-window settings layout to avoid cramped forms and horizontally overflowing plugin content.

## 0.27.0 - 2026-12-06 (#317, #326, #325)

- Local MCP is opt-in under Settings → AI. After you approve, an external tool can read the current selection including unsaved text, or propose a replacement that lands as a single undoable edit.
- The settings window now relies on the top title alone, with single-line navigation labels and regrouped sections.
- Font size accepts typed values or one-step plus and minus buttons, and both editing modes share the same size.
- The update entry no longer covers the file name in narrow windows. Truncated file names keep their extension and reveal the full name on hover or focus.


## 0.26.0 - 2026-12-04 (#316, #318)

- Follow external edits to the current Markdown file. Clean documents refresh automatically, compatible edits merge while preserving undo history, and conflicts open for review. Inkpoint checks the disk version before saving to protect changes from other tools.
- Preview Chinese typography changes to spacing and common punctuation in the current selection. Apply or undo them in one step while preserving code, links, and metadata.

## 0.25.3 - 2026-12-01

- Fix a crash when reopening the find panel and reveal the replace row.
- Stop repeated errors after the opened folder is deleted.
- Error reports no longer include workspace paths.

## 0.25.2 - 2026-11-23 (#298)

- Shortcut defaults are now derived from the single @md-editor/core keymap table (fixing case drift between the settings panel and the core registry), and formatting chords reach the editor through resolveKeymaps so remapping, unbinding and backup aliases behave consistently.

## 0.25.1 - 2026-11-22 (#295)

- Fix MDX components rendering as HTML when the parser loads after the document opens, which previously never recovered.
- A plugin that fails to register can now be retried with the same id.
- Fix anchor links for nested headings inside list items and blockquotes jumping to the wrong place, and outline entries whose ids did not match the exported HTML.

## 0.25.0 - 2026-11-21 (#288)

- Edit Mermaid sequence diagrams with alt/else/loop fragments, including block conditions, plus autonumber, notes and activations.
- Fix low-contrast diagram menus in light themes.
- Fix the transparent viewer background that let document text show through.

## 0.24.0 - 2026-11-21 (#283)

- Faster typing on large documents: keystrokes no longer re-parse the whole document, so input latency drops noticeably.
- Drag across table cells to select them and copy the range as TSV.
- Drag table column edges to resize columns, fixing a resize handle that previously blocked every drag.
- Fix tables overflowing the editor with a horizontal scrollbar and the text column sitting off-centre.
- Fix headings and code blocks rendering as source on large documents.

## 0.23.4 - 2026-11-19 (#275)

- Fix missing selection highlighting on the first Select All after opening a WYSIWYG document with YAML frontmatter.

## 0.23.3 - 2026-11-18 (#274)

- Fix missing selection highlighting when selecting all in a newly opened WYSIWYG document on macOS.

## 0.23.2 - 2026-11-18 (#265)

- Keep Mermaid insertion at Markdown block boundaries and preserve sequence messages and undo history.
- Edit nested diagrams in source, connect nodes with the keyboard, and use full-width punctuation in labels.

## 0.23.1 - 2026-11-17 (#264)

- Fix Markdown files launching Inkpoint without opening the document on macOS, including cold starts, running apps and special-character paths, while preserving unsaved changes confirmation.
- Align supported Markdown extensions across the file tree and open and save dialogs.

## 0.23.0 - 2026-11-17 (#261)

- Add graphical editing for Mermaid flowcharts and sequence diagrams: drag to connect, double-click to rename, double-click empty canvas to add nodes, applied as one undoable edit

## 0.22.4 - 2026-11-14 (#258, #259)

- Fix CodeMirror tile tree corruption caused by multiline Setext heading widgets
- Ensure Sentry source maps are generated and uploaded on production releases

## 0.22.3 - 2026-11-14 (#252, #254)

- Manage external plugin command shortcuts in settings, including changing, disabling, and restoring bindings with conflict feedback.
- Edit callout and GFM alert headers as Markdown by clicking or navigating into them while preserving the keyboard column. A caret on the first header reveals its source when the document opens.
- Balance callout padding and header spacing, avoid height jumps when revealing source, and allow clicking the closing fence to edit it.

## 0.22.2 - 2026-11-13 (#250)

- Fix the invisible text caret when editing table cells.
- Improve image insertion with selection replacement and a single undo step; request a retry if the document changes during processing to protect newer edits.
- Improve save error handling by distinguishing validation failures before queueing from writes whose outcome cannot be confirmed.

## 0.22.1 - 2026-11-12 (#246)

- Fix Standard local model downloads when using the built-in catalog and correct the download size to about 4.7 GiB.

## 0.22.0 - 2026-11-09 (#230, #231, #232, #233, #234, #235, #236, #237, #238, #239)

- New: writing preferences (first version). Learn your writing habits from workspaces you open and use them for continuation and grammar fixes.
  - Off by default; learning uses the on-device Standard model only and never uploads your articles.
  - Learning runs silently in the background as a preemptible task while you are idle, so typing is never blocked; if Standard is missing you are told that style learning is on-device only and offered the download.
  - Three layers merge per dimension: your own preferences > the current workspace profile > the global profile.
  - Rules read as plain sentences such as "prefers short paragraphs", and each rule lists its source articles, which open on click.
  - Undo for folder recovery and clearing learning data are both available.
- New: "exclude from style learning" on the file tree. Right-click a file or folder and exclusion takes effect immediately.
  - Nothing is written into your workspace (no more .aiignore).
  - Excluded files appear only in the excluded list and no longer count as participating articles.
- New: preferences follow moved folders. When a folder is moved or renamed, preferences are recovered by content; success is announced and can be undone.
- Improved: rules only take effect after staying consistent across several rounds, so a one-off phrasing does not change your output.
- Improved: edits you make to accepted AI text count as extra evidence, while the accepted AI text itself is excluded so the model's wording is never learned as yours.
- Grammar fixes label habits and style separately: your habits are not reported as errors, and style suggestions are labelled "style" rather than "fix".
- Privacy boundaries: profiles and learning data stay on this device; using preferences with a cloud provider needs separate consent and sends only the rule text, never your articles; the Lite model does not use preferences.

## 0.21.2 - 2026-11-07 (#226, #227)

- External plugins in Settings now use the same cards, switches and status labels as built-in plugins, with load errors shown inside the card.
- Emoji icons, looping animations and heavy font weights are removed, and spacing, corner radii and shortcut keycaps are made consistent.

## 0.21.1 - 2026-11-07 (#225)

- Fix in-app updates:
  - Later no longer downloads and only skips the current run; a failed check reports up to date instead of erroring.
  - Downloads are time-bounded and retryable on failure.
  - The main window owns the update flow, fixing duplicate downloads and stale settings-window status.
- New: in-app updates on Linux.

## 0.21.0 - 2026-11-07 (#224)

- New: external plugins. Install community plugins from GitHub Releases without rebuilding the app.
  - Supports custom syntax, writing commands, templates, shortcuts and per-plugin settings.
  - The first install shows the source, version and digest and asks for confirmation; supports updates, rollback, disabling, and safe start with `--disable-external-plugins`.
  - See inkpoint-plugin-starter for plugin development.

## 0.20.0 - 2026-11-07 (#217, #218, #219, #220, #221)

- Smart paste: rich text copied from web pages and other sources is converted into clean Markdown (headings, lists, tables, and code blocks are preserved); IDE and plain-text pastes stay verbatim, hold Shift to paste as plain text; pasting a link over a selection wraps it as a Markdown link.
- Inline HTML block editing: double-click or the "Edit source" button expands the raw HTML in place, Mod-Enter / Esc collapses it; arrow keys only select the whole block, links in the preview open directly; HTML comments stay as muted source lines.
- Write below a trailing block: when a document ends with a table, HTML, or thematic break, you can keep writing right below it; that blank line is editing-only and is never written to the file.
- Shortcut adjustments: Open Folder moves to Mod-Alt-O to avoid clashing with the ordered-list shortcut; fixes the replace panel, formatting shortcuts outside the editor, and word-wise double-click drag; no stray caret when an atom block is selected.

## 0.19.3 - 2026-11-05 (#215, #216)

- Fix custom shortcuts and menu accelerator conflicts.
- Improve first-click caret positioning on collapsed inline markers.
- Honor the AI continuation toggle.
- Upload Sentry source maps on production release builds without shipping them.

## 0.19.2 - 2026-11-04 (#213)

- Prevent CodeMirror geometry query errors during view updates with requestMeasure and defensive fallback.
- Unify official site and distribution domain endpoints to jiaqi.im.

## 0.19.1 - 2026-11-02 (#209)

- Stabilized macOS native traffic lights during window resizing: unified window chrome origin to (9.0, 18.0) and removed dynamic jitter compensation.
- Resolved AI grammar correction (GEC) recursive loop on cloud models: added physical request cancellation via AbortSignal, bounded GEC inspection to current active paragraph, and introduced convergence fingerprint caching to prevent oscillating edit loops.
- Out-of-viewport AI suggestion navigation with two-step Tab: accurately detect whether suggestions lie outside the visible screen viewport via DOM and pixel geometry, show floating frosted-glass indicators (press Tab to smooth-scroll and center, press Tab again to apply), and preserve suggestions via cursor anchor tracking.
- Filter out redundant identical edits: automatically prune suggestions where the proposed replacement matches the original document text.

## 0.19.0 - 2026-11-01 (#205, #206, #207, #208)

- New: classic "Kami" paper and ink themes with a 3-layer style engine.
  - Added "Kami Light" (rice paper texture) and "Kami Dark" (ink wash) built-in themes.
  - Rebuilt styling into a 3-layer engine (base, theme, user override), with translucent ink-blue selection highlights meeting WCAG 2.1 AA/AAA contrast.
- New: Cursor-style Tab completion and next-edit prediction across the editor; contextual completions, corrections and rewrites can be triggered anywhere and accepted with Tab.
- Improved: local model scheduling and lifecycle. Silent cold-boot distillation and typing-pause inference loops are gone, outlines come from lightweight AST parsing, requests can be preempted by closing the TCP socket, and background llama-server processes are cleaned up on exit.
- Improved: typography and font live preview. Changing prose font, code font or size reflects immediately in the main window, with rollback on cancel and persistence on save.

## 0.18.0 - 2026-10-28 (#202)

- Draft Recovery (Hot Exit): Unsaved edits are now automatically preserved when the app exits; a banner appears at next launch allowing you to restore your drafts in one click or discard them.
- Document History & Snapshots: Added a history drawer with snapshot timelines, line-by-line diff comparisons, keyboard navigation, and one-click rollback to any previous version.
- Markdown Linting & Quick Fix: Integrated real-time Markdown style checks with diagnostic underlines and tooltips. Press ⌥⇧L to open the bottom diagnostic dock, and ⌥⇧F to batch auto-fix formatting issues (available in English, Chinese, Japanese, and Traditional Chinese).
- HTML & PDF Export: Added quick export actions in the title bar: export styled standalone HTML, generate native paginated vector PDF with clickable outlines, or copy rich text directly to the clipboard.
- Settings Overhaul: Reorganized settings into clean tabs and added a dedicated Shortcuts manager where you can customize lint shortcuts or reset them to defaults.

## 0.17.1 - 2026-10-25 (#201)

- Fix local model startup failures on macOS caused by missing runtime dependencies and dynamic library signature validation.

## 0.17.0 - 2026-10-25 (#199, #200)

- Add support for OpenAI-compatible services, Anthropic Claude, and Google Gemini in AI settings, with custom service URLs and models.
- Improve input validation and result handling for AI proofreading and continuation to reduce duplicate content, reasoning text, and misplaced suggestions.
- Fix failed desktop local-model requests and incorrect proofreading adapter use during continuation, and correct Lite model download verification metadata.

## 0.16.5 - 2026-10-24 (#193, #194, #196)

- Linux AppImage update information is stored in the ELF .upd_info section and shipped as a .zsync file, so the build no longer launches the app to read it.
- AppStream metadata validates with Ubuntu 22.04's appstreamcli.
- The Linux AppImage now includes AppStream metadata and zsync update information, and no longer bundles libwayland-client.so.0.
- The license is plain GPL-3.0-or-later, with no Apple App Store additional permission.

## 0.16.3 - 2026-10-24 (#191, #192)

- Fixed Linux AppImage launcher executable permissions and initial window title, and hardened headless X11 sandbox launch verification for Firejail and other sandboxed environments.

## 0.16.1 - 2026-10-23 (#190)

- Fixed Linux AppImage icon links pointing to the build machine, keeping application icons available after downloading or moving the app.

## 0.16.0 - 2026-10-23

- A "What's new" dialog now appears when a new version is detected, showing the version, date, linked PRs and a bullet list sourced from the same changelog as the website.
- Each version is announced once, and can be skipped: a skipped version is neither announced nor downloaded automatically.
- When a download finishes, the title bar switches to "Restart to update" with a single toast instead of a modal that interrupts writing.
- Update checks now run immediately at launch (previously after 30 seconds); automatic-download defaults are unchanged.
- Settings gained a dedicated Updates tab: version comparison, status, download progress, release notes, check/download/install-and-restart/skip actions, and auto-update toggles.
- The macOS app menu now opens a dedicated About Inkpoint window with the app icon, version, positioning, highlights and links to the website, changelog, GitHub and license; Windows and Linux can open it from the command palette or Settings.
- Release notes are now extracted from CHANGELOG by the release pipeline and written into the updater manifest and the GitHub release; a missing section aborts the release instead of shipping an update with no notes.

## 0.15.1 - 2026-10-22 (#182)

- Fixed in-document anchor links ([title](#anchor)) in WYSIWYG mode: clicking a TOC entry now jumps to the matching heading and places the caret.
- Anchors now tolerate the punctuation styles used by different TOC generators (、：（）？➔), as well as duplicate headings, case differences and percent-encoding.
- [Back to top](#) scrolls to the start of the document; an unresolved anchor only shows a toast and never moves the caret or edits the document.

## 0.15.0 - 2026-10-20 (#174, #175)

- Inline format markers (bold `**`, italic `*`, strikethrough `~~`, inline code) are now hidden by default and only appear when the caret or selection touches them — a cleaner reading surface.
- Prefer to see the raw symbols? Turn on "Show inline format markers" in Appearance settings; behavior is then identical to before.
- Nothing else changed: headings, links/images, tables, code blocks, lists, quotes, plus the mobile reader and Quick Look preview.

## 0.14.0 - 2026-10-19 (#173)

- Click a Mermaid diagram to view it enlarged: fit to width, wheel zoom, drag to pan, double-click to reset, Esc to close.
- Editing a diagram is now an explicit button (in the block toolbar and inside the viewer) instead of dropping into source mode on click.
- Fixed: the image zoom viewer's styles had never taken effect — images now share the diagram viewer.
- Fixed: clicking body text after scrolling could place the caret one line off.
- Viewer accessibility: the background is inert while open, and close/edit buttons are keyboard reachable.

## 0.13.2 - 2026-10-17 (#159)

- Fixed bold, italic, strikethrough and highlight failing when adjacent to CJK punctuation: patterns like `**"quote"**` no longer degrade into literal text or mis-pair with a later marker.

## 0.13.1 - 2026-10-17

- Fixed an extra blank line between a heading and the following table / HTML / MDX block: one source blank line now renders as one.
- Thematic-break-like blocks use a single spacing rule instead of per-widget values.
- Engineering (no behavior change): new `pnpm lint:structure` guard, `wysiwyg` reorganized by responsibility, three oversized modules split into clusters.

## 0.13.0 - 2026-09-26 (#135, #137, #138, #140)

- Added Japanese and Traditional Chinese UI, following the system/browser language by default.
- Sidebar, file tree, context menu, MDX component menu and toasts are fully localized.
- Inline AI completion hints are localized and switch without reloading the editor.
- Fixed language selection falling back to "System default" after saving.
- Fixed a rendering crash and selection-marker glitches caused by empty links in WYSIWYG.
- Sentry error reporting is off by default in development.

## 0.12.1 - 2026-09-25 (#134)

- Fixed: URL resolution issue in the desktop release workflow when optional build artifacts (such as Windows ARM64) are not present, preventing invalid directory URLs in installer script generation

## 0.12.0 - 2026-09-25 (#128, #129, #130, #131, #132)

- Fixed: pressing Tab in body text inserted no indentation and moved focus out of the editor. Tab now inserts a two-space line indent and keeps focus inside the editor; Shift-Tab outdents symmetrically. Inside block-level or protected regions (frontmatter, HTML, MDX) Tab is consumed but the text is left untouched
- Fixed: a directly typed bare link (e.g. `https://123.com`) could not be edited or deleted and showed an atom outline when the caret entered it. Angle autolinks `<https://…>` and reference-style links `[label][ref]` are editable and deletable in place again
- New: Cmd/Ctrl + left click opens links in the system default browser for all four forms — bare links, angle autolinks, inline `[label](URL)` and reference-style `[label][ref]` (the URL is resolved from its link definition). A plain click still places the caret so the text stays editable; dangerous protocols are rejected
- Product decision recorded: no Tab keyboard path into the code-block toolbar (sidebar and primary actions all have shortcuts), so Tab is always used for text indentation
- Docs: new "Editor interaction contracts" spec covering Tab ownership, link-like text and its open path, and local vs cloud media

## 0.11.0 - 2026-09-22 (#91, #92, #93, #94, #95, #96, #98)

- Fixed a one-line-height rendering gap between the toolbar and the code body of indented fenced code blocks (fence line prefixed with spaces, e.g. a ts language tag) in WYSIWYG mode, together with lost code card styling for code blocks nested in lists and blockquotes and a collapsed last visible code line in empty indented code blocks.
- Code block bodies no longer render structural indentation (fence indentation and list container indentation) and are left-aligned inside the card; when a code block is a child of an unordered/ordered list item the whole card is now inset to express nesting, and toolbar copy output matches what is displayed.
- Added installer download analytics: the Worker records application, platform, version, country and source, written asynchronously so downloads are never blocked.
- Improved the update flow: the app relaunches automatically after installing an update (with unsaved-document checks) and shows the release notes as soon as a new version is detected.
- Added Sentry error reporting, enabled by default and disableable in settings, collecting no PII and filtering document contents.
- Added application name, version, description, license and website links to the macOS About menu.

## 0.10.4 - 2026-09-18 (#90)

- Silenced success toast notifications on document save and optimized external transaction scheduling for editor image pasting.

## 0.10.3 - 2026-09-18 (#88, #89)

- Fixed severe viewport jumps and cursor loss when toggling between WYSIWYG and Source modes in scrolled documents, implementing screen offset anchoring and post-layout delta compensation for pixel-stable transitions and zero-drift round-trip memory.
- Fixed a phantom extra empty line rendered visually above thematic breaks (`---`) and cursor vertical drift, enforcing asymmetrical inclusivity contracts on block widget replacements.
- Fixed image zoom viewer button escaping to the top-right corner of the editor viewport by anchoring widget positioning, and hidden the button when image preview fails or is absent.
- Fixed an unwanted blue text selection background rectangle rendered above thematic break block widgets during atom selection.

## 0.10.2 - 2026-09-13 (#68)

- Fixed root directory switching and path separator compatibility in Windows file tree, supporting folder/file creation, renaming, and path copying on Windows.
- Fixed asset image preview protocol authorization and drive letter resolution on Windows.
- Added silent subprocess wrappers with CREATE_NO_WINDOW on Windows to prevent console window popups during external command execution.
- Aligned built-in local AI model manifests to official v1.3.1 releases with calibrated 64-bit SHA-256 integrity contracts.
- Improved Windows platform detection, supporting Windows installer download packages and PowerShell fallback update commands.

## 0.10.1 - 2026-09-10 (#56, #57, #58)

- Fixed an underlying DOM structure defect in WYSIWYG mode where the first header cell and first column cell in newly created tables could not be focused or edited, decoupling cell edit containers from atomic control handles.
- Fixed an issue where uncommitted content was lost when switching focus between multiple cells within a table, refining blur save granularity to individual cell boundaries.
- Added a flushPendingEdits synchronization mechanism to proactively flush uncommitted table edit data before switching render modes, saving documents, or dispatching commands, preventing any data loss.
- Fixed a noop error when AI continuation was in progress or when rapidly switching render modes, introducing concurrency re-entrancy protection and automatically aborting active AI streams upon mode switches.
- Fixed inconsistent modifier key labels across platforms and resolved an issue on macOS where Cmd+Option+T failed to bring up the insert table dialog, aligning cross-platform standards and adding native app menu items.

## 0.10.0 - 2026-09-10 (#54, #55)

- Added support for custom relative image storage paths (./ and ../) with ${filename} variable placeholders, improving cross-platform path adaptation and prompting for confirmation to create missing directories.
- Added keyboard shortcut (Cmd+Option+T / Ctrl+Alt+T) to bring up the insert table dialog, generating standard GFM Markdown tables at the cursor with one click.
- Added Rust native file system watchers with two-tier real-time file tree synchronization, achieving 0ms instant response for in-app actions and 300ms debounced hot-reloads for external changes while preserving directory expansion states.
- Optimized local AI model version updates with component-level SHA256 diffing and physical hard link reuse, saving over 90% of download bandwidth, and enhanced remote description sanitization.

## 0.9.0 - 2026-09-09 (#53)

- Added full internationalization (i18n) support, providing seamless switching between Chinese and English, automatic system locale detection, and reactive state management.
- Refactored native application menus (macOS / Windows) for dynamic internationalization, applying language changes instantly.
- Localized the settings modal and multi-platform UI, supporting bilingual titles and descriptions for official plugins.
- Fixed cursor asymmetry and jumping when clicking inline math formulas, calibrating widget coordinate mapping and fallback handling.
- Fixed potential text selection artifacts after switching documents, enforcing DOM selection isolation at renderer document boundaries.

## 0.8.3 - 2026-09-07

- Added desktop MDX component insert dialog and programmatic cursor insertion support.
- Removed redundant native Win32 menu bars on Windows and Linux windows, maintaining a clean unified design.
- Integrated official syntax plugins (highlight, Callout, math, Mermaid) into the official website Showcase editor.
- Decoupled showcase header copy on the official website and refined visual presentation.

## 0.8.2 - 2026-09-07 (#52)

- Added official text highlight plugin (==highlight==) with native rendering:
  - Powered by Lezer @lezer/markdown delimiter pairing algorithm, following Obsidian and Typora de facto standards.
  - Accurately supports punctuation and whitespace lookaround rules, triple-equal sign isolation, and nested bold/italic formatting.
  - Supports Mod-Shift-h shortcut for in-place wrapping and unwrapping, integrating naturally with formatting commands.
  - Added highlight rendering support to static export and macOS Quick Look preview.
  - Enabled by default on Desktop and Web (defaultEnabled: true).
  - Added dedicated high-precision vector SVG highlighter icon in desktop settings, supporting live hot-reload without restarts.

## 0.8.1 - 2026-09-07 (#51, #50)

- Added modular plugin enable/disable management:
  - Toggle LaTeX math, Mermaid diagrams, and container directives on demand in settings.
  - Powered by CodeMirror 6 Compartments for runtime hot-reloads without DOM destruction, preserving cursor position and undo history.
  - Safely falls back to CommonMark standard code presentation when plugins are disabled.
- Refined plugin settings UI and visual interactions:
  - Adopted OpenDesign & Claude Design compact aesthetic with cleaner information hierarchy.
  - Official badges styled with emerald micro-capsule indicators and vector shield icons.
  - Custom switch toggles with subtle drop shadows, smooth transitions, and full accessibility (a11y) support.
  - Added "More plugins in development" teaser cards at the bottom for upcoming mind maps and flowcharts.
- Optimized website changelog presentation and PR linkage:
  - Supported nested lists and direct links to associated Pull Requests in website release notes.
  - Enhanced SSR rendering and fallback error boundaries for model update logs.

## 0.8.0 - 2026-09-07 (#49)

- Added native LaTeX math formula support:
  - Fast typesetting and rendering of inline formulas (`$E=mc^2$`) and block formulas (`$$...$$`) via KaTeX.
  - Supported standard code block syntax (```math and ```latex).
  - Implemented false-positive avoidance rules to prevent currency symbols (e.g. `$100 and $200`) from being incorrectly parsed.
  - In-place click-to-edit in WYSIWYG mode to inspect and edit formula source at any time.
- Added Mermaid diagram visualization support:
  - Native rendering of flowcharts, sequence diagrams, state diagrams, and other standard Mermaid charts.
  - On-demand asynchronous loading with zero initial bundle overhead; isolated error fallback cards for syntax errors.
- Optimized composite layout nesting:
  - Seamlessly supported math formulas and diagrams nested within blockquotes and list items with clean border alignment.

## 0.7.2 - 2026-09-07 (#48)

- Enhanced macOS Quick Look extension association and seamless activation:
  - Declared standard Markdown UTI mappings (net.daringfireball.markdown, etc.) in file associations so macOS automatically routes Markdown documents to the Quick Look extension.
  - Added silent background registration and fallback activation upon application startup, ready immediately after updates without manual system settings toggling.

## 0.7.1 - 2026-09-07 (#48)

- Added macOS native Quick Look preview support:
  - Select Markdown files (.md / .markdown) in Finder and press Space for instant, high-quality offline previews aligned with the Inkpoint editor.
  - Built as a pure native App Extension (InkpointQuickLook.appex) with a lightweight standalone renderer, opening in milliseconds with 2MB protection limits.
  - Visual styling strictly matches Inkpoint WYSIWYG formatting: light inline syntax markers, vector callout cards, and syntax highlighting.
- Decoupled and unified core rendering infrastructure:
  - Extracted @md-editor/editor/static subpath for Quick Look and future document static exports (PDF/images).
  - Extracted callout vector icons and language mappings into DOM-independent pure data modules for Headless, JSC, and Node.js environments.

## 0.7.0 - 2026-09-06 (#46)

- Added Web Playground: experience Inkpoint WYSIWYG Markdown editing and themes directly in the browser without installing desktop clients, featuring identical keyboard shortcuts and settings panels.
- New syntax plugin architecture: decoupled custom syntax extensions (e.g. ::: tip container directives) into @md-editor/syntax-plugins, supporting runtime installation with smart separation between visual decorations and AST syntax plugins.
- Complete official website refresh with interactive demos:
  - In-memory lightweight Live Editor on the homepage for visitors to test formatting and typing directly.
  - Interactive local AI showcase demonstrating Tab completion and Esc rejection.
  - Streamlined download hub and visual storytelling.
- Cursor navigation improvements for blockquotes and GFM alerts:
  - Fixed cursor jumping when pressing ArrowUp from below a blockquote, landing accurately on the last line.
  - Fixed callout headers to prevent expanding into raw syntax markers during editing.
  - Fully concealed > quote markers in WYSIWYG mode for cleaner visual presentation.
- Open-source governance improvements:
  - Structured GitHub Issue templates (Bug reports, feature requests, RFC architecture proposals, documentation improvements).
  - Added Pull Request template with semantic color-coded labels.
  - Enforced Conventional Commits and automated pre-push verification hooks.

## 0.6.3 - 2026-09-04 (#44)

- Improved symbol auto-pairing experience: no longer forcibly inserts duplicate closing symbols when typing backticks or parentheses; consecutive triple backticks can now be typed directly. Selected text can still be wrapped with one keystroke.
- Fixed code block deletion: selecting text across code blocks cleanly selects the entire block; pressing Delete cleanly removes the block without freezing.
- Aligned code block selection styling: selecting all text within a code block aligns highlight backgrounds neatly across lines, removing unwanted blue bars at the bottom.
- Fixed mouse drag selection offset: resolved vertical cursor drift during drag selection for pixel-accurate text highlighting.

## 0.6.2 - 2026-09-04 (#43)

- Optimized text selection highlights: background highlights fit font size and line height accurately without unwanted vertical padding.
- Fixed multi-line selection overflow: drag-selecting text across lines restricts highlights to the text container without spilling into left/right margins.
- Tidier paragraph typography: removed leading paragraph icons to ensure clean, aligned text margins.

## 0.6.1 - 2026-09-04 (#42)

- Upgraded local AI writing model: integrated latest Qwen3 local models for more accurate grammar correction, inline continuation, and summarization.
- Eliminated unwanted thinking traces: disabled chain-of-thought outputs, removing <think> tags for faster, lower-power ghost text generation.
- Resolved typing conflicts: typing immediately cancels ongoing AI requests for smoother keystroke responsiveness.
- Fixed duplicate summarization on document open: optimized background scheduling to prevent sending two duplicate distillation requests when opening files.
- Fixed intermittent "AI request failed" errors: bundled missing runtime dynamic link libraries for reliable offline startup.

## 0.6.0 - 2026-09-02 (#41)

- Added progressive rolling refine distillation for long documents, enabling local models to generate rolling contextual summaries based on headings and notes for more coherent text continuations.
- Supported zero-block keystroke FIM injection: distillation runs completely asynchronously without interrupting active writing flows.
- Implemented three-state GEC grammar error correction routing (<|task_gec_mixed|>, <|task_gec_zh|>, <|task_gec_en|>) based on text language.
- Aligned GEC prompt formats with model pre-training: removed System Prompt injection for GEC tasks to prevent topic drift.
- Introduced GBNF grammar-constrained sampling, strictly restricting SLM outputs to compact tuple JSON Diffs.
- Implemented atomic model replacement pipeline with staging files and SHA256 checksums, ensuring previous models remain available upon cancellation or failure.

## 0.5.1 - 2026-09-01 (#40)

- Integrated edge-customized small language models (md-editor-models v1.0.0: Lite 0.5B and Standard 1.5B) for fully offline, fast local inference.
- Supported ChatML prompt templates and custom task control tokens.
- Implemented compact tuple JSON Diff parser with Unicode Code Point absolute coordinate conversions.
- Established three-tier positioning correction (exact match -> sliding window fuzzy anchor -> silent drop) to filter out redundant identity replacements.
- Implemented concurrent Diff rendering with sequential Tab accept / Esc reject interactions, automatically shifting coordinates for subsequent pending items.
- Isolated AI request triggers during interaction and tuned debounce delays (local 650ms, cloud 1000ms).
- Fixed occasional sync failure dialogs on multi-tab accepts or no-op edits.
- Hardened CodeMirror 6 floating widget event bubbling and accessibility attributes.

## 0.5.0 - 2026-08-31 (#39)

- Added offline local AI writing assistance: built-in Lite (0.5B), Standard (1.5B), and Pro placeholder model tiers for completely disconnected execution.
- Added automatic hardware spec detection (CPU architecture, core count, physical RAM) with intelligent model tier recommendations.
- Added discrete switch toggles for each model card with exclusive activation semantics.
- Provided discrete local model lifecycle management: on-demand single model downloads, SHA256 verification, deletion, and read-only update checks.
- Implemented two-stage input proofreading pipeline: prioritization of grammar/polishing diffs on typing pauses, followed by low-saturation gray Ghost Text continuations when error-free.
- Supported resident llama.cpp runtime with 5-minute idle memory cleanup, balancing responsiveness with system resources.

## 0.4.6 - 2026-08-31

- Added common Markdown formatting shortcuts (Mod-B bold, Mod-I italic, Mod-D strikethrough, Mod-E inline code, Mod-Shift-U/O lists, Mod-Shift-Q quotes).
- Supported Smart Link Paste (pasting URLs onto selected text creates Markdown links) and selection bracket wrapping.
- Supported Smart Pairs (auto-closing symbols, step-over closing brackets, backspace pair deletion).
- Added Apple Liquid Glass styled floating find & replace panel (Mod-F, supporting case/whole-word/regex matching and replace all).
- Supported cursor-aware clipboard image pasting onto the active line.
- Optimized WYSIWYG interaction flows: double enter on empty lists/quotes exits blocks, Tab on the last table cell inserts a new row.
- Calibrated heading hierarchy scaling and ATX marker clarity, removing redundant H1-H6 badges.
- Introduced Apple Liquid Glass segmented controls and interactive animations on the website.
- Fixed desktop favicon SVG assets and smart pair step-over boundary checks.

## 0.4.5 - 2026-08-28

- Fixed Chinese font LXGW WenKai rendering issue on the official website.
- Added English and Chinese language switching on the website with browser locale auto-detection.
- Redesigned official website with Apple-grade 3D immersive parallax scrolling and desktop editor showcase.
- Redesigned desktop file tree UI: Apple HIG floating pill nodes, classic folded paper/tab folder icons, and active file highlight indicators.

## 0.4.4 - 2026-08-27 (#37)

- Fixed Ctrl+S file saving shortcut on Windows.
- Fixed Windows in-app updater failure where only curl commands were shown, now offering PowerShell fallback commands.
- Fixed "Copy Absolute Path" in file tree context menu on Windows.

## 0.4.3 - 2026-08-27 (#36)

- Fixed console window popup on Windows startup.
- Fixed file open/save errors caused by Tauri v2 Scope state anomalies on Windows.

## 0.4.2 - 2026-08-27 (#35)

- Added Linux (x86_64 / aarch64) support with AppImage and DEB packages.
- Added Windows (x64 / arm64) support with NSIS Setup installers.
- Added one-line terminal install scripts (macOS/Linux curl and Windows PowerShell irm).
- Added multi-platform download and architecture navigation to website and install docs.
- Established automated multi-platform CI build, verification, and Release publishing workflows.

## 0.4.1 - 2026-08-27 (#34)

- Fixed in-place source editing for empty images ![]() in WYSIWYG mode.
- Fixed single-bracket text like [1] being misidentified as reference links.

## 0.4.0 - 2026-08-27 (#32)

- Migrated to new in-house CodeMirror 6 editor engine, unifying around a single Document stream model and single View architecture.
- Supported sub-millisecond lossless switching between WYSIWYG and Markdown Source modes.
- Full CommonMark and GFM specification support (tables, code block line numbers, folds, quotes, task lists).
- Supported official MDX syntax and custom component placeholder rendering.
- Added block-level gutter controls (folding, heading level switcher, floating block menu, drag reorder handles) with paper-like typography.
- AI writing assistant and proofreading (native Ghost Text inline completions, Tab acceptance, Diff previews).
- Bidirectional outline navigation (header dropdown and sidebar TOC with smooth scrolling and cursor synchronization).

## 0.3.19 - 2026-07-15

- Added inline syntax markers in WYSIWYG mode.
- Optimized default theme colors.
- Optimized file structure.

## 0.3.18 - 2026-07-12

- Fixed dark mode bugs; fixed settings menu persistence issue.

## 0.3.17 - 2026-07-11

- Improved blank space clicking and horizontal divider interactions in WYSIWYG editing.

## 0.3.16 - 2026-07-10

- Decoupled AI capabilities into a standalone subpackage to reduce editor coupling.
- Disabled smart quote replacement in the macOS shell.

## 0.3.15 - 2026-07-09

- Split editor component structure and fixed test path references.

## 0.3.14 - 2026-07-09

- Replaced complex bridge with React Context to resolve known issues.

## 0.3.13 - 2026-07-09

- Refactored dependency hierarchy and improved performance.
- Introduced Zustand, breaking large controllers into composable stores and autonomous components.
- Consolidated cross-platform editor state into app-ui.

## 0.3.12 - 2026-07-07

- Added background silent update capabilities for desktop app.

## 0.3.11 - 2026-07-07

- Supported lightweight status text display in window title bar.

## 0.3.10 - 2026-07-06

- Preserved scroll position when switching edit modes.
- Optimized fonts, font sizes, line height, and paragraph margins in WYSIWYG mode.

## 0.3.9 - 2026-07-06

- Optimized editing and reading experience in Source mode.
- Refined typography and code block styles; fixed select-all behavior in code blocks.

## 0.3.8 - 2026-07-04

- Correctly persisted editor display preferences such as code block line numbers.
- Code block line numbers disabled by default; adjusted default built-in theme.
- Fixed native window button positioning upon macOS window resizing.
- Replaced static sidebar toggle with left-hover disclosure arrow.

## 0.3.7 - 2026-07-02

- Fixed text wrap styles for AI suggestions.
- Optimized title bar height for settings window.
- Corrected default behaviors for settings persistence and folder opening.
- Converted settings into a standalone window; refined minimal diff feedback for AI previews.

## 0.3.6 - 2026-06-30

- Refreshed sidebar styling and added animations.

## 0.3.5 - 2026-06-30

- Separated DMG and updater package build pipelines.

## 0.3.4 - 2026-06-30

- Generated in-app updater packages and optimized CI workflows.
- Prevented Vue components in code snippets from being misclassified as MDX raw blocks.

## 0.3.3 - 2026-06-30

- Updated in-app updater signing keys.
- Supported in-app updates.

## 0.3.2 - 2026-06-30

- Fixed editor loading animation flash during saving.

## 0.3.1 - 2026-06-30

- Fixed editor loading animation flash during saving.

## 0.3.0 - 2026-06-30

- Supported LLMs for syntax diagnostics and AI continuation; enhanced editing experience.
- Supported public installation and release update checks.

## 0.2.8 - 2026-06-27

- Integrated local large language models.
- Unified editor sidebar and theme background margins.
- Improved theme system and custom app title bar.
- Transitioned the settings modal into a full settings page.

## 0.2.7 - 2026-06-25

- Added AI suggestions and enhanced AI prompting experience.
- Fixed Chinese IME line wrapping and active line spacing expansion.
- Adopted native macOS menus.
- Updated the application icon.

## 0.2.6 - 2026-06-24

- Fixed folder switching issues when editing sub-files.
- Improved hyperlink interactions.
- Switched error alerts to toast notifications.
- Refactored subpackage modularization and built in Callout components.
- Prevented cross-block selections from being collapsed by blank-area logic.

## 0.2.5 - 2026-06-22

- Fixed known bugs and stability issues.

## 0.2.4 - 2026-06-22

- Optimized loading feedback when opening documents.
- Fixed file rename synchronization logic.
- Optimized code block rendering and syntax highlighting.
- Refreshed sidebar and DocumentBar styling.

## 0.2.3 - 2026-06-22

- Added settings page and refreshed overall UI.
- Supported customizing keyboard shortcuts in settings.

## 0.2.2 - 2026-06-18

- Optimized image editing interactions and resolved known issues.
- Updated release workflows and scripts.

## 0.2.1 - 2026-06-18

- Dynamically updated recent files menu.
- Fixed issue where clicking a recent file immediately after startup failed to open.
- Fixed file system keyboard shortcuts.

## 0.2.0 - 2026-06-18

- Expanded code block language support (Java, Go, C/C++, C#, Python, Ruby, Rust, Swift, etc.) and refined language selector.
- Added Markdown formatting and heading shortcuts.
- Added Recent Files feature with dynamic menu updates and persistence.
- Refined editor interactions: blank-area focus, sidebar selection prevention, and localized Cmd+A selection within code blocks.
- Improved documentation and refactored app-ui directory structure.

## 0.1.12 - 2026-06-18

- Optimized code block components and outline highlights.

## 0.1.11 - 2026-06-18

- Optimized file tree.

## 0.1.10 - 2026-06-17

- Replaced window.prompt with inline inputs for creating and renaming files.

## 0.1.9 - 2026-06-17

- Optimized sidebar styles.
- Fixed tsconfig issues.

## 0.1.8 - 2026-06-17

- Decoupled reusable editor UI from desktop platform code.

## 0.1.7 - 2026-06-17

- Fixed editor canvas width issues.
- Fixed image preview failure.

## 0.1.6 - 2026-06-17

- Used real Homebrew release asset URLs.

## 0.1.5 - 2026-06-17

- Supported Homebrew installation when the source repository is private.

## 0.1.4 - 2026-06-16

- Updated release scripts.

## 0.1.3 - 2026-06-16

- Updated documentation.
- Published macOS DMG to Homebrew tap.

## 0.1.2 - 2026-06-16

- Added context menu support.

## 0.1.1 - 2026-06-16

- Synchronized application version configuration.

## 0.1.0 - 2026-06-16

- Initial public release; updated build scripts.
