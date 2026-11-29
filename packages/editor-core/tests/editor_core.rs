use inkpoint_editor_core::{
    BlockKind, InlineFormat, InlineMarkKind, MarkdownDocument, block_insert_markdown,
};

#[test]
fn block_ranges_use_utf8_bytes_and_slice_original_source() {
    let source = "# 标题\n\n> 第一段\n> 第二段\n\n- [x] 完成\n- 待办\n\n\x60\x60\x60rust\nfn main() {}\n\x60\x60\x60\n";
    let document = MarkdownDocument::new(source);
    let blocks = document.blocks().unwrap();

    assert_eq!(blocks[0].kind, BlockKind::Heading { level: 1 });
    assert_eq!(&source[blocks[0].range.clone()], "# 标题");
    assert_eq!(blocks[0].range.start, 0);

    let quote = blocks
        .iter()
        .find(|block| block.kind == BlockKind::Blockquote)
        .unwrap();
    assert_eq!(&source[quote.range.clone()], "> 第一段\n> 第二段");
    assert_eq!(quote.children.len(), 1);

    let list = blocks
        .iter()
        .find(|block| matches!(block.kind, BlockKind::List { .. }))
        .unwrap();
    assert!(matches!(
        list.children[0].kind,
        BlockKind::ListItem {
            checked: Some(true)
        }
    ));

    let code = blocks
        .iter()
        .find(|block| matches!(block.kind, BlockKind::Code { .. }))
        .unwrap();
    let BlockKind::Code {
        language: Some(range),
    } = &code.kind
    else {
        panic!("language range")
    };
    assert_eq!(&source[range.clone()], "rust");
}

/// A fence info string holding full-width punctuation still resolves.
///
/// Same root cause as the code-span mark: the info string is parsed from the
/// CJK-rewritten text, so ` ```「rust」 ` arrives carrying `一` and a plain
/// search in the original source found nothing. The language then silently
/// became `None`. Measured before the fix: `None` for the punctuated fence,
/// `Some("rust")` for the plain one.
#[test]
fn a_fence_info_string_with_cjk_punctuation_resolves() {
    let source = "```「rust」\ncode\n```\n";
    let blocks = MarkdownDocument::new(source).blocks().unwrap();
    let code = blocks
        .iter()
        .find(|block| matches!(block.kind, BlockKind::Code { .. }))
        .expect("the fence is a code block");
    let BlockKind::Code {
        language: Some(range),
    } = &code.kind
    else {
        panic!("the punctuated info string must resolve to a range");
    };
    assert_eq!(
        &source[range.clone()],
        "「rust」",
        "the range addresses the user's own bytes, punctuation intact"
    );
}

#[test]
fn markdown_source_round_trips_exactly_without_ast_serialization() {
    let source = "---\r\ntitle: exact\r\n---\r\n\r\n## Heading ##  \r\n\r\nText  \r\nline  \r\n\r\n<Table attr='x'>\r\n";
    let document = MarkdownDocument::new(source);
    assert_eq!(document.source(), source);
    assert_eq!(document.clone().into_source(), source);
    assert!(document.blocks().is_ok());
}

#[test]
fn block_projection_accepts_mdx_gfm_math_and_yaml_frontmatter() {
    let source = "---\ntitle: demo\n---\n\n<Callout>{value}</Callout>\n\n| a | b |\n| - | - |\n| x | y |\n\n$math$\n";
    let document = MarkdownDocument::new(source);
    let blocks = document.blocks().unwrap();

    assert!(
        blocks
            .iter()
            .any(|block| block.kind == BlockKind::Frontmatter)
    );
    assert!(blocks.iter().any(|block| block.kind == BlockKind::Table));
    assert!(blocks.iter().any(|block| block.kind == BlockKind::Html));
    assert!(
        blocks
            .iter()
            .all(|block| source.is_char_boundary(block.range.start)
                && source.is_char_boundary(block.range.end))
    );
}

