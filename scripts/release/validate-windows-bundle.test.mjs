import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./validate-windows-bundle.mjs", import.meta.url));
const workflow = (name) =>
  fs.readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8");
const version = "1.2.3-beta.shaabcdef";
const installerName = (arch) => `Inkpoint_${version}_${arch}-setup.exe`;

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "inkpoint-windows-bundle-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, data, mode) => {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { mode });
  };
  write(
    "apps/desktop/src-tauri/tauri.conf.json",
    JSON.stringify({ productName: "Inkpoint", version }),
  );
  const env = { PATH: process.env.PATH, GITHUB_OUTPUT: path.join(cwd, "github-output") };
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8" });
  return { cwd, write, env, run };
}

function pe(machine) {
  const image = Buffer.alloc(0x86);
  image.write("MZ");
  image.writeUInt32LE(0x80, 0x3c);
  image.write("PE\0\0", 0x80);
  image.writeUInt16LE(machine, 0x84);
  return image;
}

for (const [arch, triple, machine, wrongMachine] of [
  ["x64", "x86_64-pc-windows-msvc", 0x8664, 0xaa64],
  ["arm64", "aarch64-pc-windows-msvc", 0xaa64, 0x8664],
]) {
  test(`validates the ${arch} app and exact NSIS installer paths independently`, (t) => {
    const { write, env, run } = fixture(t);
    const output = `apps/desktop/src-tauri/target/${triple}/release`;
    const app = `${output}/md-editor.exe`;
    const installer = `${output}/bundle/nsis/${installerName(arch)}`;
    write(app, pe(machine));
    write(installer, pe(0x14c));
    const unsigned = run("build", arch, "unsigned");
    assert.equal(unsigned.status, 0, unsigned.stderr);
    assert.match(unsigned.stdout, new RegExp(`PE Machine = 0x${machine.toString(16)}`, "iu"));
    assert.deepEqual(fs.readFileSync(env.GITHUB_OUTPUT, "utf8").trimEnd().split("\n"), [
      `bundle=${output}/bundle`,
      `installer=${installer}`,
      "signature=",
    ]);

    assert.match(run("build", arch, "signed").stderr, /Missing or empty Windows artifact.*\.sig/u);
    write(`${installer}.sig`, " \n");
    assert.match(run("build", arch, "signed").stderr, /Missing or empty Windows signature/u);
    write(`${installer}.sig`, "synthetic updater signature");
    const signed = run("build", arch, "signed");
    assert.equal(signed.status, 0, signed.stderr);
    assert.ok(fs.readFileSync(env.GITHUB_OUTPUT, "utf8").endsWith(`signature=${installer}.sig\n`));

    write(app, pe(wrongMachine));
    assert.match(run("build", arch, "unsigned").stderr, /PE Machine is .*expected/u);
    const invalid = pe(machine);
    invalid.writeUInt32LE(0xfffffff0, 0x3c);
    write(app, invalid);
    assert.match(run("build", arch, "unsigned").stderr, /Invalid PE header/u);
  });
}

test("new releases require one current, colocated, nonempty Windows pair per architecture", (t) => {
  const { cwd, write, run } = fixture(t);
  const bundle = (arch) => `release-artifacts/artifacts-windows-${arch}/${installerName(arch)}`;
  const check = () => run("release", "release-artifacts");
  const x64 = bundle("x64");
  const arm64 = bundle("arm64");
  write(x64, "x64 setup");
  write(`${x64}.sig`, "x64 signature");
  write(arm64.replace(version, "1.2.2"), "older ARM64 setup");
  write(`${arm64.replace(version, "1.2.2")}.sig`, "older ARM64 signature");
  assert.match(check().stderr, /Expected exactly one .*_arm64-setup\.exe/u);

  write(arm64, "ARM64 setup");
  write(`release-artifacts/other/${installerName("arm64")}.sig`, "ARM64 signature");
  assert.match(check().stderr, /Missing or empty Windows artifact.*_arm64-setup\.exe\.sig/u);
  fs.renameSync(
    path.join(cwd, `release-artifacts/other/${installerName("arm64")}.sig`),
    path.join(cwd, `${arm64}.sig`),
  );
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);

  write(`release-artifacts/duplicate/${installerName("x64")}`, "duplicate x64 setup");
  assert.match(check().stderr, /Expected exactly one .*_x64-setup\.exe/u);
  fs.rmSync(path.join(cwd, `release-artifacts/duplicate/${installerName("x64")}`));
  write(arm64, "");
  assert.match(check().stderr, /Missing or empty Windows artifact.*_arm64-setup\.exe/u);
});

