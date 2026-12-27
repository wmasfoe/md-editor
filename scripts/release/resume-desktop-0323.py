"""Restore the pinned desktop v0.32.3 Actions artifacts for the normal publisher."""

import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

REPOSITORY = "wmasfoe/md-editor"
REPOSITORY_ID = 1260751978
TAG = "v0.32.3"
SOURCE_SHA = "4b0ab9bb2340bd0ab67d031467203ab5b508034b"
TAG_SHA = "c90aadf1822343984205037d5b5feb830fb129c2"
WORKFLOW = ".github/workflows/release-desktop.yml"
WORKFLOW_ID = 344094635
RUN_ID = 52122936835
RUN_ROUTE = f"repos/{REPOSITORY}/actions/runs/{RUN_ID}"

ARTIFACTS = {
    17983527032: (
        "artifacts-macos",
        "sha256:0a40ab1887627e99120545be649a093d3cd89fe1f34eb8d749bfdbb4833d8ce3",
    ),
    17982310278: (
        "artifacts-windows-arm64",
        "sha256:d5e8a3e397a2decda1cc89edbf62ca8a2c46cbb706f020765e7a0e2cbb262d8f",
    ),
    17981946573: (
        "artifacts-linux-arm64",
        "sha256:7ad63e1e821ffa4726782d0821f00097d7e06eff0573cbf9a46cbcb48e6b74e9",
    ),
    17981799466: (
        "artifacts-linux-x64",
        "sha256:6eb97558e8d9d2c94add973e01ac1bac9ca680b88bcd86c741014453eb6b1d8c",
    ),
    17981489221: (
        "artifacts-windows-x64",
        "sha256:367de00edb79bb04bf9a7be6541c192dc054f71d0f786261bd7b41337920f6c6",
    ),
}

SOURCE_JOB_RESULTS = {
    "Verify release commit": "success",
    "Build macOS (Apple Silicon)": "success",
    "Build Linux (x86_64)": "success",
    "Build Linux (aarch64)": "success",
    "Build Windows (x64) / Package Windows (x64)": "success",
    "Build Windows (arm64) / Package Windows (arm64)": "success",
    "Publish tagged release & update tap": "failure",
}

