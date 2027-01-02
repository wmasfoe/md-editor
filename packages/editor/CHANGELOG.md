# @md-editor/editor

## 0.15.2

### Patch Changes

- 204e1ef: Keep editor UI translations live without rebuilding projections on ordinary React renders, refreshing existing projections once after real host dictionary changes.
- 1f094ea: Commit pending CodeMirror input when the host settles an editor checkpoint, preserving the last edit across save and document transitions.

## 0.15.1

### Patch Changes

- 5818c08: Update block-toolbar decorations incrementally, keeping visible block offsets and fold controls in sync during edits.
- d35c983: Load the MDX parser and HTML sanitizer on first use while preserving source visibility and safe HTML projection during loading.
- e513490: Reuse fixed fold-toggle translations once per block toolbar decoration build instead of resolving
  them for every foldable block, avoiding per-block translator calls on large documents.

## 0.15.0

### Minor Changes

- b4269fd: Add accessible footnote previews and in-document navigation to the WYSIWYG editor.
- 8203b9d: Edit static MDX Callout titles and types in WYSIWYG while preserving the surrounding source.
- c51a8ff: Add an optional host-owned document edit signal. The editor can make the current draft read-only without replacing its selection or history, settle pending widget edits before applying protection, and invalidate prepared edits (including selection snapshots and replacement requests carrying a serializable `editAccessToken`) across changes in edit access.
- 1bd1566: Allow editor hosts to set a selection without scrolling by passing `scrollIntoView: false` to `setSelection`.
- 29d07be: Edit simple YAML frontmatter properties in WYSIWYG while preserving the surrounding Markdown and YAML source.

### Patch Changes

- f477a7d: Refine the inline AI suggestion experience in WYSIWYG: render borderless monospace `Tab`/`Esc` micro keycaps with muted action labels, keep suggestion metadata and hints outside ghost-text opacity and replacement highlights, normalize queued step labels (`1/2`), and align the offscreen viewport cue with the paper-ink glass surface plus reduced-motion and reduced-transparency contracts.
- 54bdfc9: Keep static MDX Callout properties editable after JavaScript expressions and compact module declarations, and refresh Callout projection after frontmatter delimiter edits.
  Revalidate ordinary edits in bounded JavaScript expressions locally and preserve independent Callouts after incomplete named imports.
- Updated dependencies [c51a8ff]
  - @md-editor/core@0.13.0

## 0.14.0

### Minor Changes

- a0537c0: Breaking changes for 0.x hosts
  
  - Pass Markdown and the captured selection to `insertBlock`. Build table templates in the host.
  - Pass a required `SaveDestination` to `executeDocumentSave` and handle host-defined string warning codes. Current-path saves reject stale paths before writing. Destination capture preserves version tokens supplied by getters or non-enumerable properties. Replace document `subscribe` with `subscribeSnapshot` or `subscribeTransitions`.
  - Core checks document identity again after reading save results from the host. A getter that opens another document can no longer overwrite its path or saved content. Unreadable results require verification.
  - Save execution now reports the outcome captured by the built-in document state, even across separate copies of the same core version. Return a plain, stable result from the port and let `executeDocumentSave` settle the original checkpoint. Copying the settlement for logging does not affect the result.
  - Core releases settled save checkpoints once they can no longer affect save ordering, so long editing sessions do not retain every saved document snapshot.
  - Register `edit.cjkTypography`, `file.checkLinks`, `file.exportHtml`, `file.exportPdf` and `edit.copyAsHtml` as host commands. Core no longer installs these commands or declares their action handlers.
  - Replace core fixture helpers with checks against real Markdown. Use editor configuration and lint results instead of internal implementation types. Install a matching direct dependency on `@md-editor/plugin-sdk` and import media types from `@md-editor/plugin-sdk/syntax`, document and renderer protocols from `@md-editor/core`, and shared testing helpers from `@md-editor/editor/testing`.
  - Read-only documents reject confirmed block, selection and CJK typography writes. Formatting and indentation shortcuts respect the lock, suggestion acceptance preserves the queue, and table navigation no longer inserts rows or commits pending text while locked.
- d7ac296: Add the editor-owned `editor.editGraphicalCodeBlock` keymap ID (default `Mod-Shift-Enter`). Only a unique opted-in provider matching the current fence language can open. No core command is registered.
  
  Breaking change for 0.x hosts using `setKeymaps`: include this ID in the complete map to retain the shortcut. Use `resolveKeymaps(createBuiltInKeymaps(), overrides)` to preserve defaults or set the override to `null` to unbind it. Ordinary paragraph insertion above still works.

### Patch Changes

- 8b2eeb8: Propagate link validation failures and reject stale document lint results with AbortError without overwriting current diagnostics.
- 0915600: Expose `syntaxPluginTranslatorFacet` from `@md-editor/plugin-sdk/syntax` so syntax plugins can use
  the editor's effective translator while keeping the caller's original host ports. Update React host
  ports in place when their reference changes, preserving the editor's selection, suggestions, and
  undo history.
  
  Refresh visible syntax plugin projections when their editor configuration changes, and keep Mermaid
  actions and accessible labels in sync with the current host capabilities.
- d7ac296: Keep keyboard input inside native media viewers, skip unavailable controls and preserve existing inert state across mounts. Nested viewers restore focus to their openers and respect host dialogs after widget teardown. With `takeFocus: false` the browser chooses initial focus inside the modal.
  
  Localize the accessible name of original text in replacement suggestions through `translateEditorMessage`. React now uses the latest translator when the language changes, preserving pending suggestions even in read-only mode.
- Updated dependencies [0915600]
- Updated dependencies [a0537c0]
- Updated dependencies [d7ac296]
  - @md-editor/plugin-sdk@0.11.0
  - @md-editor/core@0.12.0

## 0.13.0

### Minor Changes

