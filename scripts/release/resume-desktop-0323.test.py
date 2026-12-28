import copy
import importlib.util
import stat
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "resume_desktop", Path(__file__).with_name("resume-desktop-0323.py")
)
resume = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resume)


def artifact_listing():
    return {
        "total_count": 5,
        "artifacts": [
            dict(
                id=artifact_id, name=name, digest=digest, expired=False,
                workflow_run=dict(
                    id=resume.RUN_ID, repository_id=resume.REPOSITORY_ID,
                    head_repository_id=resume.REPOSITORY_ID, head_branch=resume.TAG,
                    head_sha=resume.SOURCE_SHA,
                ),
            )
            for artifact_id, (name, digest) in resume.ARTIFACTS.items()
        ],
    }


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.workspace = Path(temporary.name)

    def test_requires_exact_manual_main_confirmation_and_sdk(self):
        env = dict(
            GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REPOSITORY=resume.REPOSITORY,
            GITHUB_REF="refs/heads/main", DESKTOP_RESUME_CONFIRMATION=resume.TAG,
            DESKTOP_RESUME_DISTRIBUTION_MODE="sdk",
        )
        resume.validate_dispatch(env)
        for key, value in dict(
            GITHUB_EVENT_NAME="push", GITHUB_REPOSITORY="fork/md-editor",
            GITHUB_REF="refs/heads/Main", DESKTOP_RESUME_CONFIRMATION="V0.32.3",
            DESKTOP_RESUME_DISTRIBUTION_MODE="legacy",
        ).items():
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "manual"):
                resume.validate_dispatch(dict(env, **{key: value}))

    def test_rejects_unrelated_run_and_incomplete_builds(self):
        repo = dict(id=resume.REPOSITORY_ID, full_name=resume.REPOSITORY)
        run = dict(
            id=resume.RUN_ID, path=resume.WORKFLOW, workflow_id=resume.WORKFLOW_ID,
            event="push", head_branch=resume.TAG, head_sha=resume.SOURCE_SHA,
            status="completed", conclusion="failure", repository=repo, head_repository=repo,
        )
        jobs = [
            dict(name=name, conclusion=result, run_id=resume.RUN_ID,
                 head_sha=resume.SOURCE_SHA, status="completed")
            for name, result in resume.SOURCE_JOB_RESULTS.items()
        ]
        fixtures = {
            resume.RUN_ROUTE: run,
            f"{resume.RUN_ROUTE}/jobs?filter=latest&per_page=100": dict(total_count=7, jobs=jobs),
        }
        resume.verify_run(fixtures.__getitem__)
        for key, value in dict(
            path=".github/workflows/release-beta.yml", event="workflow_dispatch",
            head_branch="main", head_sha="other-commit", head_repository={"id": 1},
        ).items():
            with self.subTest(key=key), patch.dict(run, {key: value}):
                with self.assertRaisesRegex(ValueError, "provenance"):
                    resume.verify_run(fixtures.__getitem__)
        with patch.dict(jobs[3], conclusion="failure"):
            with self.assertRaisesRegex(ValueError, "all five builds"):
                resume.verify_run(fixtures.__getitem__)

    def test_checks_annotated_tag_target(self):
        ref = dict(ref=f"refs/tags/{resume.TAG}", object=dict(type="tag", sha=resume.TAG_SHA))
        tag = dict(tag=resume.TAG, sha=resume.TAG_SHA, object=dict(type="commit", sha=resume.SOURCE_SHA))
        fixtures = {
            f"repos/{resume.REPOSITORY}/git/ref/tags/{resume.TAG}": ref,
            f"repos/{resume.REPOSITORY}/git/tags/{resume.TAG_SHA}": tag,
        }
        resume.verify_tag(fixtures.__getitem__)
        with patch.dict(ref["object"], sha="rewritten-tag"):
            with self.assertRaisesRegex(ValueError, "ref has changed"):
                resume.verify_tag(fixtures.__getitem__)
        with patch.dict(tag["object"], sha="other-commit"):
            with self.assertRaisesRegex(ValueError, "source run commit"):
                resume.verify_tag(fixtures.__getitem__)

    @patch.object(resume.subprocess, "check_output", return_value=b"tag content")
    def test_detects_changes_to_any_release_file(self, git_show):
        for filename in resume.RELEASE_FILES:
            target = self.workspace / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"tag content")
        resume.verify_checkout(self.workspace)
        for filename in resume.RELEASE_FILES:
            with self.subTest(filename=filename):
                target = self.workspace / filename
                target.write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, filename):
                    resume.verify_checkout(self.workspace)
                target.write_bytes(b"tag content")
        self.assertIn(f"{resume.SOURCE_SHA}:{resume.RELEASE_FILES[-1]}", git_show.call_args.args[0])

    def test_rejects_existing_github_or_tap_release_on_later_page(self):
        def read_releases(route, *options):
            self.assertEqual(options, ("--paginate", "--slurp"))
            return [[], [{"tag_name": existing[route]}]] if route in existing else [[]]

        existing = {}
        resume.verify_unreleased(read_releases)
        for repository, tag in (
            (resume.REPOSITORY, resume.TAG),
            ("wmasfoe/homebrew-tap", f"md-editor-{resume.TAG}"),
        ):
            with self.subTest(repository=repository):
                existing = {f"repos/{repository}/releases?per_page=100": tag}
                with self.assertRaisesRegex(ValueError, "already exists"):
                    resume.verify_unreleased(read_releases)

    def test_rejects_modified_artifact_metadata(self):
        valid = artifact_listing()
        resume.verify_artifacts(lambda route: valid)
        for key, value in dict(
            id=1, name="wrong-name", digest="sha256:wrong", expired=True, workflow_run={"id": 1},
        ).items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                invalid = copy.deepcopy(valid)
                invalid["artifacts"][0][key] = value
                resume.verify_artifacts(lambda route: invalid)

    @patch.object(resume, "gh_get")
    def test_rejects_wrong_raw_zip_digest(self, get):
        archive = self.workspace / "artifact.zip"
        with zipfile.ZipFile(archive, "w") as handle:
            handle.writestr("signed-installer", "unexpected bytes")
        contents = archive.read_bytes()
        get.side_effect = lambda route, stdout: stdout.write(contents)
        artifact_id = next(iter(resume.ARTIFACTS))
        with self.assertRaisesRegex(ValueError, "ZIP SHA256 mismatch"):
            resume.download_verified_artifact(artifact_id, self.workspace / "raw.zip")

    def test_exclusive_extraction_rejects_traversal_symlinks_and_duplicate_members(self):
        link = zipfile.ZipInfo("link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for index, entries in enumerate(
            (("../outside",), ("/outside",), ("sub/../../outside",), ("sub\\outside",),
             ("C:/outside",), (link,), ("dup", "dup"), ("dir/", "dir"),
             ("same", "same/nested"))
        ):
            with self.subTest(entries=entries):
                archive = self.workspace / f"{index}.zip"
                with zipfile.ZipFile(archive, "w") as handle, warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    for entry in entries:
                        handle.writestr(entry, "test")
                with self.assertRaises((ValueError, OSError)):
                    resume.unpack_zip(archive, self.workspace / f"unpack-{index}")
                self.assertFalse((self.workspace / "outside").exists())

    def test_restores_all_trees_and_refuses_overwrite(self):
        def download(artifact_id, target):
            with zipfile.ZipFile(target, "w") as handle:
                handle.writestr("bundle/installer", str(artifact_id))

        resume.restore_artifacts(self.workspace, lambda route: artifact_listing(), download)
        output = self.workspace / "release-artifacts"
        for artifact_id, (name, _) in resume.ARTIFACTS.items():
            self.assertEqual((output / name / "bundle/installer").read_text(), str(artifact_id))
        with self.assertRaisesRegex(ValueError, "Refusing to replace"):
            resume.restore_artifacts(self.workspace, self.fail, self.fail)

    def test_failed_recovery_leaves_no_partial_output(self):
        def download(artifact_id, target):
            name = "valid" if artifact_id == next(iter(resume.ARTIFACTS)) else "../outside"
            with zipfile.ZipFile(target, "w") as handle:
                handle.writestr(name, "test")

        with self.assertRaisesRegex(ValueError, "Unsafe ZIP path"):
            resume.restore_artifacts(self.workspace, lambda route: artifact_listing(), download)
        self.assertFalse((self.workspace / "release-artifacts").exists())
        self.assertFalse((self.workspace / "outside").exists())


if __name__ == "__main__":
    unittest.main()
