import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const bridgeDir = join(repoRoot, "apps/desktop/src-tauri/src/dictation/macos_bridge");
const productSource = join(bridgeDir, "ink_dictation_speech.swift");
const testSource = join(bridgeDir, "swift_tests/ink_dictation_speech_tests.swift");

function xcrun(args, options = {}) {
  return spawnSync("xcrun", args, {
    encoding: "utf8",
    timeout: options.timeout ?? 120_000,
    cwd: options.cwd ?? repoRoot,
  });
}

function writeSilenceWav(path, seconds = 1) {
  const sampleRate = 16000;
  const frames = sampleRate * seconds;
  const dataBytes = frames * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  writeFileSync(path, buffer);
}

function synthesizeMandarinSpeech(path) {
  const candidates = ["Tingting"];
  const voices = spawnSync("say", ["-v", "?"], { encoding: "utf8", timeout: 20_000 });
  if (voices.status === 0) {
    const zhLine = (voices.stdout || "")
      .split("\n")
      .find((line) => /\bzh_CN\b/u.test(line) || /\bzh-CN\b/u.test(line));
    if (zhLine) {
      const name = zhLine.split(/\s{2,}/u)[0]?.trim();
      if (name && !name.includes("#")) candidates.push(name);
    }
  }
  for (const voice of candidates) {
    const result = spawnSync(
      "say",
      ["-v", voice, "-r", "175", "-o", path, "你好，这是一段普通话测试录音"],
      { encoding: "utf8", timeout: 60_000 },
    );
    if (result.status === 0 && existsSync(path)) return true;
  }
  return false;
}

test("release workflows explicitly require the macOS 26 dictation Swift module", () => {
  for (const workflow of [
    ".github/workflows/release-desktop.yml",
    ".github/workflows/release-beta.yml",
  ]) {
    const content = readFileSync(join(repoRoot, workflow), "utf8");
    assert.match(
      content,
      /INKPOINT_REQUIRE_MODERN_DICTATION: "1"[\s\S]*pnpm build:macos:release/u,
      `${workflow} must explicitly require the modern dictation module for macOS release builds`,
    );
  }
  const buildScript = readFileSync(join(repoRoot, "apps/desktop/src-tauri/build.rs"), "utf8");
  assert.match(buildScript, /INKPOINT_REQUIRE_MODERN_DICTATION/u);
  assert.match(buildScript, /macOS 26 SDK \(Xcode 26 or newer\)/u);
  assert.match(buildScript, /backendUnavailable/u);
  const support = readFileSync(
    join(repoRoot, "apps/desktop/src-tauri/src/dictation/macos_bridge/build_support.rs"),
    "utf8",
  );
  assert.match(support, /profile\.eq_ignore_ascii_case\("release"\)/u);
  assert.match(support, /atomic_publish_file/u);
});

// Deterministic Swift tests always run on macOS runners with SDK >= 26. The
// real DictationTranscriber integration is opt-in via
// INKPOINT_SWIFT_REAL_MODULE=1 (installed zh-CN assets + synthesized audio);
// default CI skips it with an explicit reason and never downloads models or
// records microphone input.
test(
  "macOS 26 Swift dictation executable tests",
  {
    skip:
      process.platform !== "darwin" ? "requires macOS with the macOS 26 SpeechAnalyzer SDK" : false,
  },
  () => {
    const sdk = xcrun(["--show-sdk-version"]);
    const sdkVersion = sdk.status === 0 ? (sdk.stdout || "").trim() : "";
    const sdkMajor = Number.parseInt(sdkVersion.split(".")[0] ?? "", 10);
    if (!Number.isFinite(sdkMajor) || sdkMajor < 26) {
      console.log(
        `SKIP dictation Swift tests: active macOS SDK '${sdkVersion || "unavailable"}' is older than 26 (requires Xcode 26+)`,
      );
      return;
    }

    const temp = mkdtempSync(join(tmpdir(), "inkpoint-dictation-swift-"));
    try {
      const arch = process.arch === "arm64" ? "arm64" : "x86_64";
      const target = `${arch}-apple-macos26.0`;
      const binary = join(temp, "dictation-swift-tests");
      const compile = xcrun([
        "swiftc",
        "-target",
        target,
        "-swift-version",
        "5",
        "-parse-as-library",
        "-D",
        "INK_DICTATION_SWIFT_TESTS",
        "-o",
        binary,
        productSource,
        testSource,
        "-framework",
        "Speech",
        "-framework",
        "AVFoundation",
        "-framework",
        "Foundation",
      ]);
      if (compile.status !== 0) {
        console.error(compile.stderr);
        assert.fail(`dictation Swift tests failed to compile for ${target}`);
      }

      const realModuleEnabled = process.env.INKPOINT_SWIFT_REAL_MODULE === "1";
      const speechPath = join(temp, "speech.aiff");
      const silencePath = join(temp, "silence.wav");
      let args = [];
      if (realModuleEnabled) {
        const hasSpeech = synthesizeMandarinSpeech(speechPath);
        writeSilenceWav(silencePath);
        if (!hasSpeech) {
          console.log(
            "NOTE: no synthesized Mandarin speech file produced; real-module speech test will skip with its own reason while the silence path still runs when assets exist",
          );
        }
        args = [speechPath, silencePath];
      } else {
        console.log(
          "NOTE: real-module integration disabled (set INKPOINT_SWIFT_REAL_MODULE=1 to run optional synthesized-audio checks; CI stays deterministic and never downloads models or records audio)",
        );
      }
      const run = spawnSync(binary, args, {
        encoding: "utf8",
        timeout: 90_000,
        cwd: repoRoot,
      });
      if (run.stdout) process.stdout.write(run.stdout);
      if (run.stderr) process.stderr.write(run.stderr);
      assert.equal(run.status, 0, "dictation Swift executable tests must exit 0");
      assert.match(run.stdout || "", /SWIFT_TESTS_PASSED/u);
      for (const line of (run.stdout || "").split("\n")) {
        if (line.startsWith("SKIP_REAL_MODULE:"))
          console.log(`REAL MODULE SKIPPED: ${line.slice("SKIP_REAL_MODULE:".length).trim()}`);
      }
    } finally {
      if (readdirSync(temp).length >= 0) rmSync(temp, { recursive: true, force: true });
    }
  },
);
