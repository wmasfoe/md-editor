use std::{cell::RefCell, rc::Rc};

use gpui_kit::{
    ClipboardEntry, ClipboardItem, ClipboardString, EntityInputHandler, Image, ImageFormat,
    OperatingSystem, TestAppContext,
};
use inkpoint_editor_gpui::{ImagePaste, TypesetView};

#[gpui_kit::test]
fn image_paste_obeys_host_capability_and_editing_state(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "abc"));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| view.focus(window, cx));
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    let events = Rc::new(RefCell::new(Vec::new()));
    let captured = events.clone();
    let (subscription, paste_key) = vcx.update(|_, cx| {
        let subscription = cx.subscribe(&view, move |_, event: &ImagePaste, _| {
            captured.borrow_mut().push(event.clone())
        });
        let key = if cx.platform_info().os == OperatingSystem::Mac {
            "cmd-v"
        } else {
            "ctrl-v"
        };
        (subscription, key)
    });
    let _subscription = subscription;
    vcx.run_until_parked();
    let image = Image::from_bytes(ImageFormat::Png, vec![1, 2, 3]);
    let mixed = ClipboardItem {
        entries: vec![
            ClipboardEntry::Image(image.clone()),
            ClipboardEntry::String(ClipboardString::new("X".into())),
        ],
    };
    // Hosts without image storage retain the text fallback for mixed content.
    vcx.update(|_, cx| {
        cx.write_to_clipboard(mixed.clone());
        view.update(cx, |view, cx| view.set_caret(2, cx));
    });
    vcx.simulate_keystrokes(paste_key);
    assert!(events.borrow().is_empty());
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.markdown().to_string()),
        "abXc"
    );
    vcx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.set_image_paste_enabled(true);
            view.set_caret(2, cx);
        })
    });
    vcx.simulate_keystrokes(paste_key);
    assert_eq!(events.borrow().len(), 1);
    assert_eq!(events.borrow()[0].target.selection, 2..2);
    assert_eq!(events.borrow()[0].image, image);
    let target = events.borrow()[0].target.clone();
    vcx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.set_caret(0, cx);
            assert!(
                view.insert_image_if_unchanged(&target, "./assets/image.png", cx)
                    .is_err()
            );
            view.set_caret(2, cx);
        });
    });
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.markdown().to_string()),
        "abXc"
    );
    vcx.update(|_, cx| view.update(cx, |view, cx| view.set_readonly(true, cx)));
    vcx.simulate_keystrokes(paste_key);
    assert_eq!(events.borrow().len(), 1);
    assert!(view.read_with(&*vcx, |view, _| view.last_error().is_some()));
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.set_readonly(false, cx);
            view.replace_and_mark_text_in_range(None, "z", Some(1..1), window, cx);
        })
    });
    assert!(view.read_with(&*vcx, |view, _| view.composing()));
    vcx.simulate_keystrokes(paste_key);
    assert_eq!(events.borrow().len(), 1);
    assert!(view.read_with(&*vcx, |view, _| {
        view.last_error().unwrap().contains("composition")
    }));
}

/// A configured image directory must not be silently unusable.
///
/// `insert_image_if_unchanged` used to accept only a literal `./assets/` prefix
/// made of ASCII bytes. Every other legitimate configuration — `./pics`,
/// `${filename}` folders, absolute paths, a directory with a space, a CJK
/// directory name — wrote the image to disk and then refused the reference, so
/// the document never changed and the user saw "The image path is not a safe
/// relative assets path." for a file that was already saved.
///
/// The guard's real job is narrower: keep a host bug from writing a scheme into
/// the document, and make sure what lands parses back as the same image. Each
/// case gets a fresh view so no undo is needed to reset the document.
#[gpui_kit::test]
fn image_reference_accepts_every_representable_destination(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);

    // Every form `image_assets::reference_for` can produce, including the two it
    // angle-brackets. All of them name a real file, so all must be insertable.
    //
    // `${filename}` is deliberately absent: it is a *setting*, expanded by
    // `expand_filename` before any reference exists, so a reference never
    // contains it. Measured: the setting produces `./notes/image-….png`, never
    // the literal variable. The `${filename}` setting is covered end-to-end in
    // `apps/desktop/tests/image_assets.rs`.
    let accepted = [
        "./assets/image-1.png",
        "./pics/image-1.png",
        "./image-1.png",
        "/Users/example/images/image-1.png",
        "<./My Images/image-1.png>",
        "<./a(b).png>",
        "./图片/截图.png",
        // `reference_for` escapes `&` and `\` inside the brackets so the parser
        // does not decode a character reference or eat an escape. These are the
        // forms it actually emits, so they must be insertable.
        "<./a\\&b.png>",
        "<./a\\&amp;b.png>",
        "<./a\\\\b.png>",
        "<./A \\& B/image-1.png>",
    ];
    for reference in accepted {
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "abc"));
        for _ in 0..2 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        let target = paste_target(&view, vcx);
        let result = vcx.update(|_, cx| {
            view.update(cx, |view, cx| {
                view.insert_image_if_unchanged(&target, reference, cx)
            })
        });
        assert!(
            result.is_ok(),
            "a representable destination must be insertable, {reference:?} failed: {result:?}"
        );
        let markdown = view.read_with(&*vcx, |view, _| view.markdown().to_string());
        assert!(
            markdown.contains(reference),
            "the reference must land in the document: {markdown:?}"
        );
    }

    // A scheme or an injection must still be refused: this is the case the guard
    // exists for. Each of these, if written into the document, would either load
    // remote content or close the destination and inject Markdown of its own.
    // Measured: every one of them is rejected, by the scheme check or by the
    // round-trip check (the destination does not parse back to itself).
    let refused = [
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        "data:image/png;base64,AAAA",
        "vbscript:x",
        "file:///etc/passwd",
        "https://example.com/a.png",
        "./a.png) <script>",
        "./a.png)[x](javascript:alert(1))",
        "./a.png)![y](javascript:alert(1))",
        "./a.png\n\n![y](javascript:alert(1))",
        "<./a.png> extra",
        "./a.png\" onerror=\"alert(1)",
        // Unescaped: the parser decodes the reference and names a different file,
        // so writing it would point the document at something else.
        "<./a&amp;b.png>",
        "<./a&#65;b.png>",
    ];
    for reference in refused {
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "abc"));
        for _ in 0..2 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        let target = paste_target(&view, vcx);
        let result = vcx.update(|_, cx| {
            view.update(cx, |view, cx| {
                view.insert_image_if_unchanged(&target, reference, cx)
            })
        });
        assert!(
            result.is_err(),
            "{reference:?} must not be written into the document: it either carries a \
             scheme or would not parse back to itself"
        );
    }
}

