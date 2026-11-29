# Validation report

## Findings

### high: Toggling inline code off only removes one backtick per fence, so a multi-backtick code span is corrupted instead of unwrapped when the selection is the span's content.

- Location: packages/editor-core/src/lib.rs — MarkdownDocument::toggle_inline_mark, "Case 2a" block (lines 283–299)
- Evidence: A traces Case 2a using d_len=1 for inline code while wrap_inline_body can emit a longer backtick fence and returns a selection inside that longer fence. The producer output is pinned by editor_core.rs:289, and the existing unwrap tests cover whole-syntax selection or exclude Code from the round-trip list.
- Impact: Toggling code off on a multi-backtick span can remove only one backtick per side, leave the code mark half-removed, and change visible text; it is undoable and disk-safe but a silent incorrect edit in a common shortcut path.
- Inclusion rationale: Singleton finding; no other candidate reports it, and the internal code/test trace is specific and self-consistent.

### high: Insert Column Right silently appends bytes instead of a column on tables whose rows have no trailing pipe, and returns success instead of None.

- Location: packages/editor-core/src/table_edit.rs:481-521 (insert_column, reached from insert_column_right at :463)
- Evidence: B traces full_row and offset logic against cell_slots: a leading-pipe row without a closing pipe has the same cell count, cells.get(column) is None, and the appended cell text lands at row.line.end. Re-scanning yields the same cells, so no column is created, yet Some(SourceEdit) is returned, applied, and last_error cleared. Existing table_edit.rs fixtures all have leading and trailing pipes, so this case is untested.
- Impact: Insert Column Right silently mutates a legal GFM table without trailing pipes by appending stray bytes and reporting success instead of refusing, breaking the documented None-on-unrepresentable contract in a menu-reachable command.
- Inclusion rationale: Singleton finding; the scanner/test-coverage trace is specific and no other candidate reports this table-edit defect.

### minor: Comment claims #/? are invalid in filenames on the target platforms; the repo's own fixture and tests disprove it, and a link to such a file silently reports Missing.

- Location: apps/desktop/src/link_target.rs — strip_query_and_fragment doc comment (lines 97–103)
- Evidence: A shows the comment's claim that #/? are invalid filename characters is refuted by scripts/acceptance/g004-macos.sh creating 含 空格#井号 中文.md and system_open.rs:285–289 decoding %23 to a real path. Because link_target strips before percent-decoding, a hand-written link to that file resolves to 含 空格 and reports Missing.
- Impact: The behavior is defensible as URL fragment handling, but the stated reason is false, and the app opens such a file by OS handoff while reporting it Missing from a document link.
- Inclusion rationale: Singleton finding; supported by repository fixtures and tests, and B's verification of safe link behavior does not refute the false comment or the Missing-link asymmetry.

### minor: Duplicate-wake-up de-duplication is inert in production because every callback gets a fresh delivery number.

- Location: apps/desktop/src/system_open.rs:28-38, 47-54, 79-80 with apps/desktop/src/main.rs:86-91
- Evidence: B shows identity embeds a DeliverySequence value that increments on every on_open_urls callback, so duplicate callbacks never reproduce the same identity; the consumed set cannot reject real repeats, and the test fabricates a duplicate by cloning the identity.
- Impact: Duplicate-wake-up de-duplication cannot fire in production; a repeated delivery is treated as a second open and can trigger a 'Keep your changes?' prompt from an event the user did not initiate.
- Inclusion rationale: Singleton finding; the identity construction and callback increment are directly cited, and no other candidate reports it.

### minor: Status/evidence and checklist docs carry stale, mutually contradictory pass counts, acceptance states, gate/threshold wording, and comparability claims.

- Location: docs/agent/status/gpui-beta-interaction-fixes-evidence.md (status table line 11; B-class table ~559–568/563–567; line 600/700; line 14; line 283; line 403) and docs/agent/status/g004-manual-acceptance-checklist.md:4–8, 50, 249–251
- Evidence: Both reports find the evidence doc's status table contradicts its body: 376 vs 389 tests, and B1/B7/B8/B12 still listed as pending while nearby sections claim B1/B7/B8 passed. B adds that docs/agent/status/evidence/ has no g004-b7-* screenshot despite claimed B7 evidence, the checklist still calls 33/45 ms a threshold after 50/100 blocking floors were adopted, and 'measurement method unchanged' sits beside a fixture-hash change, so pre/post p95 numbers are not directly comparable.
- Impact: Reviewers cannot determine the actual pass count, manual acceptance state, gate/threshold wording, or comparability of performance figures from the primary evidence bundle.
- Inclusion rationale: source finding and source finding describe the same documentation-consistency defect; source finding is the superset with additional specific evidence.