- fe90c64: Consolidate the public editor boundaries ahead of 1.0. This release deliberately removes the legacy 0.x surface without compatibility aliases.
  
  - `@md-editor/editor`: replace the old flat and AI-specific suggestion types with the generic `SuggestionItem` / `SuggestionInput` queue (`items`, optional active index, labels, and caret anchor), `SuggestionLabels`, and the single `onSuggestionAccepted` payload. Hosts now map their own categories to item badges instead of using AI callbacks, labels, or global notice events. `openGraphicalCodeBlockEditor` now accepts a `GraphicalCodeBlockEditorRequest` and returns `boolean`. `SelectionReplacementRequest` requires `clientId`, and the host block-insertion workflow uses the public `InsertBlockInput` / `InsertBlockResult` ports.
  - `@md-editor/core`: move host-owned insertion commands (table, MDX component menu, Mermaid templates) out of core so hosts register them as host commands; commands now return `false` when unhandled or unavailable (including missing handlers and restricted `when`), while `true` only reports that dispatch was accepted. `CommandDescriptor.when` is now evaluated by both `listAvailable()` and `dispatch()`, and must return the boolean `true` — non-boolean truthy values and thrown errors are treated as unavailable. `EditorRuntime` and `EditorRuntimeInput` no longer accept `mdxComponents`; the host passes the MDX component lookup to the editor directly.
  - `@md-editor/plugin-sdk`: `PluginEditRequest` now requires `expectedClientId` in addition to the expected generation and content revision, and `PluginEditResult` no longer reports `queued-composition` (wait for the settled result through the editor contract instead).
  - `@md-editor/plugin-host`: clarify the host plugin contracts in JSDoc only; no runtime behavior changes.
- 9bf3e3d: Fix WYSIWYG table selection paste consistency: synchronize every changed cell in the visible grid from the single committed transaction, preserve focus and multi-cell range selection, reject size-mismatch/too-wide/merged-cell pastes with an accessible inline notice, fill selections from single values, safely extract static grids from HTML-only tables without executing scripts or loading resources, and keep single-cell editing plus TSV row appending without automatic column expansion.

### Patch Changes

- 3345fb0: Fix WYSIWYG task-list checkbox interactions in Inkpoint: keep checked hover contrast readable in light and dark themes, stabilize checkbox geometry/baseline/hit area with out-of-flow pseudo-elements and inner-only press feedback, focus the editor without scrolling after pointer toggles while preserving selection, keep task-toggle undo/redo viewport stable without changing normal undo scrolling, and omit duplicate unordered bullets on task items while preserving normal list markers and nested indentation.
- Updated dependencies [fe90c64]
  - @md-editor/core@0.11.0
  - @md-editor/plugin-sdk@0.10.0

## 0.12.0

### Minor Changes

- 1edaa4e: Add an optional `highlightInserted` flag to `SelectionReplacementRequest` so hosts can request a transient view-only landing highlight for dictated text. The decoration uses the paper-ink `--theme-primary-soft` token, clears immediately on later document edits or view destruction, never enters the undo history, and shortens to a static 240ms cue under `prefers-reduced-motion: reduce`.
- 6f7f0d5: - Editor: add the public `MdxModePolicy` type (`boolean | "auto"`) and extend `mdxMode` / `setPortsMdxMode` so hosts can opt into editor-owned auto MDX mode from incremental component candidates. Keep full MDX parsing scoped to transactions that affect components, and add diagnostics counters for candidate/parse work. Marked `minor` per the repository Changesets policy for a new public API/type extension.
- 1edaa4e: Add optional read-only selection metadata ports (`getSelectionRangeCount` and `getSelectionClientRect`) so hosts can guard multi-cursor edits and position non-blocking overlays without reading DOM cursor layers. Existing port implementations remain compatible and callers must degrade safely when a port omits them.

### Patch Changes

- 6f7f0d5: Keep WYSIWYG table grids and column edits restricted to header columns while preserving excess source cells byte-for-byte.
- 6f7f0d5: - 编辑器：列表（`-` / `+` / `*` / `1.` / `1)`）与引用（`>`）前缀改为尾部空白门控——裸符号不再投影成列表/引用，也不再进入受保护范围，可直接原生退格删除；多行引用中间的纯空 `>` 分隔行仍照常隐藏。
  - 编辑器：ATX 标题（`#` ~ `######`）同样要求前缀后紧跟空格/Tab 才套用标题样式，避免刚敲 `#` 就整行放大、再敲 `#tag` 又缩回。
  - 编辑器：分割线（`---` / `***` / `___`）改为光标离开该行后才渲染为 `<hr>`，光标停留在该行时保持普通源码（可继续敲 `----`、Enter、Backspace），整块原子选中态仍渲染选中态 `<hr>` 并保留整条删除。
  - 编辑器：补齐已渲染列表/引用标记的 Backspace 兜底（Tab 分隔的 `-\t` / `1.\t` / `>\t`、空引用行等官方命令未接管的场景），确保在受控授权事务下一次性删除标记且绝不被变更保护拒绝卡死。
- 6f7f0d5: - 编辑器：链接目的地按语法统一解析并同时用于 `<a href>`、Cmd/Ctrl+点击与 Mod-Enter——GFM 裸 `www.…` 补 `http://`、裸邮箱与尖括号邮箱 `<z@example.com>` 补 `mailto:`、协议/URI 自动链接原样保留且不解码地址内实体；显式 Markdown 链接与引用定义目的地按 CommonMark 单遍反转义并解码字符引用（`&amp;` → `&`、`&amp;amp;` → `&amp;`、未知/非法实体保持字面量），已编码百分号内容不被改写。补全或解码后的目标统一复用既有安全协议白名单（解码后出现的危险协议、控制字符与协议相对地址仍 fail-closed），保留相对文档路径、query、fragment、锚点、普通点击 reveal 与 Markdown 源码不变。新增单元与浏览器验收覆盖 DOM href、点击、Mod-Enter、危险目标与桌面外壳打开目标拦截。
- 6f7f0d5: - 编辑器：输入法组合上屏后补做硬换行回写。当本次会话由 Shift+Enter 创建的待定 `<br>` 后面通过输入法上屏了同一行的正文时，`compositionend` 收尾事务会把标签换成反斜杠 + 物理换行，源码模式显示真实存储字符，不再永久残留 `<br>`。组合进行中仍保持待定标签不打断输入法；回写与上屏同属一个历史步，一次撤销回到该次上屏前的待定 `<br>`，一次重做精确恢复反斜杠源码与正文。连续空视觉行（`甲<br><br>`）、表格单元格、源码模式与打开文档里既有的 `<br>` 一律保持原写法。
- 6f7f0d5: - Editor: choose quote paragraph-splitting Enter by the innermost actual editing container so quotes embedded in list items (`- > alpha`, `1. > alpha`, indented ordered markers, nested lists, and explicit/lazy continuations) insert a blank quote marker and new quote paragraph under the full list/quote container prefix while preserving list continuation when the innermost container is a list.
- 6f7f0d5: - 编辑器：表格以外的硬换行保真，支持行尾反斜杠、两个以上空格与合法 `<br>` 标签的隐藏标记显示和跨行光标；Shift+Enter 与手打换行标记支持待完成换行、容器续行前缀和删空保护；普通复制输出真实换行并保留应用内片段粘贴语义。
  - shared（minor）：新增公开子路径导出 `@md-editor/shared/internals`（`isLineBreakHtmlTag` / `matchLineBreakHtmlTagPrefix`，已登记 public-surface snapshot 与预算），并收紧 `<br>` 行内换行标签识别供编译器、表格与编辑器复用。
  - plugin-sdk（minor）：删除线解析扩展为支持单波浪 `~文字~` 与双波浪 `~~文字~~`（GFM 491/493），单/双波浪按 run 长度分开配对、不交错；三条及以上连续波浪（如 `~~~abc~~~`）整段保留字面文本。属于对消费方可见的解析语义扩展，按仓库 Changesets 规则使用 minor。
