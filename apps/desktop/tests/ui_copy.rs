//! The strings a user reads are English.
//!
//! The app's menus, settings and status lines are written in English; a Chinese
//! string in one of them is a stray, not a translation. Test fixtures that hold
//! Chinese as *content* are out of scope: the scan stops at the test module and
//! skips comments, which may quote real examples.

use std::fs;
use std::path::{Path, PathBuf};

/// Whether `text` contains characters from the CJK blocks the app writes in.
fn has_cjk(text: &str) -> bool {
    text.chars().any(|character| {
        ('\u{4e00}'..='\u{9fff}').contains(&character)
            || ('\u{3000}'..='\u{303f}').contains(&character)
            || ('\u{ff00}'..='\u{ffef}').contains(&character)
    })
}

fn sources(directory: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory)
        .expect("a readable source tree")
        .flatten()
    {
        let path = entry.path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().and_then(|extension| extension.to_str()) == Some("rs") {
            // A `tests.rs` is Chinese content in fixtures, not copy: the whole file
            // is the test module, so cutting at `#[cfg(test)]` cannot exclude it.
            if path.file_name().and_then(|name| name.to_str()) != Some("tests.rs") {
                found.push(path);
            }
        }
    }
}

#[test]
fn no_user_facing_copy_is_chinese() {
    // The window's copy lives in two crates: the desktop host and the editor view
    // that draws the find bar. Scanning only the host is what let the search panel
    // stay Chinese while the rest of the window was English.
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let roots = [
        manifest.join("src"),
        manifest.join("../../packages/editor-gpui/src"),
    ];
    let mut files = Vec::new();
    for root in roots {
        sources(&root, &mut files);
    }
    assert!(!files.is_empty(), "the scan found no sources");

    let mut offenders = Vec::new();
    for file in files {
        let text = fs::read_to_string(&file).expect("a readable source file");
        let body = text.split("#[cfg(test)]").next().unwrap_or_default();
        for (index, line) in body.lines().enumerate() {
            if line.trim_start().starts_with("//") || !has_cjk(line) {
                continue;
            }
            // The local model's instruction prompt is model input, not copy: it
            // tells the model to continue the text, and its language is part of the
            // prompt rather than something a user reads in the window.
            if line.contains("你是一个无缝文本续写引擎") || line.contains("【光标前文】")
            {
                continue;
            }
            offenders.push(format!("{}:{}: {}", file.display(), index + 1, line.trim()));
        }
    }

    assert!(
        offenders.is_empty(),
        "Chinese copy in user-facing code:\n{}",
        offenders.join("\n")
    );
}