### minor: The invalidation-rule document cited as evidence lives under the gitignored .omx/ tree.

- Location: docs/agent/status/gpui-beta-interaction-fixes-evidence.md:403 (cites .omx/ultragoal/G004-native-acceptance.md); .gitignore .omx/
- Evidence: B shows the evidence doc cites .omx/ultragoal/G004-native-acceptance.md, the file exists on disk, and .gitignore has an unconditional .omx/ entry. Other cited specs, audit, screenshots, and g004-a-runs files are said to sit outside ignore rules.
- Impact: A load-bearing evidence reference is under a gitignored tree and may be unavailable on a clean checkout; tracking should be confirmed with git ls-files.
- Inclusion rationale: Singleton finding; the .gitignore evidence is concrete, though the final tracked/untracked status is an inference that should be confirmed.

### minor: The image-insert block-boundary policy lives in the GPUI view instead of editor-core, unlike the table commands in the same change.

- Location: packages/editor-gpui/src/typeset_view.rs:1846-1861 (image_insert_markdown) and :1953-1956 (image_block_markdown)
- Evidence: B shows the rule for making an image insert its own paragraph at the start of a non-paragraph block is implemented in the GPUI view crate using MarkdownDocument::blocks() and BlockKind, tested only in that crate, while the same branch moved table row/column inserts into editor-core for reuse reasons.
- Impact: A domain block-boundary rule lives in the UI/adapter layer, so other EditorSession hosts would need to reimplement it and coverage is view-level only.
- Inclusion rationale: Singleton finding; A verified use of the core block model but did not address the layering issue, so B's architectural point survives.

### minor: New public TableHandles::find has no production caller and a docstring that claims one.

- Location: packages/editor-typeset/src/table_handle.rs — TableHandles::find (A: lines 141–152, B: lines 104–113), re-exported at packages/editor-typeset/src/lib.rs:33–35 / 32–34
- Evidence: Both reports show find is public/re-exported but called only by the module's own tests (table_handle.rs:338, 434, 451), while production view code uses hit_at, hovered, visible, visible_handles, pointer, set_pointer, is_visible, clear, and all. The docstring claims a production repaint use that neither report finds.
- Impact: Violates the no-unused-public-API criterion and leaves a misleading comment about a repaint path that does not exist, the same class as APIs removed elsewhere in the branch.
- Inclusion rationale: source finding and source finding are the same defect with matching module, call-site, and docstring evidence; B's line range differs but not the claim.

### minor: The acceptance script's isolation check (A8) compares only the real data directory's mtime and cannot detect in-place writes.

- Location: scripts/acceptance/g004-macos.sh:94, 198-203 (A8)
- Evidence: B shows A8 compares stat -f %m on the real data directory, and archived logs print only that directory mtime. Directory mtime changes on entry add/remove, not on in-place rewriting of existing settings or draft files.
- Impact: A8 cannot catch the exact failure mode A0 is meant to prevent: the app falling back to the real root and overwriting existing state. The stronger 58-to-58 claim rests on a manual file count.
- Inclusion rationale: Singleton finding; A's verification of A8 is compatible but does not assess this adequacy gap.

## Verified