- 6f7f0d5: - 编辑器：正文段落间距收紧。普通 Enter 分段的两段基线距离从 1.8 倍行高降到 1.5 倍（分隔空行行高从 0.8 行压到 0.5 行），Shift+Enter 软换行仍为 1.0 倍，光标定位、撤销与源码模式行为不变。
  - 编辑器：所见即所得正文默认行高由 1.62 放宽到 1.68（与出厂宣纸/炭焙主题令牌同值），17px 下正文行盒约 28.56px、普通 Enter 段距约 42.84px。行高按模式分流：正文消费 `--theme-editor-line-height`，源码模式只消费 `--theme-source-line-height`，用户自定义行高、代码块、表格与源码模式行高均不受影响。
- 6f7f0d5: - Editor: project legal lazy continuation lines owned by resolved blockquotes onto the same quote border without rewriting source bytes, and route end-of-line/mid-line Enter on explicit or lazy quote continuations through the paragraph-split planner with resolved container depth prefixes while preserving quote-embedded ordered/task list continuation, undo/backspace, source mode, IME guards, hard-break boundary splits, and no-space old-document marker shapes.
- 6f7f0d5: - 编辑器：源码模式下把真实硬换行的行尾反斜杠 `\` 做浅色弱化显示。新增独立投影 `sourceHardBreakDimField`（纯 `Decoration.mark`，不隐藏字符、不改文档、不加原子范围），只对「单反斜杠 + 换行」且语法上仍构成真实硬换行的标记生效；容器结束后的字面反斜杠、双空格硬换行、行内 `<br>`、偶数字面转义、标题末尾、文末无换行与代码内的反斜杠一律不受影响。仅光标/选区移动时复用同一状态对象零重建，输入法组合期间只做位置映射，`compositionend` 后全量重建。
- Updated dependencies [6f7f0d5]
  - @md-editor/plugin-sdk@0.9.0
  - @md-editor/shared@0.4.0
  - @md-editor/core@0.10.2
  - @md-editor/markdown-fidelity@0.3.3

## 0.11.4

### Patch Changes

- 84389b5: Localize the WYSIWYG code block toolbar through the host translator (`editor.codeBlock.*`), auto-clear its copy status after ~1.5s, and reserve host chrome space for body-level overlays via the new `--editor-overlay-top-inset` CSS variable.
- Updated dependencies [0bead07]
  - @md-editor/core@0.10.1

## 0.11.3

### Patch Changes

- 86fd7bd: Align editor prose with Inkpoint's native paper-and-ink design system: per-line zero-radius callouts and blockquotes with straight left accents, borderless code blocks, and hairline table rules. Also stop typewriter mode from snapping the viewport back after a real wheel or scrollbar scroll (user scroll cancels any pending re-center until the next caret move or input).

## 0.11.2

### Patch Changes

- 9adba92: Keep table-grid dragging cross-platform: block the browser's native text drag-and-drop inside the grid so dragging only ever produces a cell range selection, and clear the leftover text selection once a drag leaves the anchor cell. Previously, dragging from a text selection inside a table cell moved the cell's text into another cell on Chromium (Linux/Windows), so the grid's range selection never engaged and the document silently changed.

## 0.11.1

### Patch Changes

- ee28f4c: Fix terminal quote/list editing freeze and IME composition stall: keep Enter/Backspace/Delete working on the real empty last line below a terminal quote or list, stop ArrowLeft/ArrowUp from selecting the whole quote there, align block-marker protected ranges with the projected marker during IME composition so candidate updates are no longer rejected, and disarm the virtual trailing line activation when switching to source mode.

## 0.11.0

### Minor Changes

- 8216987: Add `extractMarkdownReferences` so hosts can index document references without mounting an editor view. The extraction reuses the editor's Markdown syntax by default and accepts extra extensions, skips fenced/indented/inline code, and resolves reference-style links through their definitions. New `MarkdownReference` types describe source and target ranges.

## 0.10.0

### Minor Changes

- 7d1b0e2: Add an editor-owned selection replacement port for host-approved edits.
  
  `CodeMirrorEditorPorts.applySelectionReplacement({ documentGeneration, contentRevision,
  from, to, originalText, replacement })`:
  
  - re-validates the document generation, content revision, the range and the **original
    text** at that range, so a stale host intent (document switched, text typed, selection
    moved) is rejected instead of being written at an outdated offset;
  - declines while an IME composition is in progress so pre-edit text is never clobbered;
  - applies the replacement in a single transaction with `isolateHistory`, so one undo reverts
    exactly the replacement and nothing else.
  
  Hosts (MCP bridges, AI suggestion flows, plugins) now hand over intent and evidence instead
  of computing the whole next document themselves. The version/range/original-text checks and
  the history isolation stay inside `renderer/controller/selection-replacement.ts`; the new
  `renderer/controller/isolated-edit-commit.ts` is the single place that dispatches
  "confirmed by the user, undoable as one step" edits.

### Patch Changes

- Updated dependencies [2a06932]
  - @md-editor/core@0.10.0

## 0.9.0

### Minor Changes

- 3f0baf1: Add a deterministic CJK typography normalization command.
  
  `@md-editor/editor`:
  
  - `CodeMirrorEditorPorts.planCjkTypography()` returns a previewable plan for the current
    non-empty selection: Han ↔ Latin spacing insertions and common half-width → full-width
    punctuation, computed from **complete** syntax coverage plus the selected source ranges.
    Code fences / inline code, link & image destinations and titles, bare URLs (including hosts
    that are not ASCII, which the Markdown parser does not recognise as URLs), YAML
    frontmatter, HTML and MDX props are protected and never rewritten; version numbers,
    decimals, ellipses and file extensions stay intact.
  - `CodeMirrorEditorPorts.applyCjkTypographyPlan(plan)` re-validates the document version,
    the selection and every edit's original text, then applies all approved edits in a single
    undoable transaction (stale previews are rejected without touching the document).
  - Both planning and applying fail closed while an IME composition is in progress
    (`composing`): the selection and document are not stable facts yet, and dispatching over an
    active composition would break it.
  - The new pure `typography/cjk-typography.ts` module exposes the rules, the protected-range
    collection and the plan/staleness inspection for hosts and tests.
  
  `@md-editor/core`:
  
  - New built-in command `edit.cjkTypography` ("Normalize CJK Typography", command palette,
    no default shortcut) with the `openCjkTypography` host action that opens the diff preview.

### Patch Changes

- Updated dependencies [3f0baf1]
  - @md-editor/core@0.9.0

## 0.8.3

### Patch Changes

- 4f4451a: Apply same-document external reconciliations as localized, non-history editor changes.
  
  When the host reconciles the open document with the file on disk (`external-reconcile`
  transition), the renderer now dispatches only the diff between the current document and the
  reconciled one, with `addToHistory: false`. CodeMirror keeps mapping the user's own history
  through that transaction, so undo still reverts exactly what the user typed — and the disk
  edit stays in the document. Previously the same-document path went through the document
  boundary, which re-created the `EditorState` and silently discarded the undo stack.
  
  Composition (IME) input and any pending local/external/mode transaction are not disturbed:
  those cases ask for a full reconcile instead of dispatching into the view. A reconciliation
  whose content revision does not match its text is rejected as `reconcile-required` rather than
  applied.
- Updated dependencies [4f4451a]
- Updated dependencies [4f4451a]
  - @md-editor/core@0.8.0

## 0.8.2

### Patch Changes

- aadd967: Fix the find and replace panels in the desktop host: reopening the find panel
  threw `t.plugin is not a function` because the renderer adapter was passed to
  CodeMirror as an `EditorView`, and the replace command never expanded the
  replace row because that adapter has no `dom`.

## 0.8.1

### Patch Changes

- 6a63324: Ship a task-oriented usage guide with every public package.
  
  Each package gains `USAGE.md` next to its README, and both ship in the tarball, so the npm page
  leads somewhere: minimal setup first, then the recipes people actually need (theme an editor, wire
  images and links, turn on lint, remap shortcuts, build a toolbar, write a plugin, validate a
  package), then a grouped export map so you can find an entry point without reading the source.
  
  The samples are compiled, not typed by hand: the documentation gate now checks `USAGE.md` files
  alongside READMEs, and every marked block is type-checked against the workspace sources. Fifteen
  blocks failed on the first run — `applyEdit({ text })` does not exist, `restoreMarkdownImageSources`
  takes a source map, `plugin-host` has `/github` and `/mdx` subpaths — and were corrected against the
  real signatures.
  
  `KeymapDescriptor.owner`, `resolveKeymaps()`, `ports.setKeymaps()` and the built-in `Mod-/` binding
  are documented here for the first time; the docs describe the current behaviour (an unbound chord
  stays unbound, editor-owned chords need no host listener) rather than the pre-0.8 contract.
- Updated dependencies [6a63324]
  - @md-editor/core@0.7.1
  - @md-editor/plugin-sdk@0.8.2
  - @md-editor/markdown-fidelity@0.3.2
  - @md-editor/shared@0.3.1

## 0.8.0

### Minor Changes

- 4114a68: Bind `Mod-/` inside the editor so hosts no longer implement mode switching themselves.
  
  `createCodeMirrorEditorBridge` now supplies `onToggleSourceMode` to the renderer, and the
  editor's keymap binds `Mod-/` to it. The callback runs the same two-phase switch the port
  exposes (`switchEditorModeSafely`: renderer applies → core commits with CAS → rollback on
  failure), so mounting `<CodeMirrorEditor>` is enough — no `window` listener, no capture-phase
  trick to outrun CodeMirror. Hosts that still bind the chord themselves keep working: their
  `preventDefault` makes CodeMirror skip the event, so nothing runs twice.
  
  `ports.setFormattingKeymaps()` is renamed to `ports.setKeymaps()`. The map is no longer
  only about formatting: `view.toggleSource` is an editor-owned command too, and its chord is
  read from the same table, so remapping mode switching in a host's shortcut settings takes
  effect instead of leaving the built-in binding on the default chord. There is no deprecated
  alias; call sites move to the new name.
  
  Renderer option `onToggleSourceMode` is added for hosts that assemble
  `createCodeMirrorRenderer` directly; without it the chord is not bound at all (the renderer
  has no `DocumentState`, so it cannot switch modes on its own).
  
  Two consequences worth knowing:
  
  - The chord now only fires while the editor has focus. A host that listened on `window` used to
    toggle the mode from the sidebar or a toolbar; inside the editor it is CodeMirror's keymap that
    dispatches, so focus decides. Hosts that want the old reach should keep their own listener — it
    still wins over the built-in one (their `preventDefault` makes CodeMirror skip the event).
  - A failed switch is no longer silent. `CodeMirrorEditorSyncError` gains a `"mode-switch"` variant
    carrying the failed `ModeSwitchResult`, reported through the existing `onSyncError` channel, so a
    host can surface the same toast it used to show. Exhaustive `switch` statements over the union
    need one more case.

### Patch Changes

- Updated dependencies [4114a68]
  - @md-editor/core@0.7.0

## 0.7.0

### Minor Changes

- 48de219: Take formatting defaults from `@md-editor/core` and treat the port table as authoritative.
  
  `createMarkdownFormattingBindings()` used to carry its own copy of every default chord
  (`getKey("format.bold", "Mod-b")`), duplicating `@md-editor/core`'s table. The defaults now come
  from `MARKDOWN_FORMATTING_KEYMAPS`, so there is exactly one place to change them.
  
  The map handed to `setFormattingKeymaps()` is now the **authoritative** table: an id missing from
  it means that command has no chord, and the editor no longer falls back to the default. Hosts are
  expected to pass `resolveKeymaps(createBuiltInKeymaps(), overrides)`, which is what makes
  "unbind" actually unbind — a fixed alias such as `Mod-Shift-k` for `format.codeBlock` disappears
  along with its command instead of lingering after the user removed it.
  
  Callers that previously passed a partial map (only the chords they wanted to change) must merge
  defaults first; passing no map at all still means "all defaults".

### Patch Changes

- cc6bba5: Stop CodeMirror's default keymap from overriding documented editor and host shortcuts.
  
  Three collisions were reproduced in a real browser against a bare `CodeMirrorEditor` mount
  (no host keybindings), and all three silently disagreed with the shortcut tables:
  
  - **`Mod-/` inserted HTML comments instead of leaving the chord alone.** `packages/core`
    declares `Mod-/` as `view.toggleSource`, but `@codemirror/commands` binds the same chord to
    `toggleComment`, and `@codemirror/lang-markdown` supplies block comment tokens, so pressing
    it rewrote the line to `<!-- … -->`. Hosts had to swallow the key in the capture phase to
    make their own binding work — an implementation detail leaking into the contract.
  - **`Mod-Shift-k` deleted the whole line instead of inserting a code block.** The formatting
    keymap binds that chord to `insertCodeBlock` (the documented backup for `Mod-Shift-c`), but
    it was assembled *after* `defaultKeymap`, and the `keymap` facet dispatches in assembly
    order, so upstream `deleteLine` won.
  - **`Mod-i` only worked by luck.** Upstream `selectParentSyntax` claimed the chord; it
    happened to return `false`, and its binding carries `preventDefault: true`, so the event was
    consumed even though nothing happened.
  
  Keymaps now have an explicit ownership policy. Chords that belong to the *host* (mode
  switching, save, open, settings) are dropped from the editor's copy of `defaultKeymap` by a
  new admission layer (`renderer/controller/default-keymap-policy.ts`) instead of being
  swallowed: the editor installs no binding at all, so keydown reaches the host even when the
  host binds in the bubble phase. Chords that belong to the *editor* (bold, italic, links, code
  blocks) are installed with `Prec.high`, which outranks `defaultKeymap` but stays below the
  editor's own `Prec.highest` bindings (the `Tab` arbiter and the HTML source-block keymap) and
  leaves room for a host or plugin to outrank them. The precedence lives inside
  `createMarkdownFormattingKeymap`, so the runtime `setFormattingKeymaps` reconfiguration
  inherits it — otherwise customizing one shortcut would drop back to the default level and
  start deleting lines again.
  
  One **intended** consequence goes beyond the three bugs: the formatting layer now also outranks
  `searchKeymap`, so `Mod-Shift-l` wraps the selection in a link instead of running the search
  package's `selectSelectionMatches`. That matches the shortcut table, which already documents
  `Mod-l`/`Mod-Shift-l` as the link commands. The same holds for `historyKeymap`: a *custom*
  formatting shortcut takes precedence over undo/redo, so remapping a formatting command onto
  `Mod-z` will shadow undo — hosts exposing a shortcut editor should warn about that.
  
  Chord comparison is normalization-aware: upstream writes `Shift-Mod-k` where the formatting
  table writes `Mod-Shift-k`, and both dispatch as the same chord. Chords are split with
  `/-(?!$)/`, matching CodeMirror's own `normalizeKeyName`, so a binding whose main key is `-`
  (`Mod--`) is compared correctly.
- 682dc5c: Fix four behaviours reported after the public-API consolidation.
  
  **MDX content upgrades when the parser arrives late.** A document that opens before the MDX
  parser has loaded records its `<Component>` blocks as plain HTML with
  `parserCoverage === "complete"` — the syntax parsed fine, it simply was not treated as MDX.
  The readiness refresh only looked for incomplete coverage, so it never fired and the blocks
  stayed on the HTML path for the lifetime of the view. The predicate now also recognises
  `<Uppercase` candidates, derived from state rather than a build-time flag (incremental index
  updates reuse historical records, which would drop such a flag on the next keystroke).
  Candidates are found by scanning the document source rather than the record list: on a cold
  start `<Foo ü="test" />` produces **no records at all** — the HTML node rules do not recognise
  tags with non-ASCII attribute names — so a record-based scan missed that whole class of input.
  The scan skips positions that fall inside `deferred-code` / `inline-code` records, and skips
  candidates already covered by an `mdx-jsx` record.
  
  **Failed plugin registration no longer keeps the id.** `registerSyntaxPlugins` and
  `replaceSyntaxPlugins` wrote the registry before building the Lezer language extension and
  dispatching. A plugin that references a parser that does not exist throws
  `Position specified relative to unknown parser` — and that error is **lazy**, raised while the
  view parses the new language, long after the call site that registered it. The caller never
  received a handle, so the desktop host's per-handle rollback could not help: the failed plugin
  kept its id and a corrected retry with the same id failed with `already registered`. Both paths
  now snapshot the registry (including registration tokens, so handles already handed out stay
  valid) and restore it if anything after the write throws.
  
  **Batch plugin registration is atomic across every node declaration.** `registerAll` built its
  conflict set from the decoration-dispatch map only, while single `register` also consults the
  declared-node set. With an existing plugin that declares a node purely through Lezer
  `defineNodes`, a batch of `[valid, conflicting]` passed preflight and then failed partway: the
  valid entry stayed registered after the throw. The batch preflight now reads both maps.
  
  **A plugin cannot silently change registration origin.** `setSyntaxPlugins` compared its
  declarative input against *all* registered plugins, so `addSyntaxPlugin(p)` followed by
  `setSyntaxPlugins([p])` looked unchanged and returned early — `p` stayed in the imperative
  namespace and disappeared once its handle was released. The idempotence guard now compares the
  declarative list only, so the cross-origin case reaches the id-conflict check and throws.
  `SyntaxPluginRegistry.declarativePlugins` backs that guard and is marked `@internal` — it is an
  editor-side implementation detail, not part of the plugin-author contract.
  
  **Nested headings share the document allocator and the alias conflict set.** `convertListItemTokens`
  called `convertBlockTokens([t])` without the document allocator, so a list-item heading got a
  fresh allocator and could duplicate an existing id (`# A` plus `- # A` produced two `id="a"`).
  The export-side alias guard also collected real heading ids from top-level tokens only, so a
  legacy alias could collide with a heading nested in a blockquote or callout. The recursive
  collector walks every array-valued field of a token rather than only `tokens`, because
  containers do not agree on where children live — lists put them in `items[].tokens` while the
  `list` token itself has no `tokens` field, so a `tokens`-only walk missed list-item headings
  entirely (`# テスト手順` plus `- # 手順` still produced duplicate `id="手順"`).
  
  Outline extraction intentionally still lists top-level headings only, but it now allocates ids
  for **every** heading in document order and only then filters to the top level. Without that,
  an earlier nested heading shifts every later top-level id: for `- # A` / `# A` / `# A` the
  export produced `a` / `a-1` / `a-2` while the outline claimed `a` for line 3 and `a-1` for
  line 5, so `#a-1` jumped to the wrong heading and `#a-2` resolved to nothing.
  
  `markdown-fidelity` gets a patch purely for documentation: `extractHeadingOutline` now states
  the "top-level headings only" rule explicitly, alongside the export-side uniqueness contract it
  relies on.
  
  The desktop host also rolls back partial external-plugin registration: if the n-th
  `addSyntaxPlugin` is rejected, the handles already created in that batch are disposed in
  reverse order before the original error is rethrown.
