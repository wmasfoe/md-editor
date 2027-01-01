use std::{
    cell::Cell,
    time::{SystemTime, UNIX_EPOCH},
};

use super::*;
use crate::file_commands::document::selected_prompt_path;
use crate::save_runtime::SavePathResolution;

struct Fixture(PathBuf);

impl Fixture {
    fn new(label: &str) -> Self {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "inkpoint-save-{label}-{}-{time}",
            std::process::id()
        ));
        fs::create_dir(&root).unwrap();
        Self(fs::canonicalize(root).unwrap())
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn assert_no_temporary_entries(&self) {
        assert!(fs::read_dir(&self.0).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains(".tmp-")));
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn context(
    source: Option<PathBuf>,
    locked: Vec<PathBuf>,
    predecessor: Option<u64>,
) -> OrderedSaveContext {
    OrderedSaveContext {
        batch_id: 1,
        document_generation: 2,
        source_path: source,
        protected_paths: locked,
        previous_confirmed_sequence: predecessor,
    }
}

fn commit(
    path: &Path,
    expected: Option<&str>,
    bytes: &[u8],
    scope: &OrderedSaveContext,
    sequence: u64,
    previous: &mut Option<ConfirmedSave>,
) -> SaveCommitResult {
    commit_ordered_save(
        (path, expected, false),
        bytes,
        &SaveProtection::capture(scope).unwrap(),
        (scope, sequence, previous),
        File::sync_all,
        |_| Ok(()),
    )
}

fn assert_rejected(result: SaveCommitResult, code: &str) {
    assert!(
        matches!(result, SaveCommitResult::Failed { phase: "validation", error_code } if error_code == code)
    );
}

#[test]
fn save_target_checks_final_extension_and_requires_exact_confirmation_for_a_collision() {
    let fixture = Fixture::new("extension");
    let locked = fixture.path("locked.md");
    let existing = fixture.path("existing.md");
    fs::write(&locked, b"locked").unwrap();
    fs::write(&existing, b"existing").unwrap();
    let scope = context(None, vec![locked.clone()], None);
    let protection = SaveProtection::capture(&scope).unwrap();
    let allowed = Cell::new(0);

    for (name, reject) in [
        ("locked", Some("save-target-locked")),
        ("existing", Some("save-target-extension-collision")),
        ("existing.md", None),
        ("new", None),
    ] {
        let (resolution, added) = selected_prompt_path(fixture.path(name));
        let SavePathResolution::Selected { path, .. } = resolution else {
            panic!("expected selection")
        };
        let result = commit_ordered_save(
            (&path, None, added),
            b"draft",
            &protection,
            (&scope, 1, &mut None),
            File::sync_all,
            |_| {
                allowed.set(allowed.get() + 1);
                Ok(())
            },
        );
        if let Some(code) = reject {
            assert_rejected(result, code);
        } else {
            assert!(matches!(result, SaveCommitResult::Committed { .. }));
        }
    }
    assert_eq!(allowed.get(), 2);
    assert_eq!(fs::read(&locked).unwrap(), b"locked");
    assert_eq!(fs::read(&existing).unwrap(), b"draft");
    assert_eq!(fs::read(fixture.path("new.md")).unwrap(), b"draft");
    fixture.assert_no_temporary_entries();
}

#[test]
fn save_target_preserves_version_chain_across_own_atomic_replacements() {
    let fixture = Fixture::new("chain");
    let target = fixture.path("current.md");
    fs::write(&target, b"v0").unwrap();
    let initial_version = content_version(b"v0");
    let mut previous = None;
    for sequence in 1u64..=3 {
        let scope = context(
            Some(target.clone()),
            vec![],
            sequence.checked_sub(1).filter(|n| *n > 0),
        );
        let text = format!("v{sequence}");
        let result = commit(
            &target,
            Some(&initial_version),
            text.as_bytes(),
            &scope,
            sequence,
            &mut previous,
        );
        assert!(
            matches!(result, SaveCommitResult::Committed { version, .. } if version == content_version(text.as_bytes()))
        );
        assert_eq!(fs::read(&target).unwrap(), text.as_bytes());
    }
    fixture.assert_no_temporary_entries();
}