#[test]
fn table_projection_excludes_delimiters_and_preserves_padding_and_inline_source() {
    let source = "|  **bold** \\| x  | |\n| --- | --- |\n| *y* |  z |\n";
    let blocks = MarkdownDocument::new(source).blocks().unwrap();
    let table = blocks
        .iter()
        .find(|block| block.kind == BlockKind::Table)
        .unwrap();
    assert_eq!(table.children.len(), 2);
    let header = &table.children[0];
    assert_eq!(header.kind, BlockKind::TableRow);
    assert_eq!(&source[header.range.clone()], "|  **bold** \\| x  | |");
    assert_eq!(header.children.len(), 2);
    assert_eq!(header.children[0].kind, BlockKind::TableCell);
    assert_eq!(
        &source[header.children[0].range.clone()],
        "  **bold** \\| x  "
    );
    assert_eq!(
        &source[header.children[0].content_range.clone()],
        "**bold** \\| x"
    );
    assert_eq!(&source[header.children[1].range.clone()], " ");
    assert!(header.children[1].content_range.is_empty());

    let body = &table.children[1];
    assert_eq!(&source[body.children[0].content_range.clone()], "*y*");
    assert_eq!(&source[body.children[1].content_range.clone()], "z");
    assert!(body.children.iter().all(|cell| {
        source.is_char_boundary(cell.range.start)
            && source.is_char_boundary(cell.range.end)
            && source.is_char_boundary(cell.content_range.start)
            && source.is_char_boundary(cell.content_range.end)
    }));
}

#[test]
fn heading_content_range_excludes_heading_markers_and_closing_hashes() {
    let source = "### **标题** ###\n\nBody\n";
    let heading = MarkdownDocument::new(source).blocks().unwrap().remove(0);

    assert_eq!(heading.kind, BlockKind::Heading { level: 3 });
    assert_eq!(&source[heading.range.clone()], "### **标题** ###");
    assert_eq!(&source[heading.content_range.clone()], "**标题**");
}

#[test]
fn table_projection_supports_rows_without_outer_delimiters() {
    let source = "A | B\n--- | ---\nC | D\n";
    let table = MarkdownDocument::new(source)
        .blocks()
        .unwrap()
        .into_iter()
        .find(|block| block.kind == BlockKind::Table)
        .unwrap();

    assert_eq!(table.children.len(), 2);
    assert_eq!(table.children[0].children.len(), 2);
    assert_eq!(
        &source[table.children[0].children[0].content_range.clone()],
        "A"
    );
    assert_eq!(
        &source[table.children[0].children[1].content_range.clone()],
        "B"
    );
    assert_eq!(
        &source[table.children[1].children[0].content_range.clone()],
        "C"
    );
}

#[test]
fn inline_marks_separate_content_syntax_and_nested_ranges() {
    let source = "中文 **加粗 _强调_** 与 [链接](https://example.test) ~~删除~~ \x60代码\x60";
    let marks = MarkdownDocument::new(source).inline_marks().unwrap();

    let strong = marks
        .iter()
        .find(|mark| mark.kind == InlineMarkKind::Strong)
        .unwrap();
    assert_eq!(&source[strong.range.clone()], "加粗 _强调_");
    assert_eq!(&source[strong.syntax_range.clone()], "**加粗 _强调_**");
    let emphasis = marks
        .iter()
        .find(|mark| mark.kind == InlineMarkKind::Emphasis)
        .unwrap();
    assert_eq!(&source[emphasis.range.clone()], "强调");
    let link = marks
        .iter()
        .find(|mark| matches!(mark.kind, InlineMarkKind::Link { .. }))
        .unwrap();
    assert_eq!(&source[link.range.clone()], "链接");
    assert_eq!(
        &source[link.syntax_range.clone()],
        "[链接](https://example.test)"
    );
}

/// A code span holding full-width punctuation still gets its mark.
///
/// The regression this pins: the parsed literal comes from the CJK-rewritten
/// text, so a span holding `「a」` carries `一a一`. Searching the original for
/// that value found nothing and the mark was dropped, which made the span stop
/// being treated as code — measured before the fix as zero code marks for
/// `` `「a」` `` while `` `a` `` produced one.
#[test]
fn a_code_span_with_cjk_punctuation_keeps_its_mark() {
    for source in ["值 `「a」` 结束", "值 `、` 结束", "值 `**「x」**` 结束"] {
        let marks = MarkdownDocument::new(source).inline_marks().unwrap();
        let code = marks
            .iter()
            .find(|mark| mark.kind == InlineMarkKind::Code)
            .unwrap_or_else(|| panic!("no code mark for {source:?}"));

        // The mark must address the original bytes, punctuation intact.
        let content = &source[code.range.clone()];
        assert!(
            content.contains('「') || content.contains('、'),
            "the mark keeps the source punctuation for {source:?}, got {content:?}"
        );
        assert!(
            source[code.syntax_range.clone()].starts_with('`'),
            "the syntax range still covers the backticks for {source:?}"
        );
    }
}