- Updated dependencies [48de219]
- Updated dependencies [682dc5c]
  - @md-editor/core@0.6.0
  - @md-editor/markdown-fidelity@0.3.1
  - @md-editor/plugin-sdk@0.8.1

## 0.6.0

### Minor Changes

- 474f487: Fix nine defects reported in the PR #290 post-merge review.
  
  **Plugin handles only release their own registration.** `SyntaxPluginRegistry` now assigns a
  monotonic token per registration. A handle that already released its registration (or whose
  entry was replaced) no longer removes a later registration of the same plugin object, and
  handles are idempotent. `dispose(id, expected, token)` gained the optional `token` argument;
  `registerImperative(plugin)` returns a handle that carries it. The desktop registrar's
  `dispose` compares the registered instance instead of deleting by id, and `registerAll`
  validates the whole batch before writing, so a rejected batch leaves no partial state.
  
  **`defineNodes` participates in conflict preflight.** Two plugins declaring the same Lezer
  node through `defineNodes` are now rejected, including when only one side uses `nodePolicy`.
  Declared nodes are tracked in a separate table that is not consulted for decoration dispatch,
  because routing them through the dispatch map made `buildDecorations` return an empty array.
  
  **Markdown lint config is committed atomically.** `configureMarkdownLint({ engine, enabled })`
  validates the target combination first and then applies the engine facet and the realtime lint
  extension in a single transaction; `setMarkdownLint` / `setMarkdownLintEngine` delegate to it.
  Previously the React side applied the two in separate effects, so switching from "engine + on"
  to "no engine + off" passed through an invalid "on without engine" state and threw. Enabling
  without an engine still throws, and a rejected combination leaves the previous configuration
  usable. `getMarkdownLintState()` exposes the current `{ enabled, hasEngine }` snapshot.
  
  **Lint types match the official `markdownlint` exports.** `MarkdownLintIssue` now mirrors
  `LintError` nullability (`errorDetail` / `errorContext` are `string | null`, `errorRange` is
  `readonly number[] | null`, `fixInfo` is `MarkdownLintFixInfo | null`), so the documented
  `markdownlint={{ lint }}` compiles in strict mode without a cast. `readConfig` accepts the
  official positional signature. The double `as unknown as` assertion in `@md-editor/app-ui`
  is gone.
  
  ### Breaking type and API changes
  
  These are public-surface changes that may need host-side edits. They ship as a `minor` bump
  under 0.x, but are worth calling out explicitly:
  
  - **`MarkdownLintIssue.severity` narrowed** from `string` to `"error" | "warning"`. A custom
    engine that produces some other value now fails to compile. The official `markdownlint`
    only ever produces these two values, so this matches reality rather than restricting it.
  - **`errorDetail` / `errorContext` / `errorRange` / `fixInfo` are now nullable** to match the
    official `LintError` (`string | null`, `number[] | null`, `FixInfo | null`). Code that reads
    these fields needs a null check — `undefined`-only checks no longer cover every case.
    `errorRange` also widens from a fixed `[number, number]` tuple to `readonly number[]`.
  - **`MarkdownLintResult` is no longer `Readonly`**, and `MarkdownLintRequest.strings` /
    `.config` dropped `Readonly` too. This is what lets the official `lint` be assigned to
    `MarkdownLintEngine` at all (function parameters are contravariant). Treat these values as
    read-only by convention; the type system no longer enforces it.
  - **`noteOptionalModuleDegraded` / `consumeOptionalModuleDegraded` / `degradedScopeCount`
    were removed** from `@md-editor/editor`. They had no remaining consumers inside the repo and
    retained `EditorState` references. `onOptionalModuleReady` now passes the module key.
  - **`parseMdxJsxElements` / `collectMdxElements` / `sanitizeHtmlBlock(D) `lost their optional
    `scope` parameter**, and `MarkdownRangeIndexBuildOptions.degradedScope` is gone. Callers
    passing that argument must drop it.
  - **`extractHeadingOutline` now skips fenced code blocks.** Documents that put `# heading`
    lines inside a fence will see fewer outline entries and different ids for the headings that
    follow — matching what the HTML exporter has always produced.
  
  **Heading anchors are unique per document.** `createHeadingSlugAllocator` records the ids it
  has already assigned and increments until it finds a free one, so `A` / `A` / `A-1` yields
  `a` / `a-1` / `a-1-1` instead of a duplicate `a-1`. Legacy `<a id>` aliases are emitted at most
  once per document, so two headings whose legacy slugs collide no longer produce duplicate ids.
  The outline extractor skips fenced code blocks using the same CommonMark fence rules as the
  exporter, so a `# heading` inside a fence no longer consumes an id that a real heading needs.
  
  **Optional-module readiness refreshes per module.** `onOptionalModuleReady` now reports which
  module became ready. The sanitizer refreshes only the HTML projection, the MDX parser rebuilds
  the parse index, and Turndown dispatches nothing (it only affects the next paste). A throwing
  listener no longer prevents other subscribers from being notified, and no longer looks like an
  import failure. The unused degraded-scope bookkeeping and the `degradedScope` parameters
  threaded through the parse chain were removed; they had no remaining consumers and retained
  `EditorState` references.