#[test]
fn save_target_version_chain_checks_externally_changed_bytes_and_replaced_identity() {
    for replace_inode in [false, true] {
        let fixture = Fixture::new("external");
        let target = fixture.path("current.md");
        fs::write(&target, b"v0").unwrap();
        let initial_version = content_version(b"v0");
        let mut previous = None;
        let result = commit(
            &target,
            Some(&initial_version),
            b"v1",
            &context(Some(target.clone()), vec![], None),
            1,
            &mut previous,
        );
        assert!(matches!(result, SaveCommitResult::Committed { .. }));
        let external: &[u8] = if replace_inode {
            let replacement = fixture.path("replacement.md");
            fs::write(&replacement, b"v1").unwrap();
            fs::rename(replacement, &target).unwrap();
            b"v1"
        } else {
            fs::write(&target, b"outside").unwrap();
            b"outside"
        };
        let result = commit(
            &target,
            Some(&initial_version),
            b"v2",
            &context(Some(target.clone()), vec![], Some(1)),
            2,
            &mut previous,
        );
        if replace_inode {
            assert_rejected(result, "save-target-identity-changed");
        } else {
            assert!(matches!(
                result,
                SaveCommitResult::Conflict {
                    reason: "target-changed",
                    ..
                }
            ));
        }
        assert_eq!(fs::read(&target).unwrap(), external);
        assert!(previous.is_none());
        fixture.assert_no_temporary_entries();
    }
}

#[test]
fn save_target_never_rebases_on_an_unconfirmed_predecessor() {
    let fixture = Fixture::new("unconfirmed");
    let target = fixture.path("current.md");
    fs::write(&target, b"v0").unwrap();
    let initial_version = content_version(b"v0");
    let mut previous = None;
    let result = commit(
        &target,
        Some(&initial_version),
        b"v0",
        &context(Some(target.clone()), vec![], None),
        1,
        &mut previous,
    );
    assert!(matches!(result, SaveCommitResult::Committed { .. }));
    assert_rejected(
        commit(
            &target,
            Some(&initial_version),
            b"unconfirmed",
            &context(Some(target.clone()), vec![], None),
            2,
            &mut previous,
        ),
        "save-predecessor-unconfirmed",
    );
    assert_eq!(fs::read(&target).unwrap(), b"v0");
    fixture.assert_no_temporary_entries();
}

#[test]
fn save_target_carries_native_no_write_proof_but_rechecks_disk_before_third_save() {
    for (cancelled, external) in [(true, false), (false, false), (false, true)] {
        let fixture = Fixture::new("confirmed-gap");
        let target = fixture.path("current.md");
        fs::write(&target, b"initial").unwrap();
        let initial = content_version(b"initial");
        let mut previous = None;
        let first = context(Some(target.clone()), vec![], None);
        assert!(matches!(
            commit(&target, Some(&initial), b"first", &first, 1, &mut previous),
            SaveCommitResult::Committed { version, .. } if version == content_version(b"first")
        ));
        let follower = context(Some(target.clone()), vec![], Some(1));
        if cancelled {
            retain_confirmed_after_no_write(&mut previous, &follower, 2);
        } else {
            let failure = commit_ordered_save(
                (&target, Some(&initial), false),
                b"middle",
                &SaveProtection::capture(&follower).unwrap(),
                (&follower, 2, &mut previous),
                |_| Err(io::Error::other("injected sync failure")),
                |_| panic!("a failed write must not grant asset access"),
            );
            assert!(matches!(
                failure,
                SaveCommitResult::Failed {
                    phase: "temp-sync",
                    ..
                }
            ));
        }
        let receipt = previous.as_ref().unwrap();
        assert_eq!((receipt.sequence, receipt.through_sequence), (1, 2));
        assert_eq!(fs::read(&target).unwrap(), b"first");
        if external {
            fs::write(&target, b"external").unwrap();
        }
        let third = commit(
            &target,
            Some(&initial),
            b"third",
            &follower,
            3,
            &mut previous,
        );
        if external {
            assert!(matches!(
                third,
                SaveCommitResult::Conflict {
                    reason: "target-changed",
                    ..
                }
            ));
            assert_eq!(fs::read(&target).unwrap(), b"external");
            assert!(previous.is_none());
        } else {
            assert!(
                matches!(third, SaveCommitResult::Committed { version, .. } if version == content_version(b"third"))
            );
            assert_eq!(fs::read(&target).unwrap(), b"third");
            assert_eq!(previous.unwrap().sequence, 3);
        }
        fixture.assert_no_temporary_entries();
    }
}