RELEASE_FILES = (
    "apps/desktop/package.json",
    "apps/desktop/src-tauri/Cargo.toml",
    "apps/desktop/src-tauri/Cargo.lock",
    # This also binds the Tauri updater signing public key.
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop/CHANGELOG.md",
    "apps/desktop/CHANGELOG_EN.md",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def matches(record, **expected):
    return all(record.get(key) == value for key, value in expected.items())


def validate_dispatch(env):
    require(
        matches(
            env,
            GITHUB_EVENT_NAME="workflow_dispatch",
            GITHUB_REPOSITORY=REPOSITORY,
            GITHUB_REF="refs/heads/main",
            DESKTOP_RESUME_CONFIRMATION=TAG,
            DESKTOP_RESUME_DISTRIBUTION_MODE="sdk",
        ),
        f"Recovery requires a manual {TAG} confirmation on {REPOSITORY} main in SDK mode",
    )


def gh_get(route, *options, stdout=subprocess.PIPE):
    # Keep CLI stderr out of the logs. A failed archive redirect can contain a signed URL.
    result = subprocess.run(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", *options, route],
        stdout=stdout,
        stderr=subprocess.DEVNULL,
        timeout=180,
        check=False,
    )
    require(result.returncode == 0, f"GitHub GET failed for {route} (exit {result.returncode})")
    return result.stdout


def github_json(route, *options):
    return json.loads(gh_get(route, *options))


def verify_run(github):
    run = github(RUN_ROUTE)
    require(
        matches(
            run,
            id=RUN_ID,
            path=WORKFLOW,
            workflow_id=WORKFLOW_ID,
            event="push",
            head_branch=TAG,
            head_sha=SOURCE_SHA,
            status="completed",
            conclusion="failure",
        )
        and all(
            matches(run.get(key) or {}, id=REPOSITORY_ID, full_name=REPOSITORY)
            for key in ("repository", "head_repository")
        ),
        "Unexpected desktop source run provenance",
    )
    response = github(f"{RUN_ROUTE}/jobs?filter=latest&per_page=100")
    jobs = response["jobs"]
    require(
        response["total_count"] == len(jobs) == len(SOURCE_JOB_RESULTS)
        and {job["name"]: job["conclusion"] for job in jobs} == SOURCE_JOB_RESULTS
        and all(matches(job, run_id=RUN_ID, head_sha=SOURCE_SHA, status="completed") for job in jobs),
        "Source verification and all five builds must succeed, with only publishing failed",
    )


def verify_tag(github):
    ref = f"refs/tags/{TAG}"
    tag_ref = github(f"repos/{REPOSITORY}/git/ref/tags/{TAG}")
    require(
        tag_ref["ref"] == ref and matches(tag_ref["object"], type="tag", sha=TAG_SHA),
        "Original annotated tag ref has changed",
    )
    tag = github(f"repos/{REPOSITORY}/git/tags/{TAG_SHA}")
    require(
        matches(tag, tag=TAG, sha=TAG_SHA)
        and matches(tag["object"], type="commit", sha=SOURCE_SHA),
        "Original tag does not resolve to the source run commit",
    )


def verify_checkout(workspace):
    for filename in RELEASE_FILES:
        original = subprocess.check_output(
            ["git", "show", f"{SOURCE_SHA}:{filename}"], cwd=workspace
        )
        require(
            (workspace / filename).read_bytes() == original,
            f"Current {filename} differs from {TAG}",
        )


def verify_unreleased(github):
    for repository, tag in ((REPOSITORY, TAG), ("wmasfoe/homebrew-tap", f"md-editor-{TAG}")):
        pages = github(f"repos/{repository}/releases?per_page=100", "--paginate", "--slurp")
        require(
            isinstance(pages, list) and pages and all(isinstance(page, list) for page in pages),
            f"Could not verify release list for {repository}",
        )
        require(
            all(release["tag_name"] != tag for page in pages for release in page),
            f"Release {repository}@{tag} already exists",
        )
    # The shared SDK publisher also checks the authenticated Download Center publish state.


def verify_artifacts(github):
    response = github(f"{RUN_ROUTE}/artifacts?per_page=100")
    artifacts = response["artifacts"]
    require(
        response["total_count"] == len(artifacts) == len(ARTIFACTS)
        and {artifact["id"] for artifact in artifacts} == ARTIFACTS.keys(),
        "Unexpected source artifact IDs",
    )
    for artifact in artifacts:
        artifact_id = artifact["id"]
        name, digest = ARTIFACTS[artifact_id]
        require(
            matches(artifact, name=name, digest=digest, expired=False)
            and matches(
                artifact["workflow_run"],
                id=RUN_ID,
                repository_id=REPOSITORY_ID,
                head_repository_id=REPOSITORY_ID,
                head_branch=TAG,
                head_sha=SOURCE_SHA,
            ),
            f"Unexpected or expired metadata for {name} ({artifact_id})",
        )


def download_verified_artifact(artifact_id, archive_path):
    name, expected = ARTIFACTS[artifact_id]
    with archive_path.open("xb") as archive:
        gh_get(f"repos/{REPOSITORY}/actions/artifacts/{artifact_id}/zip", stdout=archive)
    digest = hashlib.sha256()
    with archive_path.open("rb") as archive:
        for block in iter(lambda: archive.read(1024 * 1024), b""):
            digest.update(block)
    require(f"sha256:{digest.hexdigest()}" == expected, f"ZIP SHA256 mismatch for {name}")
    print(f"Verified {name} ({artifact_id}) ZIP SHA256", flush=True)


def unpack_zip(archive_path, destination):
    destination.mkdir()
    seen = set()
    with zipfile.ZipFile(archive_path) as archive:
        for member in archive.infolist():
            name = member.orig_filename
            parts = name.removesuffix("/").split("/")
            require(
                all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_. -]*", part) for part in parts),
                f"Unsafe ZIP path in {archive_path.name}",
            )
            require(tuple(parts) not in seen, f"Duplicate ZIP path in {archive_path.name}")
            seen.add(tuple(parts))
            file_type = stat.S_IFMT(member.external_attr >> 16)
            member_type = stat.S_IFDIR if member.is_dir() else stat.S_IFREG
            require(file_type in (0, member_type), f"Unsupported ZIP file type in {archive_path.name}")
            target = destination.joinpath(*parts)
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                # No archive entry can replace a file, including an earlier entry.
                with archive.open(member) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output)


def restore_artifacts(workspace, github, download):
    output = workspace / "release-artifacts"
    require(not os.path.lexists(output), "Refusing to replace existing release-artifacts")
    verify_artifacts(github)
    with tempfile.TemporaryDirectory(prefix="desktop-resume-") as scratch:
        scratch = Path(scratch)
        for artifact_id, (name, _) in ARTIFACTS.items():
            download(artifact_id, scratch / f"{name}.zip")
        # Create the final root exclusively, after every raw ZIP has been verified.
        output.mkdir(mode=0o700)
        try:
            for name, _ in ARTIFACTS.values():
                unpack_zip(scratch / f"{name}.zip", output / name)
        except BaseException:
            shutil.rmtree(output)
            raise


def main():
    try:
        require(len(sys.argv) == 1, "Recovery does not accept command-line arguments")
        validate_dispatch(os.environ)
        workspace = Path.cwd()
        verify_run(github_json)
        verify_tag(github_json)
        verify_checkout(workspace)
        verify_unreleased(github_json)
        restore_artifacts(workspace, github_json, download_verified_artifact)
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        print(f"Desktop release recovery failed: {error}", file=sys.stderr)
        return 1
    print(f"Restored all five verified {TAG} artifacts from run {RUN_ID}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