### Patch Changes

- Updated dependencies [474f487]
  - @md-editor/plugin-sdk@0.8.0
  - @md-editor/shared@0.3.0
  - @md-editor/markdown-fidelity@0.3.0
  - @md-editor/core@0.5.1

## 0.5.0

### Minor Changes

- f9a6be1: Consolidate the public API surface ahead of 1.0.
  
  - `@md-editor/editor`: the main entry now exports only the documented API. 71 internal
    pieces moved to the new `@md-editor/editor/internals` subpath (not covered by stability
    promises and listed in the extensibility matrix). `@codemirror/search` re-exports and the
    `getRendererForTesting` helper left the main entry. Typography props were replaced by the
    new `theme` prop (`EditorTheme`), and `--theme-editor-font-size` became a registered
    contract variable consumed by the editor stylesheet. Syntax plugin registration is now
    `plugins` / `ports.setSyntaxPlugins` / `ports.addSyntaxPlugin`; the chainable
    `renderer.use()` and the `syntaxPlugins` alias were removed.
  - `@md-editor/core`: command dispatch no longer logs on the success path; `Disposable` is
    re-exported from `@md-editor/shared`.
  - `@md-editor/plugin-sdk`: owns `SyntaxPluginRegistry` and its registration invariants;
    declarative and imperative registrations live in separate namespaces so replacing the
    declarative set never drops imperatively registered plugins.
  - `@md-editor/shared`: adds the canonical GitHub heading-slug implementation and
    `Disposable`.
  - `@md-editor/markdown-fidelity`: heading slugs (outline, anchor resolution) delegate to
    the shared implementation, so non-Latin headings get non-empty stable ids and in-document
    links match exported HTML.
  - `@md-editor/editor`: **markdown lint no longer ships with the package.** `enableMarkdownLint`
    now requires a host-injected engine (`markdownlint={{ lint }}` in React, or
    `markdownlint: { lint }` on the bridge) and throws at creation otherwise. `markdownlint`
    moved to an optional peer dependency, so hosts that do not enable lint no longer install it.
  
  ### 可选重依赖改为按需加载
  
  `markdownlint`、`sanitize-html`、`mdast-util-*`（含 `micromark-extension-*`）、`turndown` 不再进入首屏静态依赖图。
  宿主可感知的四类变化：
  
  - **HTML 块**：消毒器就绪前渲染占位（"Loading HTML preview…"）而不是源码，就绪后自动升级为渲染结果；
  - **MDX 块**：解析器就绪前该块保持 `parserCoverage=partial`（显示源码），就绪后自动重解析；
  - **粘贴**：转换链就绪前交回浏览器默认粘贴（纯文本），不丢内容；就绪后恢复 HTML→Markdown 转换；
  - **Lint**：`markdownlint` 由宿主按需加载（`@md-editor/app-ui/markdownlint` 子入口已改为动态 import），
    引擎就绪前请保持 `enableMarkdownLint` 关闭，就绪后用 `ports.setMarkdownLintEngine` 补注。
  
  新增运行期端口 `ports.setMarkdownLintEngine(engine)`：宿主把 `markdownlint` 改成动态 import 后，引擎通常比视图
  晚到；该端口让宿主在引擎就绪时补注，而不必重建视图（重建会丢选区、撤销栈与 IME 状态）。对应 React 侧行为：
  `markdownlint` prop 变化就地注入。`enableMarkdownLint` 仍然要求引擎存在，缺失时开启会抛错而不是静默无诊断。
  
  ### MDX 组件契约迁移到 `@md-editor/shared/mdx`
  
  `@md-editor/plugin-sdk/mdx` 已移除，其类型（`MdxComponentPlugin` / `MdxComponentDescriptor` / `MdxPropDescriptor` /
  `MdxInsertDefinition` / `MdxComponentRegistry` / `MdxPropType`）现由 `@md-editor/shared/mdx` 提供。
  原因：`@md-editor/core` 的 `EditorRuntime.mdxComponents` 需要该类型，而 core 必须保持无头——它不能反向依赖 plugin SDK
  （否则只装 core 的消费者会连带看到 CodeMirror/Lezer peer）。`@md-editor/core` 的运行时依赖因此收窄为只有
  `@md-editor/shared`。迁移方式：把 `from "@md-editor/plugin-sdk/mdx"` 改为 `from "@md-editor/shared/mdx"`。
  
  未就绪判定与就绪重算由 `packages/editor/src/module-loader.ts` 统一提供；渲染器创建时自动预加载，
  通常在任何用户交互之前完成。消毒语义未放宽：消毒器未就绪时渲染层只拿占位，不可能装载未消毒内容。
  
  - `@md-editor/plugin-host`: depends on `@md-editor/shared` directly for the MDX component
    contract vocabulary (previously obtained transitively through `@md-editor/plugin-sdk`,
    which no longer re-exports it). No public API change.
  
  ### 懒加载与 lint 引擎的行为细节
  
  - **多编辑器实例**：可选模块（HTML 消毒 / MDX 解析 / 粘贴转换）就绪后的重算按**视图**隔离。
    此前用模块级标记，页面上有多个编辑器时只有第一个会重算，其余实例的 HTML 块会停在占位、
    MDX 块停在 `parserCoverage=partial`。现在每个实例各自记账。
  - **lint 引擎同一性按函数比较**：`markdownlint={{ lint }}` 这种内联写法每次宿主渲染都是新对象，
    但引擎是否变更按 `lint` / `readConfig` / `applyFixes` 的**函数身份**判断，不会重复 reconfigure
    （也就不会在每次输入时重跑整份 lint）。`CodeMirrorEditor` 的 `markdownlint` prop 因此可在运行中更换，
    就地补注而不重建编辑器。
  - **`enableMarkdownLint` 仍然要求引擎存在**：缺少引擎时开启会**抛错**（不静默无诊断）。
    该错误发生在 `useLayoutEffect` 中，第三方宿主只传 `enableMarkdownLint` 而不传引擎会直接抛出，
    请务必同时提供 `markdownlint`（应用侧可用 `@md-editor/app-ui/markdownlint` 的 `useMarkdownLintEngine`）。
  - **标题锚点去重后缀改为 GitHub 语义**：第 2 个同名标题从 `x-2` 变为 `x-1`。文档里既有的
    `#标题-2` 链接可能指向别的标题或失效 —— 这是用户可见的变化。