#[test]
fn save_target_does_not_bridge_unobserved_or_cross_target_attempts() {
    for gap in [
        "missing",
        "unconfirmed",
        "other-target",
        "different-generation",
    ] {
        let fixture = Fixture::new("unproven-gap");
        let target = fixture.path("current.md");
        let other = fixture.path("other.md");
        fs::write(&target, b"initial").unwrap();
        fs::write(&other, b"other").unwrap();
        let initial = content_version(b"initial");
        let mut previous = None;
        let first = context(Some(target.clone()), vec![], None);
        let follower = context(Some(target.clone()), vec![], Some(1));
        assert!(matches!(
            commit(&target, Some(&initial), b"first", &first, 1, &mut previous),
            SaveCommitResult::Committed { .. }
        ));
        match gap {
            "unconfirmed" => retain_confirmed_after_no_write(&mut previous, &follower, 2),
            "other-target" => {
                let rejected = commit_ordered_save(
                    (&other, None, false),
                    b"middle",
                    &SaveProtection::capture(&follower).unwrap(),
                    (&follower, 2, &mut previous),
                    |_| Err(io::Error::other("injected cross-target failure")),
                    |_| panic!("a failed write must not grant asset access"),
                );
                assert!(matches!(
                    rejected,
                    SaveCommitResult::Failed {
                        phase: "temp-sync",
                        ..
                    }
                ));
                assert_eq!(fs::read(&other).unwrap(), b"other");
                assert!(previous.is_none());
            }
            "different-generation" => {
                let mut other_generation = context(Some(target.clone()), vec![], Some(1));
                other_generation.document_generation += 1;
                retain_confirmed_after_no_write(&mut previous, &other_generation, 2);
                assert!(previous.is_none());
            }
            _ => {}
        }
        let scope = if gap == "unconfirmed" {
            &first
        } else {
            &follower
        };
        let result = commit(&target, Some(&initial), b"third", scope, 3, &mut previous);
        if gap == "missing" || gap == "unconfirmed" {
            assert_rejected(result, "save-predecessor-unconfirmed");
        } else {
            assert!(matches!(
                result,
                SaveCommitResult::Conflict {
                    reason: "target-changed",
                    ..
                }
            ));
        }
        assert_eq!(fs::read(&target).unwrap(), b"first");
        fixture.assert_no_temporary_entries();
    }
}

#[test]
fn save_target_does_not_create_unknown_parents_and_never_clobbers_late_occupants() {
    let fixture = Fixture::new("late");
    let scope = context(None, vec![], None);
    assert_rejected(
        commit(
            &fixture.path("missing/post.md"),
            None,
            b"draft",
            &scope,
            1,
            &mut None,
        ),
        "save-target-unverifiable",
    );
    assert!(!fixture.path("missing").exists());

    let target = fixture.path("fresh.md");
    let result = commit_ordered_save(
        (&target, None, false),
        b"draft",
        &SaveProtection::capture(&scope).unwrap(),
        (&scope, 1, &mut None),
        |file| {
            fs::write(&target, b"late owner")?;
            file.sync_all()
        },
        |_| panic!("must not grant asset access"),
    );
    assert_rejected(result, "save-target-identity-changed");
    assert_eq!(fs::read(target).unwrap(), b"late owner");
    fixture.assert_no_temporary_entries();
}

#[cfg(unix)]
#[test]
fn save_target_refuses_leaf_and_parent_aliases_and_cleans_staged_redirects() {
    use std::os::unix::fs::symlink;

    let fixture = Fixture::new("alias");
    let locked_dir = fixture.path("protected");
    let write_dir = fixture.path("writable");
    fs::create_dir(&locked_dir).unwrap();
    fs::create_dir(&write_dir).unwrap();
    let locked = locked_dir.join("post.md");
    fs::write(&locked, b"protected text").unwrap();
    let scope = context(None, vec![locked.clone()], None);
    let alias = fixture.path("alias.md");
    symlink(&locked, &alias).unwrap();
    assert_rejected(
        commit(&alias, None, b"draft", &scope, 1, &mut None),
        "save-target-locked",
    );
    let hard_link = fixture.path("same-inode.md");
    fs::hard_link(&locked, &hard_link).unwrap();
    assert_rejected(
        commit(&hard_link, None, b"draft", &scope, 2, &mut None),
        "save-target-locked",
    );

    let route = fixture.path("route");
    symlink(&locked_dir, &route).unwrap();
    let chosen = route.join("post.md");
    assert_rejected(
        commit(&chosen, None, b"draft", &scope, 3, &mut None),
        "save-target-locked",
    );
    fs::remove_file(&route).unwrap();
    symlink(&write_dir, &route).unwrap();

    let grant = Cell::new(false);
    let result = commit_ordered_save(
        (&chosen, None, false),
        b"draft",
        &SaveProtection::capture(&scope).unwrap(),
        (&scope, 4, &mut None),
        |file| {
            fs::remove_file(&route)?;
            symlink(&locked_dir, &route)?;
            file.sync_all()
        },
        |_| {
            grant.set(true);
            Ok(())
        },
    );
    assert_rejected(result, "save-target-locked");
    assert!(!grant.get());
    assert_eq!(fs::read(&locked).unwrap(), b"protected text");
    assert_eq!(fs::read_dir(&write_dir).unwrap().count(), 0);
}