test("Windows ARM64 PR package gates CI without the release signing inputs", () => {
  const ci = workflow("build-desktop");
  const prJob = ci.split("  build-windows-arm64:\n")[1].split("\n  ci-status:")[0];
  assert.match(prJob, /if: github\.event_name == 'pull_request'/u);
  assert.match(prJob, /uses: \.\/\.github\/workflows\/build-windows\.yml/u);
  assert.match(prJob, /arch: arm64/u);
  assert.doesNotMatch(prJob, /secrets:|channel:/u);
  assert.match(ci, /needs:[\s\S]*- build-windows-arm64/u);
  const packager = workflow("build-windows");
  assert.match(packager, /default: unsigned/u);
  const unsigned = workflowStepYaml(packager, "Build unsigned NSIS package");
  assert.match(unsigned, /if: inputs\.channel == 'unsigned'/u);
  assert.match(unsigned, /pnpm build:windows --target "\$RUST_TARGET" -- --locked/u);
  assert.doesNotMatch(unsigned, /secrets\.|TAURI_SIGNING_|SENTRY_AUTH_TOKEN/u);
  assert.match(packager, /path: \|\n[^\n]+outputs\.installer[^\n]+\n[^\n]+outputs\.signature/u);
});

test("signed Windows builds inherit signing inputs in PowerShell and stop on preflight failure", () => {
  const packager = workflow("build-windows");
  const step = "Build signed NSIS package";
  const signed = workflowStepYaml(packager, step);
  assert.match(signed, /^        if: inputs\.channel != 'unsigned'$/mu);
  assert.match(signed, /^        shell: pwsh$/mu);
  assert.match(signed, /RUST_TARGET: \$\{\{ steps\.target\.outputs\.triple \}\}/u);
  assert.match(signed, /REQUIRE_SENTRY: \$\{\{ inputs\.channel == 'stable' \}\}/u);
  assert.match(
    signed,
    /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/u,
  );
  assert.match(
    signed,
    /TAURI_SIGNING_PRIVATE_KEY_PASSWORD: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY_PASSWORD \}\}/u,
  );
  assert.doesNotMatch(signed, /continue-on-error:/u);

  const run = workflowStep(packager, step);
  assert.doesNotMatch(run, /TAURI_SIGNING_|\$\{\{/iu);
  assert.match(
    run,
    /\$sentryFlags = @\(\)\nif \(\$env:REQUIRE_SENTRY -eq 'true'\) \{\n  \$sentryFlags \+= '--require'\n\}/u,
  );
  assert.match(
    run,
    /^node scripts\/release\/note-sentry-auth\.mjs @sentryFlags && pnpm build:windows:release --target "\$env:RUST_TARGET" -- --locked$/mu,
  );
});

test("tag and beta release workflows gate every publication route on signed Windows artifacts", () => {
  for (const [file, channel] of [
    ["release-desktop", "stable"],
    ["release-beta", "beta"],
  ]) {
    const source = workflow(file);
    const windows = source.split("  build-windows:\n")[1].split("\n  publish-")[0];
    assert.match(windows, /arch: \[x64, arm64\]/u);
    assert.match(windows, /artifact-name: [^\n]+-\$\{\{ matrix\.arch \}\}/u);
    assert.match(windows, new RegExp(`channel: ${channel}`, "u"));
    assert.match(windows, /secrets\.TAURI_SIGNING_PRIVATE_KEY/u);
    const publish = source.split("\n  publish-")[1];
    assert.match(publish, /needs:[\s\S]*build-windows/u);
    const guard = publish.indexOf("validate-windows-bundle.mjs release");
    const download = publish.indexOf("uses: actions/download-artifact@v4");
    assert.ok(download >= 0 && download < guard && guard < firstPublishCommand(publish));
    assertPublishStopsOnFailure(publish);
  }
  assertTaggedReleaseGates(workflow("release-desktop"));
});

function firstPublishCommand(source) {
  return source.search(
    /\b(?:gh release (?:create|edit|upload)|git push|wrangler r2 object put)\b/u,
  );
}

