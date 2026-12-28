import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(
  new URL("../../.github/workflows/release-desktop.yml", import.meta.url),
  "utf8",
);
const jobs = ["verify", "build-macos", "build-linux-x64", "build-linux-arm64", "build-windows"];
const publish = workflow.split("\n  publish-release:\n")[1];
const step = (name) => publish.split(`\n      - name: ${name}\n`)[1]?.split("\n      - name: ")[0];

test("desktop recovery rejects invalid provenance, archives, and destinations", () => {
  const python = process.platform === "win32" ? "python" : "python3";
  const suite = fileURLToPath(new URL("./resume-desktop-0323.test.py", import.meta.url));
  execFileSync(python, ["-B", suite]);
});

test("desktop recovery is a main-only manual entry point and skips every build", () => {
  assert.match(workflow, /push:\n    tags:\n      - "v\*"\n      - "desktop-v\*"/u);
  assert.match(workflow, /workflow_dispatch:\n    inputs:\n      confirm_version:\n/u);
  assert.match(workflow, /confirm_version:[\s\S]*?required: true\n        type: string/u);
  assert.match(workflow, /inputs\.confirm_version == 'v0\.32\.3' && 'refs\/tags\/v0\.32\.3'/u);
  for (const name of jobs) {
    const job = workflow.split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/u)[0];
    assert.match(job, /    if: github\.event_name == 'push'\n/u);
    assert.ok(publish.includes(`needs.${name}.result == 'success'`));
  }
  assert.match(
    publish,
    /!cancelled\(\)[\s\S]*github\.event_name == 'workflow_dispatch' &&\s+github\.repository == 'wmasfoe\/md-editor' &&\s+github\.ref == 'refs\/heads\/main' &&\s+inputs\.confirm_version == 'v0\.32\.3'/u,
  );
  assert.match(publish, /permissions:\n      contents: write\n      actions: read\n\n/u);
});

test("recovery feeds the shared signing and publishing steps with the configured SDK endpoint", () => {
  const restore = step("Restore verified v0.32.3 artifacts");
  assert.match(restore, /if: github\.event_name == 'workflow_dispatch'/u);
  assert.ok(restore.includes("DESKTOP_RESUME_CONFIRMATION: ${{ inputs.confirm_version }}"));
  assert.ok(
    restore.includes("DESKTOP_RESUME_DISTRIBUTION_MODE: ${{ steps.distribution.outputs.mode }}"),
  );
  assert.match(restore, /run: python3 scripts\/release\/resume-desktop-0323\.py/u);
  assert.match(step("Download all artifacts"), /if: github\.event_name == 'push'/u);
  assert.match(
    step("Verify both signed Windows installers before publishing"),
    /run: node scripts\/release\/validate-windows-bundle\.mjs release release-artifacts/u,
  );
  const sdk = step("Publish desktop artifacts with the Download Center SDK");
  assert.ok(sdk.includes("DOWNLOAD_CENTER_URL: ${{ vars.DOWNLOAD_CENTER_URL }}"));
  assert.match(sdk, /export GITHUB_REF_TYPE=tag GITHUB_REF_NAME="\$RELEASE_TAG"/u);
  assert.match(sdk, /node scripts\/release\/publish-desktop-downloads\.mjs/u);
  assert.match(step("Create or update GitHub Release"), /release_flags\+=\(--verify-tag\)/u);
  const sharedSteps = [
    "Restore verified v0.32.3 artifacts",
    "Verify both signed Windows installers before publishing",
    "Publish desktop artifacts with the Download Center SDK",
    "Create or update GitHub Release",
    "Publish public Homebrew asset",
    "Publish Homebrew tap updates",
    "Publish website changelog",
  ];
  let previous = -1;
  for (const name of sharedSteps) {
    const index = publish.indexOf(`\n      - name: ${name}\n`);
    assert.ok(index > previous, `${name} must follow the previous release step`);
    previous = index;
  }
});
