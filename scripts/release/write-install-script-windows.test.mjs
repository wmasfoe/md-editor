import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateWindowsInstallScript } from "./write-install-script-windows.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("generateWindowsInstallScript generates PowerShell installer for Windows", () => {
  const script = generateWindowsInstallScript({
    version: "0.4.0",
    winX64Url: "https://example.com/Inkpoint_0.4.0_x64-setup.exe",
    winX64Sha256: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    winArm64Url: "https://example.com/Inkpoint_0.4.0_arm64-setup.exe",
    winArm64Sha256: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  });

  assert.ok(script.includes("$AppName = 'Inkpoint'"));
  assert.ok(script.includes("$Version = '0.4.0'"));
  assert.ok(script.includes("$WinX64Url = 'https://example.com/Inkpoint_0.4.0_x64-setup.exe'"));
  assert.ok(script.includes("$WinArm64Url = 'https://example.com/Inkpoint_0.4.0_arm64-setup.exe'"));
  assert.match(
    script,
    /IsWow64Process2\(GetCurrentProcess\(\), out processMachine, out nativeMachine\)/u,
  );
  assert.doesNotMatch(script, /\$env:PROCESSOR_ARCHITECTURE/u);
  assert.ok(script.includes("AMD64"));
  assert.ok(script.includes("ARM64"));
  assert.ok(script.includes("Start-Process"));
  assert.ok(script.includes("/S"));
});

test("generateWindowsInstallScript throws on missing version", () => {
  assert.throws(() => {
    generateWindowsInstallScript({ version: "" });
  }, /Missing required parameter: version/);
});

test("generateWindowsInstallScript handles empty winArm64Url gracefully", () => {
  const script = generateWindowsInstallScript({
    version: "0.4.0",
    winX64Url: "https://example.com/md-editor-setup-x64.exe",
    winX64Sha256: "d".repeat(64),
    winArm64Url: "",
    winArm64Sha256: "",
  });

  assert.ok(script.includes("$WinArm64Url = ''"));
  assert.ok(script.includes("$WinArm64Sha256 = ''"));
  assert.ok(script.includes("$WinX64Url = 'https://example.com/md-editor-setup-x64.exe'"));
  assert.ok(script.includes("has no native Windows ARM64 installer"));
});

test("rejects a Windows URL for the wrong architecture or version in a dual release", () => {
  for (const name of ["Inkpoint_0.4.0_x64-setup.exe", "Inkpoint_0.3.9_arm64-setup.exe"]) {
    assert.throws(
      () =>
        generateWindowsInstallScript({
          version: "0.4.0",
          winArm64Url: `https://example.invalid/${name}`,
          winArm64Sha256: "e".repeat(64),
        }),
      /must point to the versioned Windows ARM64 installer/u,
    );
  }
  const arm64 = "https://example.invalid/Inkpoint_0.4.0_arm64-setup.exe";
  assert.throws(
    () =>
      generateWindowsInstallScript({
        version: "0.4.0",
        winX64Url: arm64,
        winX64Sha256: "e".repeat(64),
        winArm64Url: arm64,
        winArm64Sha256: "e".repeat(64),
      }),
    /must point to the versioned Windows x64 installer/u,
  );
});

const pwsh = process.env.INKPOINT_TEST_PWSH || "pwsh";
const hasPowerShell = spawnSync(pwsh, ["-NoProfile", "-Command", "exit 0"]).status === 0;

test(
  "PowerShell selects the native OS installer and checks its SHA-256 before running it",
  {
    skip: hasPowerShell ? false : "PowerShell 7 is unavailable",
  },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "inkpoint-windows-installer-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const output = join(dir, "install.ps1");
    const harness = join(dir, "test.ps1");
    const x64 = "https://example.invalid/Inkpoint_0.4.0_x64-setup.exe";
    const arm64 = "https://example.invalid/Inkpoint_0.4.0_arm64-setup.exe";
    for (const { machine, processArch, uri, missingArm64, corrupted, error } of [
      { machine: 0x8664, processArch: "x86", uri: x64 },
      { machine: 0xaa64, processArch: "ARM64", uri: arm64 },
      { machine: 0xaa64, processArch: "AMD64", uri: arm64 },
      { machine: 0xaa64, processArch: "x86", uri: arm64 },
      {
        machine: 0xaa64,
        processArch: "AMD64",
        missingArm64: true,
        error: /has no native Windows ARM64/u,
      },
      { machine: 0x014c, processArch: "x86", error: /Unsupported native Windows architecture/u },
      {
        machine: 0xaa64,
        processArch: "AMD64",
        uri: arm64,
        corrupted: true,
        error: /SHA256 hash mismatch/u,
      },
    ]) {
      writeFileSync(
        output,
        generateWindowsInstallScript({
          version: "0.4.0",
          winX64Url: x64,
          winX64Sha256: sha256("x64 bytes"),
          winArm64Url: missingArm64 ? "" : arm64,
          winArm64Sha256: sha256("arm64 bytes"),
        }),
      );
      // Replace only the native Windows API binding and network/process effects.
      // The generated PowerShell carries out selection, checksum validation and cleanup.
      writeFileSync(
        harness,
        `$ErrorActionPreference = 'Stop'
Add-Type 'namespace Inkpoint { public static class NativeArchitecture { public static ushort GetMachine() { return ${machine}; } } }'
function Invoke-WebRequest {
    param($Uri, $OutFile, [switch]$UseBasicParsing)
    Write-Host "SELECTED $Uri"
    [IO.File]::WriteAllText($OutFile, '${corrupted ? "damaged" : uri === x64 ? "x64 bytes" : "arm64 bytes"}')
}
function Start-Process {
    param($FilePath, $ArgumentList, [switch]$PassThru, [switch]$Wait)
    Write-Host "STARTED $ArgumentList"
    [pscustomobject]@{ ExitCode = 0 }
}
& ./install.ps1
`,
      );
      const invoke = () =>
        execFileSync(pwsh, ["-NoProfile", "-NonInteractive", "-File", harness], {
          cwd: dir,
          env: { ...process.env, PROCESSOR_ARCHITECTURE: processArch, TMPDIR: dir, TEMP: dir },
          encoding: "utf8",
          stdio: "pipe",
        });
      if (error) {
        assert.throws(invoke, ({ stdout, stderr }) => {
          assert.match(stderr, error);
          assert.doesNotMatch(stdout, /STARTED/u);
          if (!corrupted) assert.doesNotMatch(stdout, /SELECTED/u);
          return true;
        });
      } else {
        const result = invoke();
        assert.ok(result.includes(`SELECTED ${uri}`));
        assert.match(result, /STARTED \/S/u);
      }
    }
  },
);