- Read the new table-handle code end to end: editor-typeset/src/table_handle.rs (handle construction from placed cell rectangles, row handles only for rows 2.., column handles for every column, gutter offsets left-gap-side / top-gap-side, reveal region = anchor expanded by gap+size so a handle stays inside it, row-before-column hit ordering) and editor-gpui/src/typeset_view/table_handles.rs (one group per table, unconditional rebuild when slots exist, clear() when there are no tables, pointer cleared on hover-exit, hovered() distinct from is_visible() for repaint).
- Verified the handle wiring in typeset_view.rs: rebuild runs in InputSurface::prepaint from the current frame's leaf rectangles rather than in render (lines 2590–2611), hit-test runs before caret placement in handle_mouse_down (lines 2046–2052), a refusal from the core is surfaced as last_error rather than dropped (click_table_handle, lines 2012–2034), and there is a window-level test that moves the real pointer and clicks a handle (packages/editor-gpui/tests/support/audit_view.rs).
- Verified packages/editor-core/src/table_edit.rs: every command returns None instead of a half-applied edit (insert/delete row, insert/delete column, alignment), row/column resolution goes through one layout path, container prefixes are stripped for the cell scan but not for the edit range, and the pipe scanner agrees with the projection on escapes and code spans.
- Verified the image-reference path: apps/desktop/src/image_assets.rs brackets and backslash-escapes destinations containing space/tab/parens/&/backslash, keeps a literal backslash instead of rewriting it to `/`, and refuses paths that escape the document folder using a textual intent check plus a canonical containment check; packages/editor-gpui/src/typeset_view.rs reference_round_trips + expected_destination reject anything the parser would not read back as the intended destination, and insert_image_if_unchanged returns an error before touching the document, so a non-representable reference leaves the document unchanged and is reported to the user by apps/desktop/src/workspace.rs write_pasted_image.
- Verified the performance-gate split required by the request: packages/editor-gpui/tests/support/native_writing.rs asserts only BLOCKING_GATES_MS = [(1000,50),(2000,100)] (line 611) and merely reports TRACKED_TARGETS_MS = [(1000,33),(2000,45)] (lines 613, 641–655); the measurement itself (INPUT→draw window, 5 carets × 7 samples, warm-up, fixture hash and build sha in the output) is unchanged, so the criteria were changed and the ruler was not.
- Verified the removal claims by grep: cell_at / table_cells_at / document_table_cells / table_start have no remaining occurrence other than a private RowLayout::cell_at helper in table_edit.rs, and there is no compatibility re-export of them in editor-typeset/src/lib.rs.
- Verified link handling: percent-decoding moved to the whole path half in apps/desktop/src/link_target.rs, malformed sequences stay literal, and paste_smart_link escapes `\[]` in the text and `\()<>\&` in the destination, with tests that re-parse the produced source and compare the decoded destination rather than a rendered result.
- Verified the acceptance script scripts/acceptance/g004-macos.sh: it self-creates its fixtures, the A0 pre-flight refuses to run when an instance is already up (open -a --env silently does not set INKPOINT_DATA_ROOT for a running app), the ingress offset/tail approach avoids the async-append race, line_count avoids the grep -c double-zero, A1–A8 plus A0 total exactly 11 checks, and A8 compares the real data directory mtime.
- Verified the referenced evidence files exist and are versioned: docs/agent/status/evidence/ contains the ten PNGs plus g004-a-runs/ with the run logs named in the document, and .gitignore does not exclude docs/agent/status or its evidence subtree.
- Verified related comment-level claims that are checkable by reading: the CJK rewrite preserves byte length and the parsed-value recovery functions (find_parsed_value, original_parsed_value, image_alt_range) tolerate it; the fence pre-filter strips container prefixes so `> ```rust` is not answered false; app_data's override is absolute-path-only.
- Read the changed code paths named in scope: editor-core session.rs/lib.rs/table_edit.rs/links.rs/fence.rs/cjk.rs, editor-typeset table_handle.rs/lib.rs, editor-gpui typeset_view.rs (+typeset_view/table_handles.rs), image_source.rs, native_layout.rs, and desktop image_assets.rs/link_target.rs/system_open.rs/app_data.rs/settings/preferences.rs/workspace.rs.
- Escaping fixes match their claims: `wrap_inline_body` builds a backtick fence longer than the longest run in the body and pads it, `unwrap_inline_syntax` reverses a variable-length padded fence, and `paste_smart_link` escapes `\ [ ]` in the text and `\ ( ) < > &` in the destination; the tests in session.rs (2100-2185) assert source bytes and also parse back the destination.
- The image-reference guard behaves as described: `insert_image_if_unchanged` rejects a scheme or a reference that does not parse back to itself, `workspace.rs:793-816` reports 'Image saved at <ref>. <error>' and the document is not modified, so the failure is loud rather than silent; `apps/desktop/tests/image_assets.rs:192-240` resolves every emitted reference back to the file actually written.
- Link handling: `links.rs::classify` opens only http/https/mailto, rejects javascript/data/file/vbscript/blob, and resolves anchors in-document; `link_target.rs` strips query/fragment before percent-decoding and reports Missing instead of opening.
- The image-insert block-marker fix uses the core block model (`MarkdownDocument::blocks()` + `BlockKind`) rather than scanning for `#`, and both the offset-0 heading case and the inline case are pinned by tests that assert source bytes (typeset_view.rs:3680-3725, editor-gpui/tests/image_paste.rs:200-240).
- Performance judgement is separated from measurement: `BLOCKING_GATES_MS` (1000/50, 2000/100) is asserted, `TRACKED_TARGETS_MS` (1000/33, 2000/45) is only printed, and the sampling code (35 samples, 5 round-robin carets, 5 warm-ups, release, printed build sha and fixture fnv1a64) plus `nearest_rank` are intact; the test stays `#[ignore]`d.
- The removed APIs are gone: grep for `cell_at`, `table_cells_at`, `document_table_cells`, `table_start` finds only the private `RowLayout::cell_at`; no compatibility `pub use` forwarding was found in editor-core/editor-gpui.
- The acceptance script is self-sufficient and guarded as described: it creates its own fixtures, counts lines with `awk`, tracks an ingress offset instead of deleting the log, hard-fails at A0 when an instance is already running, and writes a per-run log; two archived runs (run-sha28cd7fd0-1.txt, run-shaa1fa0a8d-2.txt) show 11 PASS / 0 FAIL including A0 and A7, matching the 11 checks the script actually counts.
- The B8 dialog text matches the source verbatim as claimed: 'Keep your changes?' is at apps/desktop/src/workspace.rs:368 with the documented body and Save / Discard Changes / Cancel buttons, and `Ok(0) => save`, `Ok(1) => run_file_action`, `_ => notify` match the documented branch behaviour.
- Table handle geometry is pure and testable as claimed (editor-typeset/src/table_handle.rs has 7 TABLE-HANDLE-01 tests over synthetic rectangles), and the pointer tracking, clear-on-leave and rebuild-on-every-frame (including clearing when the last table is deleted) are wired into prepaint/paint/mouse handlers rather than left dead.