### Patch Changes

- Updated dependencies [f9a6be1]
  - @md-editor/core@0.5.0
  - @md-editor/plugin-sdk@0.7.0
  - @md-editor/shared@0.2.0
  - @md-editor/markdown-fidelity@0.2.0

## 0.4.1

### Patch Changes

- a2876e6: Give diagram viewer SVGs an opaque themed surface so the document no longer shows through the diagram, and supply the missing Visimer chrome tokens so diagram menus stay readable in light and dark themes.

## 0.4.0

### Minor Changes

- ffc27d9: Add table range selection, adjustable column widths, and incremental document statistics. Reduce Markdown parsing work during ordinary edits.

### Patch Changes

- ffc27d9: Fix the editor content being shifted right on narrower windows. The content padding floors are now symmetric (`2.5rem` on both sides) instead of `5.5rem` left / `1.25rem` right, so the text column stays centered and no longer hugs the scrollbar; the left floor still covers the fold toggle gutter.
- ffc27d9: Make incremental Markdown index updates linear instead of quadratic. Reused records and rebuilt ranges are now merged in one pass rather than inserted one by one into a sorted array, and coverage is projected from the previous index instead of re-measured. On an 800-block document this drops the per-keystroke cost from ~51ms to ~9ms.
- ffc27d9: Avoid a synchronous full-document parse on every keystroke. `readCoverage` no longer calls `ensureSyntaxTree` on the incremental update path; parse decisions stay in `requiresCompleteParse`, and dirty-range expansion now locates candidates with binary search instead of scanning every record. Also re-measure table overflow when fonts load after mount, not just once via `document.fonts.ready`.
- ffc27d9: Fix tables overflowing the editor with a page-level horizontal scrollbar. Tables now adapt to the content column, wrap long cells, and fall back to scrolling inside the table itself when columns cannot shrink further; row/column handles and column resizing stay usable in both states.

