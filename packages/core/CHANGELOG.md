# @md-editor/core

## 0.13.0

### Minor Changes

- c51a8ff: Add an optional host-owned document edit signal. The editor can make the current draft read-only without replacing its selection or history, settle pending widget edits before applying protection, and invalidate prepared edits (including selection snapshots and replacement requests carrying a serializable `editAccessToken`) across changes in edit access.

## 0.12.0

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

## 0.11.0

### Minor Changes

- fe90c64: Consolidate the public editor boundaries ahead of 1.0. This release deliberately removes the legacy 0.x surface without compatibility aliases.
  
  - `@md-editor/editor`: replace the old flat and AI-specific suggestion types with the generic `SuggestionItem` / `SuggestionInput` queue (`items`, optional active index, labels, and caret anchor), `SuggestionLabels`, and the single `onSuggestionAccepted` payload. Hosts now map their own categories to item badges instead of using AI callbacks, labels, or global notice events. `openGraphicalCodeBlockEditor` now accepts a `GraphicalCodeBlockEditorRequest` and returns `boolean`. `SelectionReplacementRequest` requires `clientId`, and the host block-insertion workflow uses the public `InsertBlockInput` / `InsertBlockResult` ports.
  - `@md-editor/core`: move host-owned insertion commands (table, MDX component menu, Mermaid templates) out of core so hosts register them as host commands; commands now return `false` when unhandled or unavailable (including missing handlers and restricted `when`), while `true` only reports that dispatch was accepted. `CommandDescriptor.when` is now evaluated by both `listAvailable()` and `dispatch()`, and must return the boolean `true` — non-boolean truthy values and thrown errors are treated as unavailable. `EditorRuntime` and `EditorRuntimeInput` no longer accept `mdxComponents`; the host passes the MDX component lookup to the editor directly.
  - `@md-editor/plugin-sdk`: `PluginEditRequest` now requires `expectedClientId` in addition to the expected generation and content revision, and `PluginEditResult` no longer reports `queued-composition` (wait for the settled result through the editor contract instead).
  - `@md-editor/plugin-host`: clarify the host plugin contracts in JSDoc only; no runtime behavior changes.

## 0.10.2

### Patch Changes

- Updated dependencies [6f7f0d5]
  - @md-editor/shared@0.4.0

## 0.10.1

### Patch Changes

- 0bead07: Sort `listAvailable` palette entries with a fixed `en-US` collator instead of the process-default collation, so the group order is the same on every machine. Previously the order followed the host `LANG` (under `zh_CN` the Han groups sorted before the Latin `AI` group), which contradicts the ordering hosts rely on and made the palette reorder per user locale. Han group names now keep a single, stable order (`AI`, `文件`, `视图`, `设置`) everywhere.

## 0.10.0

### Minor Changes