#[test]
fn markdown_commands_preserve_surrounding_source_and_check_utf8_ranges() {
    let document = MarkdownDocument::new("# 原题\n\n中文 body  \n");
    assert!(document.wrap_selection(3..4, "**", "**").is_err());

    let heading = document.set_heading(0..0, 2).unwrap();
    let document = document.apply(&heading).unwrap();
    assert_eq!(document.source(), "## 原题\n\n中文 body  \n");

    let paragraph_start = document.source().find("中文").unwrap();
    let list = document
        .toggle_line_prefix(paragraph_start..paragraph_start, "- ")
        .unwrap();
    let document = document.apply(&list).unwrap();
    assert_eq!(document.source(), "## 原题\n\n- 中文 body  \n");
}

#[test]
fn inline_format_toggle_round_trips_a_utf8_selection_and_empty_caret() {
    let document = MarkdownDocument::new("开头 中文 📝");
    let start = document.source().find("中文").unwrap();
    for format in [
        InlineFormat::Bold,
        InlineFormat::Italic,
        InlineFormat::Code,
        InlineFormat::Strikethrough,
    ] {
        for selection in [start..start, start..start + "中文".len()] {
            let edit = document
                .toggle_inline_mark(selection.clone(), format)
                .unwrap();
            let wrapped = document.apply(&edit).unwrap();
            assert_ne!(wrapped, document);
            let undo = wrapped
                .toggle_inline_mark(edit.selection_after, format)
                .unwrap();
            assert_eq!(undo.selection_after, selection);
            assert_eq!(wrapped.apply(&undo).unwrap(), document);
        }
    }
}

/// Applying an inline format must cover the *whole* selection, even when the
/// selected text contains the delimiter.
///
/// Interpolating the body raw silently truncated it: selecting `a**b` and
/// applying bold produced `**a**b**`, whose bold span is only `a` and whose
/// `b**` became literal text. A code span could not be fixed with a backslash at
/// all (escapes are literal inside code), so it lengthens the fence instead.
#[test]
fn inline_format_covers_a_selection_that_contains_the_delimiter() {
    // (selection, format, expected source)
    let cases = [
        ("a**b", InlineFormat::Bold, "**a\\**b** tail"),
        ("a*b", InlineFormat::Bold, "**a*b** tail"),
        ("a~~b", InlineFormat::Strikethrough, "~~a\\~~b~~ tail"),
        ("a*b*c", InlineFormat::Italic, "*a\\*b\\*c* tail"),
        // A code span uses a longer fence, not a backslash: inside code a
        // backslash is a literal character.
        ("a`b", InlineFormat::Code, "``a`b`` tail"),
        ("a``b", InlineFormat::Code, "```a``b``` tail"),
    ];
    for (text, format, want) in cases {
        let document = MarkdownDocument::new(format!("{text} tail"));
        let edit = document
            .toggle_inline_mark(0..text.len(), format)
            .expect("format applies");
        assert_eq!(
            document.apply(&edit).unwrap().source(),
            want,
            "{text:?} must be fully covered"
        );
    }
}

/// Wrapping and then unwrapping restores the source byte for byte.
///
/// This is the half that keeps the escape from leaking: removing a mark has to
/// undo the escaping too, or `**a\*\*b**` unwraps to `a\*\*b` instead of the
/// `a**b` the user started with. It also covers `selection_after`, which has to
/// span the *escaped* body — computing it from the original length left the
/// selection short, and a second toggle then wrapped a fragment a second time
/// (`****a\\\\****b**`).
#[test]
fn inline_format_toggle_restores_a_selection_containing_the_delimiter() {
    for text in ["plain", "a**b", "a*b", "a~~b", "a_b", "a*b*c"] {
        for format in [
            InlineFormat::Bold,
            InlineFormat::Italic,
            InlineFormat::Strikethrough,
        ] {
            let original = format!("{text} tail");
            let document = MarkdownDocument::new(original.clone());
            let edit = document.toggle_inline_mark(0..text.len(), format).unwrap();
            let wrapped = document.apply(&edit).unwrap();
            let undo = wrapped
                .toggle_inline_mark(edit.selection_after, format)
                .unwrap();
            assert_eq!(
                wrapped.apply(&undo).unwrap().source(),
                original,
                "{text:?} must survive a wrap/unwrap cycle"
            );
        }
    }
}