## 0.3.3

### Patch Changes

- a075129: Fix WYSIWYG selection highlighting when a selection starts or ends on a projected frontmatter fence.

## 0.3.2

### Patch Changes

- Updated dependencies [fd6cc1e]
  - @md-editor/core@0.4.0

## 0.3.1

### Patch Changes

- 27a6557: Keep Mermaid insertion within Markdown block boundaries, preserve diagram undo history, and improve source fallback, keyboard access, and localization.
- Updated dependencies [27a6557]
  - @md-editor/plugin-sdk@0.6.0
  - @md-editor/core@0.3.1
  - @md-editor/plugin-host@0.2.2

## 0.3.0

### Minor Changes

- 68ed9ef: Add default-layout Mermaid diagram creation and editing with editor-owned draft sessions and isolated undoable updates.
  
  Keep diagram viewing and editing as the two block actions, with compact contextual tools outside the diagram viewport and single-step connection forms.
  
  Support explicit drag-to-connect tools, geometry-based selection feedback, and cascading deletion of incident edges or messages while preserving surviving entities and styles.
  
  Load the diagram canvas dependency on demand so hosts that never render a diagram no longer pay for it at startup.
  
  Connect flowchart nodes by dragging a handle from the selected node's edges onto a target node, replacing the toolbar connect mode and its source/target form. Double-click a node to edit its label in place, and double-click empty canvas to append a node through the same validated form.