## Limitations

- No command execution was available (read-only tools), so cargo fmt/clippy/test, the 389-passing claim, the p95 figures (1k 30.0 ms, 2k 66.1 ms) and the two 11/11 acceptance runs were not re-run; every statement here about behaviour comes from reading source and tests.
- The primary finding about toggle_inline_mark Case 2a is derived by reading the code against the producer output pinned by editor_core.rs:289 (`a`b` → ``a`b``); I could not execute the toggle to capture the resulting bytes, so the exact corrupted string in the report is a hand trace, not a recorded run.
- I did not determine what the markdown crate actually parses for a destination containing `<` versus `>`. The documented limitation says both are unrepresentable and that the insert path rejects them and leaves the document unchanged; the `>` half is consistent with the round-trip guard, the `<` half may in fact be representable in a bare destination, so the precise boundary of that limitation is unverified.
- Not covered by this pass: the exiting performance question of whether the 2k tracking target is achievable, apps/web and website, gpui-base/gpui-kit internals, cross-platform behaviour (macOS arm64 only appears to be exercised), and any security testing beyond the scheme/escape inspection already recorded.
- I did not execute scripts/acceptance/g004-macos.sh or drive the GUI, so the claimed real-machine results (B1/B5/B6/B7/B8/B13, B12 grading) are taken as reported and only their documented evidence paths were checked for existence.
- I did not read editor-gpui/src/native_layout.rs, editor-typeset/src/lib.rs projection internals, or apps/desktop/src/workspace.rs in full; the checks on those files were targeted (layout sync/block_ranges, table_cells/leaf_spans plumbing, image paste and open-queue call sites).
- No tool was used to run cargo: `cargo fmt --check`, `cargo clippy`, `cargo test --workspace` (389 passed) and the ignored `native_long_document_input_to_paint` run (1k 30.0 ms / 2k 66.1 ms) were not reproduced here, only read in the report and docs.
- The GUI was not run and the acceptance script was not executed; my reading is limited to the script source and two archived logs, so the 11/11 and the screenshot-backed B items are taken on the evidence as written.
- There is no git CLI available, so branch composition (157 commits vs beta), tracking status and history could not be verified; version-control conclusions are inferred from `.gitignore` only, and the `.omx/` finding is based on that inference rather than on `git ls-files`.
- The Markdown parser itself cannot be executed here, so parser-behaviour claims that are only asserted in comments (for example that a `<`/`>` in a destination cannot be represented, and that `../shared/assets` intentionally yields an absolute reference) were not independently re-measured.
- Out of scope and not reviewed: apps/web and website, the vendored gpui-base internals (only the API shapes cited in the docs were followed), desktop `session.rs`/`local_ai.rs`/`document.rs`, and any cross-platform behaviour (all analysis assumes macOS/Linux).
- Per-caret timing breakdowns, CPU samples and the 82% incremental-parse hit rate quoted in the evidence doc were not reproducible without running the ignored benchmark, so those attribution claims remain unverified.
- This validation report could not be parsed after strict contract checks; no findings or verification claims from it were included.