/// Pasting an image at the start of a document must not destroy the first block.
///
/// An image is a block of its own, but the reference is plain text: inserting it
/// at offset 0 of `# 标题\n\n正文。` spliced it onto the heading marker and the
/// saved source became `![image](./pics/a.png)# 标题`. Measured on a real paste
/// in the packaged app, and that source parses as two paragraphs — the heading is
/// silently gone. Found by the real-machine acceptance pass, not by a unit test.
///
/// The reference therefore carries the blank line its own block needs, on
/// whichever side the adjacent text would otherwise merge with it.
/// An image pasted into a heading's text stays inline and keeps the heading.
///
/// The offset-0 case — pasting into a freshly opened document, ahead of a leading
/// `#` — cannot be driven from here because `set_caret(0)` snaps to the start of
/// the heading's text. That decision is covered as a pure function in
/// `typeset_view::image_insert_tests`; this checks the view path really applies
/// it and that the block survives.
#[gpui_kit::test]
fn an_image_pasted_into_a_heading_keeps_the_heading(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);

    let document = "# 标题\n\n正文。\n";
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, document));
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.set_caret(2, cx);
        });
        window.draw(cx).clear(cx);
    });
    vcx.run_until_parked();

    let target = paste_target(&view, vcx);
    let result = vcx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.insert_image_if_unchanged(&target, "./pics/a.png", cx)
        })
    });
    assert!(result.is_ok(), "the insert must be accepted: {result:?}");

    let markdown = view.read_with(&*vcx, |view, _| view.markdown().to_string());
    assert_eq!(markdown, "# ![image](./pics/a.png)标题\n\n正文。\n");

    let blocks = inkpoint_editor_core::MarkdownDocument::new(&markdown)
        .blocks()
        .expect("the result must parse");
    assert!(
        blocks.iter().any(|block| matches!(
            block.kind,
            inkpoint_editor_core::BlockKind::Heading { level: 1 }
        )),
        "the heading must survive: {markdown:?}"
    );
}

/// Drives one real image paste and returns the target it captured.
///
/// The insert path only runs against a target taken from an actual paste, so the
/// test uses the same clipboard → keystroke route the user does rather than
/// fabricating a `PasteTarget`.
fn paste_target(
    view: &gpui_kit::Entity<TypesetView>,
    vcx: &mut gpui_kit::VisualTestContext,
) -> inkpoint_editor_gpui::PasteTarget {
    use std::{cell::RefCell, rc::Rc};

    let events = Rc::new(RefCell::new(Vec::new()));
    let captured = events.clone();
    let (subscription, paste_key) = vcx.update(|_, cx| {
        let subscription = cx.subscribe(view, move |_, event: &ImagePaste, _| {
            captured.borrow_mut().push(event.clone())
        });
        let key = if cx.platform_info().os == OperatingSystem::Mac {
            "cmd-v"
        } else {
            "ctrl-v"
        };
        (subscription, key)
    });
    let _subscription = subscription;
    vcx.run_until_parked();
    let image = Image::from_bytes(ImageFormat::Png, vec![1, 2, 3]);
    vcx.update(|_, cx| {
        cx.write_to_clipboard(ClipboardItem {
            entries: vec![ClipboardEntry::Image(image.clone())],
        });
        view.update(cx, |view, cx| {
            view.set_image_paste_enabled(true);
            view.set_caret(2, cx);
        });
    });
    vcx.simulate_keystrokes(paste_key);
    events.borrow()[0].target.clone()
}