### Patch Changes

- Updated dependencies [68ed9ef]
  - @md-editor/core@0.3.0
  - @md-editor/plugin-sdk@0.5.0
  - @md-editor/plugin-host@0.2.1

## 0.2.3

### Patch Changes

- b231e08: Require @codemirror/view 6.43.15 and @codemirror/state 6.7.6 so multiline block widgets, including an empty setext heading, no longer corrupt the editor tile tree during composition updates. The plugin-sdk peer floors were raised to @codemirror/state ^6.7.6 and @codemirror/view ^6.43.15, so external plugins still on older CodeMirror will get peer warnings.
- Updated dependencies [b231e08]
  - @md-editor/plugin-sdk@0.4.1

## 0.2.2

### Patch Changes

- 52bd6f3: Reveal editable Markdown source when clicking a container directive header.
  Keep callout headers within a single text line so source disclosure does not shift the body.
  Balance callout insets and remove the extra empty line reserved for inactive closing fences.
  Allow GFM alert headers to reveal and edit their original Markdown through pointer and keyboard navigation.
  A callout at the beginning of a document now shows its header source immediately when the initial caret is on that line.

## 0.2.1

### Patch Changes

- Updated dependencies [c4221f5]
  - @md-editor/plugin-sdk@0.4.0
  - @md-editor/plugin-host@0.2.0
  - @md-editor/core@0.2.1

## 0.2.0

### Minor Changes

- 6d9509a: Add a platform-independent document save use case and prepared image insertion with stale-document guards, selection replacement, and atomic undo support.

### Patch Changes

- 6d9509a: Restore the native text caret in editable table cells instead of inheriting the main editor's transparent caret color.
- Updated dependencies [6d9509a]
  - @md-editor/core@0.2.0

## 0.1.1

### Patch Changes

- 2088201: Clarify public package documentation and metadata, and declare the plugin SDK's type dependencies as required peers.
- Updated dependencies [2088201]
  - @md-editor/core@0.1.1
  - @md-editor/markdown-fidelity@0.1.1
  - @md-editor/plugin-host@0.1.1
  - @md-editor/plugin-sdk@0.3.0
  - @md-editor/shared@0.1.1