/// Unwrapping a code span must undo the *actual* fence, not a fixed one.
///
/// A code span's fence length depends on its body, and it carries a padding space
/// when the body starts or ends with a backtick. Case 2b used to strip a fixed
/// `delimiter.len()` from each side, so selecting the whole of `` `` `b `` `` and
/// toggling code produced `` ` `b ` `` — the padding stayed behind and the fence
/// shrank to one backtick. The result looked like a code span around ` `b `, not
/// the `b with a backtick the user had.
/// Unwrapping a code span whose fence is longer than one backtick.
///
/// Case 2a ("delimiters are immediately outside the selection") stripped a fixed
/// one byte per side, which is only right for a single-backtick fence. Measured
/// before the fix: unwrapping ``a`b`` with its content selected produced
/// "`a`b`" -- one backtick removed from each side, so the span was corrupted
/// rather than removed, and the visible text changed.
#[test]
fn unwrapping_a_multi_backtick_span_strips_its_own_fence() {
    // (source, selection of the content, expected source after toggling code)
    let cases = [
        ("``a`b`` tail", 2..5, "a`b tail"),
        ("```a``b``` tail", 3..7, "a``b tail"),
        ("`ab` tail", 1..3, "ab tail"),
        // A padded fence: the padding is part of the syntax, not the content.
        ("`` a`b `` tail", 3..6, "a`b tail"),
    ];
    for (source, selection, want) in cases {
        let document = MarkdownDocument::new(source);
        let edit = document
            .toggle_inline_mark(selection, InlineFormat::Code)
            .unwrap_or_else(|error| panic!("{source:?} must toggle: {error:?}"));
        assert_eq!(
            document.apply(&edit).unwrap().source(),
            want,
            "{source:?} must lose exactly its own fence"
        );
    }
}

#[test]
fn unwrapping_a_code_span_undoes_its_own_fence() {
    // (wrapped source, format, expected source after toggling the whole syntax)
    let cases = [
        ("`` `b `` tail", InlineFormat::Code, "`b tail"),
        ("``a`b`` tail", InlineFormat::Code, "a`b tail"),
        ("`ab` tail", InlineFormat::Code, "ab tail"),
        ("`` a`b `` tail", InlineFormat::Code, "a`b tail"),
        ("**ab** tail", InlineFormat::Bold, "ab tail"),
        ("**a\\**b** tail", InlineFormat::Bold, "a**b tail"),
        ("*a\\*b* tail", InlineFormat::Italic, "a*b tail"),
        ("~~a\\~~b~~ tail", InlineFormat::Strikethrough, "a~~b tail"),
    ];
    for (source, format, want) in cases {
        // The selection is the whole syntax, computed from the suffix rather than
        // hand-counted.
        let syntax_len = source.len() - " tail".len();
        let document = MarkdownDocument::new(source);
        let edit = document
            .toggle_inline_mark(0..syntax_len, format)
            .unwrap_or_else(|error| panic!("{source:?} must toggle: {error:?}"));
        assert_eq!(
            document.apply(&edit).unwrap().source(),
            want,
            "{source:?} must unwrap to its content"
        );
    }
}

#[test]
fn inline_format_toggle_preserves_nested_inner_marks() {
    let document = MarkdownDocument::new("**bold _emphasis_**");
    for range in [0..document.source().len(), 2..17] {
        let edit = document
            .toggle_inline_mark(range, InlineFormat::Bold)
            .unwrap();
        assert_eq!(document.apply(&edit).unwrap().source(), "bold _emphasis_");
    }
}

