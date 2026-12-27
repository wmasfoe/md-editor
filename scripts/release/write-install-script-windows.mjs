import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertDownloadUrl, assertSha256 } from "./validate-download-url.mjs";
import { windowsInstallerName } from "./windows-desktop-artifacts.mjs";

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/gu, "''")}'`;
}

export function generateWindowsInstallScript({
  version,
  winX64Url = "",
  winX64Sha256 = "",
  winArm64Url = "",
  winArm64Sha256 = "",
}) {
  if (!version) {
    throw new Error("Missing required parameter: version");
  }

  const validatedWinX64Url = assertDownloadUrl("WIN_X64_DOWNLOAD_URL", winX64Url);
  const validatedWinX64Sha256 = assertSha256("WIN_X64_SHA256", validatedWinX64Url, winX64Sha256);
  const validatedWinArm64Url = assertDownloadUrl("WIN_ARM64_DOWNLOAD_URL", winArm64Url);
  if (
    validatedWinArm64Url &&
    decodeURIComponent(new URL(validatedWinArm64Url).pathname.split("/").at(-1)) !==
      windowsInstallerName(version, "arm64")
  ) {
    throw new Error("WIN_ARM64_DOWNLOAD_URL must point to the versioned Windows ARM64 installer");
  }
  if (
    validatedWinArm64Url &&
    validatedWinX64Url &&
    decodeURIComponent(new URL(validatedWinX64Url).pathname.split("/").at(-1)) !==
      windowsInstallerName(version, "x64")
  ) {
    throw new Error("WIN_X64_DOWNLOAD_URL must point to the versioned Windows x64 installer");
  }
  const validatedWinArm64Sha256 = assertSha256(
    "WIN_ARM64_SHA256",
    validatedWinArm64Url,
    winArm64Sha256,
  );

  return `# Inkpoint Windows Installer
$ErrorActionPreference = 'Stop'

$AppName = 'Inkpoint'
$Version = ${psQuote(version)}

$WinX64Url = ${psQuote(validatedWinX64Url)}
$WinX64Sha256 = ${psQuote(validatedWinX64Sha256)}

$WinArm64Url = ${psQuote(validatedWinArm64Url)}
$WinArm64Sha256 = ${psQuote(validatedWinArm64Sha256)}

function Log-Info($msg) {
    Write-Host "md-editor install: $msg" -ForegroundColor Cyan
}

function Fail-Install($msg) {
    Write-Error "md-editor install error: $msg"
    exit 1
}

function Get-NativeArchitecture {
    # IsWow64Process2 returns the host machine even under x64 or x86 emulation.
    if (-not ('Inkpoint.NativeArchitecture' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Inkpoint {
    public static class NativeArchitecture {
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool IsWow64Process2(
            IntPtr process, out ushort processMachine, out ushort nativeMachine);

        public static ushort GetMachine() {
            ushort processMachine, nativeMachine;
            if (!IsWow64Process2(GetCurrentProcess(), out processMachine, out nativeMachine)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            return nativeMachine;
        }
    }
}
'@
    }
    switch ([Inkpoint.NativeArchitecture]::GetMachine()) {
        0x8664 { return 'AMD64' }
        0xAA64 { return 'ARM64' }
        default { throw 'Unsupported native Windows architecture. Inkpoint supports x64 and ARM64.' }
    }
}

try {
    $arch = Get-NativeArchitecture
} catch {
    Fail-Install "Cannot select a native Windows installer: $($_.Exception.Message)"
}

$downloadUrl = ''
$expectedSha = ''

switch ($arch) {
    'AMD64' {
        $downloadUrl = $WinX64Url
        $expectedSha = $WinX64Sha256
    }
    'ARM64' {
        if (-not $WinArm64Url) {
            Fail-Install "Inkpoint $Version has no native Windows ARM64 installer. Choose a release that provides one."
        }
        $downloadUrl = $WinArm64Url
        $expectedSha = $WinArm64Sha256
    }
}

if (-not $downloadUrl) {
    Fail-Install "Download URL for Windows ($arch) is not configured."
}

$tempDir = [System.IO.Path]::GetTempPath()
$installerPath = Join-Path $tempDir "md-editor-setup-$Version.exe"

try {
    Log-Info "Downloading $AppName $Version for Windows ($arch)..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $downloadUrl -OutFile $installerPath -UseBasicParsing

    if ($expectedSha) {
        Log-Info "Verifying SHA256 hash..."
        $actualSha = (Get-FileHash -Path $installerPath -Algorithm SHA256).Hash.ToLower()
        if ($actualSha -ne $expectedSha) {
            Fail-Install "SHA256 hash mismatch: expected $expectedSha, got $actualSha"
        }
    }

    Log-Info "Running silent installation..."
    $process = Start-Process -FilePath $installerPath -ArgumentList "/S" -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        Fail-Install "Installer exited with code $($process.ExitCode)"
    }

    Log-Info "$AppName $Version has been successfully installed!"
}
finally {
    if (Test-Path $installerPath) {
        Remove-Item -Path $installerPath -Force -ErrorAction SilentlyContinue
    }
}
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const version = process.env.RELEASE_VERSION?.trim();
  const distributionBase = process.env.DISTRIBUTION_URL?.trim() || "https://download.jiaqi.im";
  const winX64Url =
    (process.env.WIN_X64_DOWNLOAD_URL ?? process.env.WINDOWS_DOWNLOAD_URL)?.trim() ||
    `${distributionBase}/inkpoint/desktop/windows/latest`;
  const winX64Sha256 = (process.env.WIN_X64_SHA256 ?? process.env.WINDOWS_SHA256)?.trim() || "";
  const winArm64Url = process.env.WIN_ARM64_DOWNLOAD_URL?.trim() || "";
  const winArm64Sha256 = process.env.WIN_ARM64_SHA256?.trim() || "";
  const outputPath =
    process.env.WINDOWS_INSTALL_SCRIPT_OUTPUT_PATH?.trim() || "install-md-editor.ps1";

  if (!version) {
    throw new Error("Missing required environment variable: RELEASE_VERSION");
  }

  const script = generateWindowsInstallScript({
    version,
    winX64Url,
    winX64Sha256,
    winArm64Url,
    winArm64Sha256,
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, script, { encoding: "utf8" });
  console.log(`Wrote ${outputPath}`);
}