function assertPublishStopsOnFailure(publish) {
  // Actions gates steps on success, including conditions without a status function.
  assert.doesNotMatch(
    publish,
    /^\s*(?:continue-on-error:|if:.*\b(?:always|failure|cancelled)\()/mu,
    "Publication must stop when a preflight step fails",
  );
}

function assertTaggedReleaseGates(source) {
  const keys = source.match(/^  REQUIRED_UPDATER_PLATFORMS: (.+)$/mu)?.[1].split(",");
  for (const key of [
    "darwin-aarch64",
    "windows-x86_64",
    "linux-x86_64-appimage",
    "linux-x86_64-deb",
    "windows-aarch64",
    "windows-aarch64-nsis",
  ]) {
    assert.ok(keys?.includes(key), `Missing required updater key: ${key}`);
  }
  const publish = source.split("\n  publish-release:")[1];
  assertPublishStopsOnFailure(publish);
  const legacy = "Preflight the legacy updater manifest before publishing";
  const sdk = "Publish desktop artifacts with the Download Center SDK";
  const legacyStep = workflowStepYaml(publish, legacy);
  assert.match(legacyStep, /if: steps\.distribution\.outputs\.mode == 'legacy'/u);
  assert.match(
    legacyStep,
    /RELEASE_VERSION: \$\{\{ steps\.release_version\.outputs\.version \}\}/u,
  );
  assert.match(
    legacyStep,
    /RELEASE_NOTES_FILE: \$\{\{ steps\.release_notes\.outputs\.notes_file \}\}/u,
  );
  assert.match(legacyStep, /ARTIFACTS_DIR: release-artifacts/u);
  assert.match(
    legacyStep,
    /OUTPUT_PATH: \$\{\{ runner\.temp \}\}\/legacy-updater-preflight\.json/u,
  );
  assert.match(legacyStep, /run: node scripts\/release\/write-r2-updater-manifest\.mjs/u);
  const sdkStep = workflowStepYaml(publish, sdk);
  assert.match(sdkStep, /if: steps\.distribution\.outputs\.mode == 'sdk'/u);
  assert.match(
    workflowStep(publish, sdk),
    /^node scripts\/release\/publish-desktop-downloads\.mjs$/mu,
  );
  const guard = publish.indexOf("validate-windows-bundle.mjs release");
  const legacyIndex = publish.indexOf(legacy);
  const sdkIndex = publish.indexOf(sdk);
  const externalWrite = firstPublishCommand(publish);
  assert.ok(
    guard >= 0 && guard < legacyIndex && legacyIndex < externalWrite,
    "Legacy must validate both architectures before its first external write",
  );
  assert.ok(
    guard >= 0 && guard < sdkIndex && sdkIndex < externalWrite,
    "The SDK must validate both architectures before the first GitHub, tap, or R2 write",
  );
}

test("tagged release guards reject missing ARM64 keys, early writes, and failure bypasses", () => {
  const tagged = workflow("release-desktop");
  for (const key of ["windows-aarch64", "windows-aarch64-nsis"]) {
    assert.throws(
      () => assertTaggedReleaseGates(tagged.replace(new RegExp(`,${key}(?=,|\\n)`, "u"), "")),
      /Missing required updater key: windows-aarch64/u,
    );
  }
  for (const command of ["gh release create", "gh release upload", "wrangler r2 object put"]) {
    const guard = "      - name: Verify both signed Windows installers before publishing";
    const badWorkflow = tagged.replace(
      guard,
      `      - name: Premature external write\n        run: ${command}\n\n${guard}`,
    );
    assert.throws(() => assertTaggedReleaseGates(badWorkflow), /before its first external write/u);
  }
  const sdk = "      - name: Publish desktop artifacts with the Download Center SDK";
  const externalFirst = tagged.replace(
    sdk,
    `      - name: Premature GitHub write\n        run: gh release edit\n\n${sdk}`,
  );
  assert.throws(() => assertTaggedReleaseGates(externalFirst), /The SDK must validate/u);
  const bypass = tagged.replace(
    "      - name: Create or update GitHub Release\n",
    "      - name: Create or update GitHub Release\n        if: always()\n",
  );
  assert.throws(() => assertTaggedReleaseGates(bypass), /Publication must stop/u);
});

function workflowStepYaml(source, name) {
  const step = source.split(`      - name: ${name}\n`)[1]?.split("\n      - name:")[0];
  assert.ok(step, `Missing workflow step: ${name}`);
  return step;
}

function workflowStep(source, name) {
  const step = workflowStepYaml(source, name);
  const inline = step.match(/^        run: (?!\|$)(.+)$/mu)?.[1];
  if (inline) return inline;
  const block = step.split("        run: |\n")[1];
  assert.ok(block, `Missing workflow shell command: ${name}`);
  return block
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
}

test(
  "a failing legacy or SDK preflight prevents the first GitHub release write",
  { skip: process.platform === "win32" },
  (t) => {
    const { cwd, write } = fixture(t);
    const tagged = workflow("release-desktop");
    for (const arch of ["x64", "arm64"]) {
      write(`release-artifacts/windows/${installerName(arch)}`, "setup");
      write(`release-artifacts/windows/${installerName(arch)}.sig`, "signature");
    }
    write(
      "bin/node",
      `#!/bin/sh
case "$1" in
  scripts/release/validate-windows-bundle.mjs) shift; exec "$TEST_NODE" "$TEST_VALIDATOR" "$@" ;;
  scripts/release/write-r2-updater-manifest.mjs|scripts/release/publish-desktop-downloads.mjs)
    if [ "$GITHUB_EVENT_NAME" = workflow_dispatch ]; then
      [ "$GITHUB_REF_TYPE" = tag ] && [ "$GITHUB_REF_NAME" = "$RELEASE_TAG" ] || exit 79
    fi
    echo "preflight rejected" >&2
    exit 23 ;;
  *) exit 78 ;;
esac
`,
      0o755,
    );
    write("bin/gh", '#!/bin/sh\necho "unexpected GitHub release command"\n', 0o755);
    const guard = "Verify both signed Windows installers before publishing";
    const publish = "Create or update GitHub Release";
    const sdk = "Publish desktop artifacts with the Download Center SDK";
    for (const [preflight, event] of [
      ["Preflight the legacy updater manifest before publishing", "push"],
      [sdk, "push"],
      [sdk, "workflow_dispatch"],
    ]) {
      const commands = [guard, preflight, publish].map((step) => workflowStep(tagged, step));
      const result = spawnSync("/bin/bash", ["-e", "-o", "pipefail", "-c", commands.join("\n")], {
        cwd,
        env: {
          PATH: `${path.join(cwd, "bin")}${path.delimiter}${process.env.PATH}`,
          TEST_NODE: process.execPath,
          TEST_VALIDATOR: script,
          GITHUB_EVENT_NAME: event,
          GITHUB_REF_TYPE: event === "push" ? "tag" : "branch",
          GITHUB_REF_NAME: event === "push" ? "v0.32.3" : "main",
          RELEASE_TAG: "v0.32.3",
        },
        encoding: "utf8",
      });
      assert.equal(result.status, 23, result.stderr);
      assert.match(result.stdout, /Found signed Windows installer: .*arm64-setup\.exe/u);
      assert.match(result.stderr, /preflight rejected/u);
      assert.doesNotMatch(result.stdout, /unexpected GitHub release command/u);
    }
  },
);

test(
  "legacy, tag, beta, and Homebrew upload both exact Windows installers and signatures",
  {
    skip: process.platform === "win32",
  },
  (t) => {
    const { cwd, write } = fixture(t);
    const tagged = workflow("release-desktop");
    const expected = ["x64", "arm64"].flatMap((arch) => [
      installerName(arch),
      `${installerName(arch)}.sig`,
    ]);
    for (const file of expected) {
      write(`release-artifacts/windows/${file}`, file);
      write(`beta-release-artifacts/windows/${file}`, file);
    }
    const nsisZip = `Inkpoint_${version}_x64-setup.nsis.zip`;
    const genericZip = `Inkpoint_${version}_x64-setup.zip`;
    for (const file of [nsisZip, genericZip]) {
      write(`release-artifacts/windows/${file}`, file);
      write(`release-artifacts/windows/${file}.sig`, file);
    }

    // Record workflow upload targets locally. No real release command or credential is used.
    write("bin/gh", '#!/bin/sh\nif [ "$2" = view ]; then exit 1; fi\nprintf "%s\\n" "$@"\n', 0o755);
    write("bin/npx", '#!/bin/sh\nprintf "%s\\n" "$5"\n', 0o755);
    write("bin/node", "#!/bin/sh\nexit 0\n", 0o755);
    const env = {
      PATH: `${path.join(cwd, "bin")}${path.delimiter}${process.env.PATH}`,
      RELEASE_VERSION: version,
      RELEASE_TAG: `v${version}`,
      CLOUDFLARE_API_TOKEN: "fixture",
      CLOUDFLARE_ACCOUNT_ID: "fixture",
    };
    for (const [source, step] of [
      [tagged, "Upload Desktop Artifacts & Manifests to Cloudflare R2"],
      [tagged, "Create or update GitHub Release"],
      [tagged, "Publish public Homebrew asset"],
      [workflow("release-beta"), "Create or update beta GitHub Release"],
    ]) {
      const output = spawnSync(
        "/bin/bash",
        ["-e", "-o", "pipefail", "-c", workflowStep(source, step)],
        {
          cwd,
          env,
          encoding: "utf8",
        },
      );
      assert.equal(output.status, 0, output.stderr);
      for (const file of expected) {
        const writes = output.stdout.split("\n").filter((line) => line.endsWith(`/${file}`));
        assert.equal(writes.length, 1, `${step} must upload ${file} exactly once`);
      }
      if (step === "Upload Desktop Artifacts & Manifests to Cloudflare R2") {
        const zipWrites = output.stdout
          .split("\n")
          .filter((line) => /\.zip(?:\.sig)?$/u.test(line));
        assert.deepEqual(
          zipWrites.map((key) => path.basename(key)),
          [nsisZip, `${nsisZip}.sig`],
        );
      }
    }
  },
);