#[test]
fn find_matches_respects_options() {
    use inkpoint_editor_core::{FindOptions, find_matches};
    let text = "Hello world! hello, HELLO WORLD.";

    // Case insensitive
    let matches = find_matches(text, "hello", &FindOptions::default());
    assert_eq!(matches.len(), 3);

    // Case sensitive
    let matches = find_matches(
        text,
        "hello",
        &FindOptions {
            case_sensitive: true,
            whole_word: false,
            regex: false,
        },
    );
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0], 13..18);

    // Whole word
    let text2 = "cat category concatenate cat";
    let matches = find_matches(
        text2,
        "cat",
        &FindOptions {
            case_sensitive: false,
            whole_word: true,
            regex: false,
        },
    );
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0], 0..3);
    assert_eq!(matches[1], 25..28);

    // Regex
    let matches = find_matches(
        text,
        r"h\w+o",
        &FindOptions {
            case_sensitive: false,
            whole_word: false,
            regex: true,
        },
    );
    assert_eq!(matches.len(), 3);
}

#[test]
fn replace_single_and_all_matches() {
    use inkpoint_editor_core::{
        FindOptions, MarkdownDocument, find_matches, replace_all_matches, replace_single_match,
    };
    let doc = MarkdownDocument::new("foo bar foo baz foo");
    let matches = find_matches(doc.source(), "foo", &FindOptions::default());
    assert_eq!(matches.len(), 3);

    // Single replace
    let edit = replace_single_match(doc.source(), matches[1].clone(), "qux").unwrap();
    let updated = doc.apply(&edit).unwrap();
    assert_eq!(updated.source(), "foo bar qux baz foo");

    // Replace all
    let edit_all = replace_all_matches(doc.source(), &matches, "qux").unwrap();
    let updated_all = doc.apply(&edit_all).unwrap();
    assert_eq!(updated_all.source(), "qux bar qux baz qux");
}

#[test]
fn document_metrics_calculation() {
    use inkpoint_editor_core::calculate_document_metrics;
    let markdown =
        "# Title\n\nThis is a test of English words.\n\n这是中文测试：包含标点与 English 混合。";
    let metrics = calculate_document_metrics(markdown);
    assert_eq!(metrics.lines, 5);
    assert!(metrics.characters > 30);
    assert!(metrics.words > 10);
}

/// One parse must produce exactly what two separate parses produced.
///
/// `blocks_and_inline_marks` exists only to avoid building the same AST twice,
/// so the whole point is that nothing about the products may change. Comparing
/// against the single-product methods is the assertion that keeps this a pure
/// optimization: if either walk ever diverges, this fails instead of silently
/// rendering a document that differs from what the parse reported.
#[test]
fn shared_parse_matches_the_individual_products() {
    let sources = [
        "# 标题\n\n段落 **加粗** 与 [链接](https://example.test)\n",
        "| 左 | 右 |\n| --- | --- |\n| 甲 | 乙 |\n",
        "> 引用\n> 续行\n\n- 一\n- 二\n\n```rust\nfn main() {}\n```\n",
        "中文 **加粗 _强调_** 与 `「全角」` 结束\n",
        "纯文本，没有任何语法。\n",
        "",
    ];
    for source in sources {
        let document = MarkdownDocument::new(source);
        let (blocks, marks) = document.blocks_and_inline_marks().unwrap();
        assert_eq!(
            blocks,
            document.blocks().unwrap(),
            "blocks differ for {source:?}"
        );
        assert_eq!(
            marks,
            document.inline_marks().unwrap(),
            "marks differ for {source:?}"
        );
    }
}