#[test]
fn save_target_preserves_source_identity_across_the_mock_selection_and_sync_failure() {
    let fixture = Fixture::new("source");
    let source = fixture.path("source.md");
    fs::write(&source, b"source").unwrap();
    let scope = context(Some(source.clone()), vec![], None);
    let original = SaveProtection::capture(&scope).unwrap();
    fs::rename(&source, fixture.path("moved.md")).unwrap();
    fs::write(&source, b"source").unwrap();
    let chosen = fixture.path("copy.md");
    let result = commit_ordered_save(
        (&chosen, None, false),
        b"draft",
        &original,
        (&scope, 1, &mut None),
        |_| panic!("must not stage a stale save"),
        |_| panic!("must not grant asset access"),
    );
    assert_rejected(result, "save-target-identity-changed");

    let result = commit_ordered_save(
        (&chosen, None, false),
        b"draft",
        &SaveProtection::capture(&scope).unwrap(),
        (&scope, 2, &mut None),
        |_| Err(io::Error::other("synthetic fsync failure")),
        |_| panic!("must not grant asset access"),
    );
    assert!(matches!(
        result,
        SaveCommitResult::Failed {
            phase: "temp-sync",
            ..
        }
    ));
    assert!(!chosen.exists());
    fixture.assert_no_temporary_entries();
}

#[test]
fn save_as_does_not_overwrite_a_destination_that_changes_after_confirmation() {
    for replace_inode in [false, true] {
        let fixture = Fixture::new("save-as-recheck");
        let path = fixture.path("chosen.md");
        fs::write(&path, b"confirmed bytes").unwrap();
        let scope = context(None, vec![], None);
        let mut protection = SaveProtection::capture(&scope).unwrap();
        assert!(matches!(protection.capture_prompt(&path, false), Ok(true)));
        if replace_inode {
            let external = fixture.path("external.md");
            fs::write(&external, b"confirmed bytes").unwrap();
            fs::rename(&external, &path).unwrap();
        } else {
            fs::write(&path, b"external edit").unwrap();
        }
        let result = commit_ordered_save(
            (&path, None, false),
            b"draft",
            &protection,
            (&scope, 1, &mut None),
            |_| panic!("stale confirmation must not stage bytes"),
            |_| Ok(()),
        );
        assert!(matches!(
            result,
            SaveCommitResult::Conflict {
                reason: "target-changed",
                ..
            }
        ));
        assert_eq!(
            fs::read(&path).unwrap(),
            if replace_inode {
                &b"confirmed bytes"[..]
            } else {
                &b"external edit"[..]
            }
        );
        fixture.assert_no_temporary_entries();
    }
}

#[test]
fn save_as_to_an_empty_name_rejects_a_competing_creation_after_confirmation() {
    let fixture = Fixture::new("save-as-create-race");
    let path = fixture.path("chosen.md");
    let scope = context(None, vec![], None);
    let mut protection = SaveProtection::capture(&scope).unwrap();
    assert!(matches!(protection.capture_prompt(&path, false), Ok(false)));
    let writer_path = path.clone();
    std::thread::spawn(move || {
        let writer_scope = context(None, vec![], None);
        assert!(matches!(
            commit(
                &writer_path,
                None,
                b"first save",
                &writer_scope,
                1,
                &mut None
            ),
            SaveCommitResult::Committed { .. }
        ));
    })
    .join()
    .unwrap();
    let result = commit_ordered_save(
        (&path, None, false),
        b"second draft",
        &protection,
        (&scope, 1, &mut None),
        |_| panic!("do not stage against a changed destination"),
        |_| Ok(()),
    );
    assert!(matches!(result, SaveCommitResult::Conflict { .. }));
    assert_eq!(fs::read(path).unwrap(), b"first save");
    fixture.assert_no_temporary_entries();
}

#[cfg(unix)]
#[test]
fn dangling_ipc_protection_does_not_block_saving_another_document() {
    use std::os::unix::fs::symlink;

    let fixture = Fixture::new("dangling-protection");
    let target = fixture.path("current.md");
    let alias = fixture.path("draft.md");
    fs::write(&target, b"baseline").unwrap();
    symlink(fixture.path("missing.md"), &alias).unwrap();
    let scope = context(Some(target.clone()), vec![alias], None);
    let result = commit(
        &target,
        Some(&content_version(b"baseline")),
        b"saved",
        &scope,
        1,
        &mut None,
    );
    assert!(matches!(result, SaveCommitResult::Committed { .. }));
    assert_eq!(fs::read(&target).unwrap(), b"saved");
}
