//! Guard: no key binding may be written in a spelling the static parser rejects.
//!
//! `KeyBinding::new` parses without knowing the host OS, so it cannot resolve the
//! `secondary-` alias — it panics. That panic happens while the window is being
//! built, which means the application does not start at all, and no unit test
//! covers the binding list because it is assembled inside `app.run`.
//!
//! A source scan is the cheapest thing that catches it: the alternative is a
//! hand-maintained copy of the binding list, which would drift from the real one.

use std::fs;
use std::path::{Path, PathBuf};

/// Every `.rs` file under `dir`, recursively.
fn sources(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found.push(path);
        }
    }
}

/// The first string literal on each `KeyBinding::new(` line.
///
/// The binding call always takes the keystroke first, and the keystrokes in this
/// codebase are either a literal on that line or a `shortcuts::key(...)` call,
/// which resolves per platform. Only the literals can carry a bad spelling.
fn literal_keystrokes(source: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in source.lines() {
        let Some(rest) = line.split("KeyBinding::new(").nth(1) else {
            continue;
        };
        let trimmed = rest.trim_start();
        let Some(body) = trimmed.strip_prefix('"') else {
            continue;
        };
        if let Some(end) = body.find('"') {
            found.push(body[..end].to_owned());
        }
    }
    found
}

/// No binding uses the alias the static parser cannot resolve.
///
/// `KeyBinding::new` is the static constructor; `secondary-` there is a startup
/// panic. The dynamic `KeyBinding::load` does resolve it, so a file that calls
/// `load` is allowed to mention the alias.
#[test]
fn no_static_binding_uses_secondary() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    sources(&root.join("src"), &mut files);
    sources(&root.join("..").join("..").join("packages"), &mut files);

    let mut offenders = Vec::new();
    for file in files {
        let Ok(source) = fs::read_to_string(&file) else {
            continue;
        };
        for keystroke in literal_keystrokes(&source) {
            if keystroke.contains("secondary") {
                offenders.push(format!("{}: {keystroke}", file.display()));
            }
        }
    }

    assert!(
        offenders.is_empty(),
        "`secondary-` is only resolved by `KeyBinding::load`; a static binding with it panics at \
         startup:\n{}",
        offenders.join("\n")
    );
}

/// The scan actually reads bindings, so a silent zero-match cannot pass it.
#[test]
fn the_scan_finds_the_bindings_that_exist() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    sources(&root.join("src"), &mut files);
    sources(&root.join("..").join("..").join("packages"), &mut files);

    let total: usize = files
        .iter()
        .filter_map(|file| fs::read_to_string(file).ok())
        .map(|source| literal_keystrokes(&source).len())
        .sum();
    assert!(
        total > 20,
        "the binding scan found only {total} literal keystrokes, so it is not reading the code"
    );
}

/// The parser rejects the alias, which is why the scan exists.
///
/// Pinned here rather than assumed: if a future gpui release learns to resolve
/// `secondary-` statically, this test fails and the guard above can be deleted.
#[test]
fn the_static_parser_still_rejects_the_alias() {
    assert!(gpui_kit::Keystroke::parse("secondary-=").is_err());
    assert!(gpui_kit::Keystroke::parse("cmd-=").is_ok());
}