/// A link destination with CJK punctuation keeps the user's bytes.
///
/// The destination is parsed from the CJK-rewritten text, so `文件「甲」.md`
/// arrives as `文件一甲一.md`. Publishing that verbatim made the opener look for
/// a file that does not exist — measured before the fix as exactly that
/// substitution for both links and images, while a plain ASCII path was fine.
#[test]
fn a_link_destination_with_cjk_punctuation_keeps_the_source_bytes() {
    for (source, expected) in [
        ("见 [文档](文件「甲」.md) 结束", "文件「甲」.md"),
        ("见 [文档](a「b」c.md) 结束", "a「b」c.md"),
        ("见 [文档](<文件「甲」.md>) 结束", "文件「甲」.md"),
        // No CJK punctuation: unchanged, so the fix cannot be "always rewrite".
        ("见 [文档](plain.md) 结束", "plain.md"),
        // Percent-encoding is not punctuation and must survive as written.
        ("见 [文档](a%20b.md) 结束", "a%20b.md"),
    ] {
        let marks = MarkdownDocument::new(source).inline_marks().unwrap();
        let destination = marks
            .iter()
            .find_map(|mark| match &mark.kind {
                InlineMarkKind::Link { destination } => Some(destination.as_str()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("no link mark for {source:?}"));
        assert_eq!(destination, expected, "destination for {source:?}");
    }
}

/// An image source with CJK punctuation keeps the user's bytes.
#[test]
fn an_image_source_with_cjk_punctuation_keeps_the_source_bytes() {
    let source = "![图](pic「x」.png)";
    let marks = MarkdownDocument::new(source).inline_marks().unwrap();
    let image = marks
        .iter()
        .find_map(|mark| match &mark.kind {
            InlineMarkKind::Image { source, .. } => Some(source.as_str()),
            _ => None,
        })
        .expect("an image mark");
    assert_eq!(image, "pic「x」.png");
}

/// Inserting a block-shaped piece of Markdown at a block boundary.
///
/// Reproduces the real-machine result: pasting an image into a freshly opened
/// document put the reference at offset 0, ahead of `#`, and the saved source
/// `![image](./pics/a.png)# 标题` parses as two paragraphs. The caret cannot be
/// placed at 0 through the view — `set_caret(0)` snaps into the heading's text —
/// which is why the rule is a pure function tested here.
#[test]
fn block_insert_before_a_marker_keeps_its_own_line() {
    let source = "# 标题\n\n正文。\n";
    assert_eq!(
        block_insert_markdown(source, 0, "![image](./pics/a.png)"),
        "![image](./pics/a.png)\n\n",
        "the heading must keep its marker on its own line"
    );
}

/// Inside a block's text the insert stays inline.
///
/// The first version of this fix added a blank line on both sides
/// unconditionally, which turned `# 标题` into an empty `# ` marker plus a
/// paragraph. Measured by that test failing with
/// `"# \n\n![image](./pics/a.png)\n\n标题\n\n正文。\n"`.
#[test]
fn block_insert_inside_block_text_stays_inline() {
    let source = "# 标题\n\n正文。\n";
    assert_eq!(
        block_insert_markdown(source, 2, "![image](./pics/a.png)"),
        "![image](./pics/a.png)",
        "text after the marker is not a block boundary"
    );
    // A list item's text is the same case, not a boundary.
    assert_eq!(
        block_insert_markdown("- 项目\n", 2, "![image](./a.png)"),
        "![image](./a.png)"
    );
}

/// A paragraph start is not a marker, so no separator is added there either.
#[test]
fn block_insert_at_a_paragraph_start_needs_no_separator() {
    assert_eq!(
        block_insert_markdown("正文。\n", 0, "![image](./a.png)"),
        "![image](./a.png)"
    );
}

/// A collapsed-caret format must not land in front of a block marker.
///
/// Measured on the packaged app: Bold with the caret at offset 0 of `# 修复验证`
/// produced `****# 修复验证`, and the heading stopped being a heading — the same
/// class of damage as pasting an image at the document start. The caret is moved to
/// the block's content start instead, so the marker stays first.
#[test]
fn a_collapsed_caret_at_a_block_start_keeps_the_marker_first() {
    let cases = [
        ("# 标题\n\n正文。\n", "## **标题**"),
        ("- 项目\n", "- **项目**"),
        ("> 引用\n", "> **引用**"),
    ];
    for (source, expected_start) in cases {
        let document = MarkdownDocument::new(source);
        let edit = document
            .toggle_inline_mark(0..0, InlineFormat::Bold)
            .expect("the format applies");
        let out = document.apply(&edit).unwrap().source().to_string();
        // The marker must still be first: the delimiters go inside the block.
        assert!(
            !out.starts_with("**"),
            "{source:?} lost its marker: {out:?}"
        );
        assert!(
            out.starts_with(&expected_start[..1]),
            "{source:?} must still start with its marker: {out:?}"
        );
        assert!(
            out.contains("**"),
            "{source:?} must gain the delimiters: {out:?}"
        );
    }
}