- 2a06932: Move the application's own command inventory out of `@md-editor/core`.
  
  `core` is a published library consumed by external hosts, so it must not carry one product's feature
  list. Twelve commands that depend on an operating system or an application shell are now registered
  by the application layer (`@md-editor/app-ui`'s `commands/host-commands` for our own apps), each with
  its own ids, default chords and palette copy: `file.new`, `file.open`, `file.openRecent`,
  `file.openFolder`, `file.save`, `file.saveAs`, `file.history`, `settings.open`, `app.about`,
  `view.toggleSidebarPrimary`, `ai.continueWriting`, `ai.fixGrammar`. Nine of them keep a default
  binding; `file.openRecent`, `file.history` and `app.about` stay unbound, exactly as before.
  
  Removed public exports:
  
  - `createAiWritingFeature()` — writing commands are a product capability, not a document-model one.
  - `OPEN_FOLDER_SHORTCUT` — the chord belongs with the command the application owns.
  
  Narrowed public types:
  
  - `BuiltInCommandId` now lists domain commands only (51 → 39 literals).
  - `EditorActionHandlers` drops the twelve host action slots (33 → 21 fields); a host that owns a
    command descriptor calls its own function directly, no indirection through `core` is needed.
  
  `createBuiltInKeymaps()` keeps its name and shape but now returns domain defaults only, so hosts must
  merge their own table. Every moved command keeps its id and its default chord, so an external host
  that registers the same ids keeps working with existing user overrides and needs no migration — that
  id stability is the compatibility contract of this change.
  
  BREAKING CHANGE: `createAiWritingFeature` and `OPEN_FOLDER_SHORTCUT` are gone, `BuiltInCommandId`
  and `EditorActionHandlers` lost their application-specific members, and `createBuiltInKeymaps()`
  no longer returns host-owned chords. Released as `minor` under the pre-1.0 convention already used by
  #290 (public surface consolidation before 1.0), not as `major` like the general release guide would
  assign to a breaking change.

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

## 0.8.0

### Minor Changes

- 4f4451a: Add the external-disk-change decision contract to `@md-editor/core`:
  
  - `decideExternalDiskChange` decides what a host should do when the file on disk changed
    underneath an open document, using the last observed disk text, the current disk text and
    the live draft: nothing to do, refresh a clean buffer, merge independent/equivalent edits,
    or hand a real conflict back to the host for review.
  - `mergeMarkdownVersions` performs the line-level three-way merge used by that decision and
    is reusable on its own.
  - `SaveOutcome` can now report `{ status: "conflict" }` (the native layer refused to overwrite
    a target whose content no longer matches the expected baseline) and carries the committed
    disk `version` token so hosts can advance their expected baseline atomically with a save.
  - `SaveDestination` accepts an optional `expectedVersion` for current-path saves.
- 4f4451a: Reconcile external document content without ending the document generation.
  
  `DocumentState.reconcileExternalContent({ markdown, savedMarkdown, expectedGeneration,
  expectedContentRevision })` lands a disk decision for the **same** document: the text and the
  "last committed baseline" (`savedMarkdown`) advance in one snapshot, `contentRevision` moves
  only when the text actually changed, and `documentGeneration` stays put. Hosts no longer have
  to call `replaceDocument({ replaceIntent: "same" })` for a refresh or a safe three-way merge,
  which used to re-create the renderer state and throw the undo stack away.
  
  The new `external-reconcile` transition tells renderers that the model already holds the new
  text but the view has not applied it yet, so they can turn it into a localized editor
  transaction instead of a whole-document replacement. `diffMarkdownChanges(base, next)` derives
  those localized changes (character offsets, line-level granularity, same granularity as
  `mergeMarkdownVersions`) and is exported for renderers that need to map a model change onto
  an existing document.

## 0.7.1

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
  - @md-editor/shared@0.3.1

## 0.7.0

### Minor Changes

- 4114a68: Make `view.toggleSource` an editor-owned command and expose its default chord.
  
  Mode switching is a two-phase protocol (renderer applies, core then commits with a
  compare-and-swap, renderer rolls back on failure). The bridge holds both halves, so it can
  perform the whole switch itself — but the chord was marked as host-owned, which forced every
  host to re-implement that protocol behind its own keydown listener. One host did it by
  listening in the capture phase to outrun CodeMirror's `defaultKeymap`, which is exactly the
  kind of detail that should not leak into the contract.
  
  - `view.toggleSource` is registered with `owner: "editor"`, so the editor installs the binding
    and hosts stop writing keyboard code for it.
  - `TOGGLE_SOURCE_SHORTCUT` (`"Mod-/"`) exposes the default chord, following the existing
    `OPEN_FOLDER_SHORTCUT` precedent, so the registration and the editor's built-in binding
    cannot drift apart.

## 0.6.0

### Minor Changes

- 48de219: Give built-in shortcuts a single table and an explicit owner.
  
  Default chords existed in six places, and they had already drifted: desktop spelled them with an
  uppercase main key (`Mod-F`) where core used `Mod-f`, and the web shell claimed `Mod-b` for
  "toggle sidebar" while the formatting table claimed the same chord for bold — so one `⌘B` meant
  different things in different hosts.
  
  Three additions make the table authoritative:
  
  - `KeymapDescriptor.owner` (`"editor" | "host"`, default `"host"`) states who installs the
    keydown listener. Chords that belong to the host must not be bound by the editor at all;
    otherwise a host listening in the bubble phase never sees them.
  - `MARKDOWN_FORMATTING_KEYMAPS` is the one place the formatting defaults are written. It is
    shaped as `KeymapDescriptor & { title }`, so `createMarkdownFormattingFeature()`, the editor,
    the desktop shortcut settings and the web cheat sheet all read the same rows.
  - `createBuiltInKeymaps()` returns the full built-in table (commands without a `Runtime`),
    and `resolveKeymaps(base, overrides)` merges defaults with user overrides under one rule:
    `null` or a blank chord means *unbind* (the id is dropped), unknown ids are ignored.
  
  `KeymapDescriptor` moved to `src/keymap.ts` and is re-exported from the package root, so existing
  imports keep working.

## 0.5.1

### Patch Changes

- Updated dependencies [474f487]
  - @md-editor/shared@0.3.0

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
  - @md-editor/shared@0.2.0

## 0.4.0

### Minor Changes

- fd6cc1e: `restoreDraftToDocument` now accepts a `cursorOffset` option and returns the clamped offset, so hosts can restore the caret when recovering an unsaved Hot Exit draft. Previously the persisted cursor was written but never read back, leaving every restored draft with the caret at the document start.
  
  Clamping uses the LF-normalized length, matching what the document model actually stores, so CRLF drafts cannot produce an unreachable upper bound. Over-length offsets clamp to the end; negative values clamp to zero; absent or non-finite values fall back to the end.

## 0.3.1

### Patch Changes

- Updated dependencies [27a6557]
  - @md-editor/plugin-sdk@0.6.0

## 0.3.0

### Minor Changes

- 68ed9ef: Add default-layout Mermaid diagram creation and editing with editor-owned draft sessions and isolated undoable updates.
  
  Keep diagram viewing and editing as the two block actions, with compact contextual tools outside the diagram viewport and single-step connection forms.
  
  Support explicit drag-to-connect tools, geometry-based selection feedback, and cascading deletion of incident edges or messages while preserving surviving entities and styles.
  
  Load the diagram canvas dependency on demand so hosts that never render a diagram no longer pay for it at startup.
  
  Connect flowchart nodes by dragging a handle from the selected node's edges onto a target node, replacing the toolbar connect mode and its source/target form. Double-click a node to edit its label in place, and double-click empty canvas to append a node through the same validated form.

### Patch Changes

- Updated dependencies [68ed9ef]
  - @md-editor/plugin-sdk@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [c4221f5]
  - @md-editor/plugin-sdk@0.4.0

## 0.2.0

### Minor Changes

- 6d9509a: Add a platform-independent document save use case and prepared image insertion with stale-document guards, selection replacement, and atomic undo support.

## 0.1.1

### Patch Changes

- 2088201: Clarify public package documentation and metadata, and declare the plugin SDK's type dependencies as required peers.
- Updated dependencies [2088201]
  - @md-editor/plugin-sdk@0.3.0
  - @md-editor/shared@0.1.1
