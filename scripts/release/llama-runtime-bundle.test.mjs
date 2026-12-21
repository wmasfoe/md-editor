/**
 * @file llama-runtime-bundle.test.mjs
 * @description 本地推理运行时打包/分发契约回归测试。
 *
 * 背景：桌面 App 不再随包携带 llama runtime，改为按需从 download.jiaqi.im 下载独立组件。
 * 本文件不再依赖仓库内提交的二进制或真实网络/codesign，只使用 `node:*` 内置模块与本地脚本：
 * - 校验 Tauri 配置、binaries 目录与桌面发版 workflow 已移除随包运行时；
 * - 用合成 fixture 校验确定性归档、manifest 条目、依赖闭包策略与篡改拒绝；
 * - 校验独立 runtime 发版 workflow 的四平台原生构建与发布门禁。
 * 真实的 otool/codesign/read-only 探针/GLIBC 检查由 `release-local-ai-runtime.yml` 对应原生 job 执行。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  RUNTIME_LICENSE_FILE_NAME,
  RUNTIME_PLATFORM_KEYS,
  RUNTIME_PLATFORMS,
  RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  normalizePlatformManifestEntry,
  runtimeArchiveName,
  runtimeArchiveUrl,
  serializeRuntimeManifest,
  buildRuntimeManifest,
  DEFAULT_LLAMA_CPP_TAG,
  DEFAULT_RUNTIME_VERSION,
} from "./local-ai-runtime-contract.mjs";
import {
  resolveLinuxRuntimeFiles,
  resolveMacRuntimeFiles,
  resolveWindowsRuntimeFiles,
} from "./local-ai-runtime-package.mjs";
import {
  parseDeterministicTarGz,
  verifyRuntimeArchiveFile,
  writeRuntimeArchive,
} from "./local-ai-runtime-tar.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function makeTempDir(t, prefix = "inkpoint-llama-runtime-bundle-") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.chmodSync(path.join(directory, "staged"), 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function writeFixtureFile(directory, name, content = name) {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

test("desktop app no longer bundles the llama runtime", () => {
  const tauriConfig = JSON.parse(readRepoFile("apps/desktop/src-tauri/tauri.conf.json"));
  assert.equal(tauriConfig.bundle.externalBin, undefined);
  assert.doesNotMatch(JSON.stringify(tauriConfig), /llama/iu);

  const macosRaw = readRepoFile("apps/desktop/src-tauri/tauri.macos.conf.json");
  const macosConfig = JSON.parse(macosRaw);
  assert.doesNotMatch(macosRaw, /llama/iu);
  assert.equal(macosConfig.bundle.resources, undefined);
  assert.deepEqual(macosConfig.bundle.macOS.files, {
    "PlugIns/InkpointQuickLook.appex": "target/quicklook/InkpointQuickLook.appex",
    // 仅允许 macOS 权限提示文案的精确 lproj 映射，以及 macOS 26+ 听写后端
    // 独立 Swift dylib 的精确 Frameworks 映射（它不随包携带任何模型/运行时）；
    // 任何 llama 运行时、目录或通配映射都会失败。
    "Resources/en.lproj/InfoPlist.strings": "infoplist/en.lproj/InfoPlist.strings",
    "Resources/zh-Hans.lproj/InfoPlist.strings": "infoplist/zh-Hans.lproj/InfoPlist.strings",
    "Resources/zh-Hant.lproj/InfoPlist.strings": "infoplist/zh-Hant.lproj/InfoPlist.strings",
    "Resources/ja.lproj/InfoPlist.strings": "infoplist/ja.lproj/InfoPlist.strings",
    "Frameworks/libink_dictation_speech.dylib": "binaries/libink_dictation_speech.dylib",
  });
  assert.equal(macosConfig.bundle.macOS.entitlements, "entitlements.plist");
  assert.equal(
    Object.keys(macosConfig.bundle.macOS.files).some((key) => key.startsWith("MacOS/")),
    false,
  );

  const binariesDir = path.join(repoRoot, "apps/desktop/src-tauri/binaries");
  // 不读取/依赖可能存在的本地构建产物（如 inkpoint-pdf-exporter 或被 .gitignore 忽略的临时文件），
  // 只确认旧的随包运行时目录已删除、README 仍说明非 llama 的 helper 与新分发契约。
  assert.equal(fs.existsSync(path.join(binariesDir, "llama-runtime-macos-arm64")), false);
  const binariesReadme = fs.readFileSync(path.join(binariesDir, "README.md"), "utf8");
  assert.match(binariesReadme, /inkpoint-pdf-exporter/u);
  assert.match(binariesReadme, /manifest\.json/u);

  assert.equal(
    fs.existsSync(path.join(repoRoot, "scripts/release/prepare-llama-runtime.mjs")),
    false,
  );

  for (const workflow of [
    ".github/workflows/release-desktop.yml",
    ".github/workflows/release-beta.yml",
  ]) {
    const source = readRepoFile(workflow);
    assert.doesNotMatch(source, /prepare-llama-runtime/u, `${workflow} 仍引用旧 runtime 准备脚本`);
    assert.doesNotMatch(
      source,
      /Prepare llama runtime sidecar/iu,
      `${workflow} 仍携带 llama sidecar 步骤`,
    );
    assert.doesNotMatch(
      source,
      /llama-server|externalBin/iu,
      `${workflow} 仍依赖随包 llama runtime`,
    );
    assert.doesNotMatch(source, /LD_LIBRARY_PATH/u, `${workflow} 仍为 llama 设置 LD_LIBRARY_PATH`);
  }
  const buildWorkflow = readRepoFile(".github/workflows/build-desktop.yml");
  assert.doesNotMatch(buildWorkflow, /prepare-llama-runtime/u);
  assert.doesNotMatch(buildWorkflow, /Prepare llama runtime sidecar/iu);
  assert.doesNotMatch(buildWorkflow, /llama-server|externalBin/iu);
  assert.doesNotMatch(buildWorkflow, /LD_LIBRARY_PATH/u);

  for (const file of [
    "scripts/release/build-linux-bundle.mjs",
    "scripts/release/appimage-catalog.mjs",
    "scripts/release/appimage-catalog.test.mjs",
  ]) {
    const source = readRepoFile(file);
    assert.doesNotMatch(
      source,
      /prependLibraryDirectory/u,
      `${file} 仍残留 llama sidecar 库路径逻辑`,
    );
    assert.doesNotMatch(source, /llama/iu, `${file} 仍残留 llama 引用`);
  }
  const buildLinuxBundle = readRepoFile("scripts/release/build-linux-bundle.mjs");
  assert.doesNotMatch(buildLinuxBundle, /LD_LIBRARY_PATH/u);
});

test("runtime packaging fixture produces deterministic archives that match manifest entries", (t) => {
  const root = makeTempDir(t);
  const filesDir = path.join(root, "staged", "macos-aarch64");
  fs.mkdirSync(filesDir, { recursive: true });
  writeFixtureFile(filesDir, "llama-server", "fake-server-byte-content");
  writeFixtureFile(filesDir, "libllama.0.dylib", "fake-dylib-byte-content");
  writeFixtureFile(
    filesDir,
    RUNTIME_LICENSE_FILE_NAME,
    "MIT License\n\nPermission is hereby granted, free of charge.",
  );

  const firstArchive = path.join(root, "first.tar.gz");
  const secondArchive = path.join(root, "second.tar.gz");
  const first = writeRuntimeArchive({
    filesDir,
    archivePath: firstArchive,
    executablePaths: ["llama-server"],
  });
  const second = writeRuntimeArchive({
    filesDir,
    archivePath: secondArchive,
    executablePaths: ["llama-server"],
  });
  assert.equal(first.archiveSha256, second.archiveSha256);
  assert.deepEqual(fs.readFileSync(firstArchive), fs.readFileSync(secondArchive));

  const parsed = parseDeterministicTarGz(fs.readFileSync(firstArchive));
  assert.deepEqual(
    parsed.map((entry) => entry.path),
    [RUNTIME_LICENSE_FILE_NAME, "libllama.0.dylib", "llama-server"],
  );
  assert.equal(parsed.find((entry) => entry.path === "llama-server")?.mode, 0o755);
  assert.equal(parsed.find((entry) => entry.path === "libllama.0.dylib")?.mode, 0o644);
  assert.equal(
    parsed.some((entry) => entry.executable && entry.path !== "llama-server"),
    false,
  );
  assert.deepEqual(
    first.files.map((file) => file.path),
    [RUNTIME_LICENSE_FILE_NAME, "libllama.0.dylib", "llama-server"],
  );
  assert.equal(first.files.find((file) => file.path === "llama-server")?.executable, true);
  assert.equal(first.files.find((file) => file.path !== "llama-server")?.executable, undefined);

  const platformKey = "macos-aarch64";
  const entry = normalizePlatformManifestEntry(
    {
      archive: runtimeArchiveName(DEFAULT_RUNTIME_VERSION, platformKey),
      url: runtimeArchiveUrl(DEFAULT_RUNTIME_VERSION, platformKey),
      sizeBytes: first.archiveSizeBytes,
      sha256: first.archiveSha256,
      files: first.files,
    },
    { platformKey, runtimeVersion: DEFAULT_RUNTIME_VERSION },
  );
  assert.equal(
    verifyRuntimeArchiveFile({ archivePath: firstArchive, entry, platformKey }).length,
    3,
  );

  // 任一归档字节篡改都必须被拒绝（发布前校验不依赖 committed 二进制）。
  const tampered = Buffer.from(fs.readFileSync(firstArchive));
  tampered[tampered.length - 1] ^= 0xff;
  const tamperedPath = path.join(root, "tampered.tar.gz");
  fs.writeFileSync(tamperedPath, tampered);
  assert.throws(
    () => verifyRuntimeArchiveFile({ archivePath: tamperedPath, entry, platformKey }),
    /sha256 mismatch/u,
  );

  // 移除 LICENSE 条目必须被 manifest 校验拒绝。
  assert.throws(
    () =>
      normalizePlatformManifestEntry(
        {
          ...entry,
          files: entry.files.filter((file) => file.path !== RUNTIME_LICENSE_FILE_NAME),
        },
        { platformKey, runtimeVersion: DEFAULT_RUNTIME_VERSION },
      ),
    /must include LICENSE\.llama\.cpp/u,
  );
});

test("macOS runtime closure keeps only transitive @rpath dylibs and rejects external paths", (t) => {
  const upstreamDir = path.join(makeTempDir(t), "upstream");
  fs.mkdirSync(upstreamDir);
  for (const name of ["llama-server", "liba.dylib", "libb.dylib", "libunused.dylib"]) {
    writeFixtureFile(upstreamDir, name);
  }
  const deps = {
    "llama-server": [
      "@rpath/liba.dylib",
      "/usr/lib/libSystem.B.dylib",
      "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
    ],
    "liba.dylib": ["@rpath/liba.dylib", "@rpath/libb.dylib"],
    "libb.dylib": ["@rpath/libb.dylib", "/usr/lib/libc++.1.dylib"],
  };
  const resolved = resolveMacRuntimeFiles({
    upstreamDir,
    readDependencies: (sourcePath) => deps[path.basename(sourcePath)] ?? [],
  });
  assert.deepEqual(
    resolved.map((file) => file.name),
    ["liba.dylib", "libb.dylib", "llama-server"],
  );

  assert.throws(
    () =>
      resolveMacRuntimeFiles({
        upstreamDir,
        readDependencies: () => ["@rpath/libmissing.dylib"],
      }),
    /Missing macOS runtime dependency/u,
  );
  assert.throws(
    () =>
      resolveMacRuntimeFiles({
        upstreamDir,
        readDependencies: () => ["/opt/homebrew/lib/libfoo.dylib"],
      }),
    /Unsupported non-system macOS dependency/u,
  );
});

test("Linux and Windows closures include dlopen CPU backends and enforce runtime policies", (t) => {
  const root = makeTempDir(t);

  const linuxDir = path.join(root, "linux-upstream");
  fs.mkdirSync(linuxDir);
  for (const name of [
    "llama-server",
    "libllama-server-impl.so",
    "libggml-base.so.0",
    "libggml-cpu-x64.so",
    "libggml-cpu-haswell.so",
    "libggml-extra.so.0",
  ]) {
    writeFixtureFile(linuxDir, name);
  }
  const needed = {
    "llama-server": ["libllama-server-impl.so", "libc.so.6"],
    "libllama-server-impl.so": ["libggml-base.so.0", "libssl.so.3", "libcrypto.so.3"],
    "libggml-base.so.0": ["libgomp.so.1"],
    "libggml-cpu-x64.so": ["libggml-base.so.0"],
    // 动态后端依赖静态闭包之外的本地库，验证队列会继续 drain 其依赖。
    "libggml-cpu-haswell.so": ["libggml-base.so.0", "libggml-extra.so.0"],
    "libggml-extra.so.0": ["libgomp.so.1"],
  };
  const linuxResolved = resolveLinuxRuntimeFiles({
    upstreamDir: linuxDir,
    readNeeded: (sourcePath) => needed[path.basename(sourcePath)] ?? [],
  });
  assert.deepEqual(
    linuxResolved.map((file) => file.name),
    [
      "libggml-base.so.0",
      "libggml-cpu-haswell.so",
      "libggml-cpu-x64.so",
      "libggml-extra.so.0",
      "libllama-server-impl.so",
      "llama-server",
    ],
  );
  assert.throws(
    () =>
      resolveLinuxRuntimeFiles({
        upstreamDir: linuxDir,
        readNeeded: (sourcePath) =>
          path.basename(sourcePath) === "llama-server" ? ["libnot-allowed.so.1"] : [],
      }),
    /Unsupported non-system Linux dependency/u,
  );

  const windowsDir = path.join(root, "windows-upstream");
  const vcDir = path.join(root, "vc-runtime");
  fs.mkdirSync(windowsDir);
  fs.mkdirSync(vcDir);
  for (const name of [
    "llama-server.exe",
    "llama-server-impl.dll",
    "ggml-base.dll",
    "ggml-cpu-haswell.dll",
    "ggml-cpu-x64.dll",
  ]) {
    writeFixtureFile(windowsDir, name);
  }
  for (const name of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
    writeFixtureFile(vcDir, name);
  }
  const imports = {
    "llama-server.exe": ["KERNEL32.dll", "VCRUNTIME140.dll", "llama-server-impl.dll"],
    "llama-server-impl.dll": [
      "MSVCP140.dll",
      "VCRUNTIME140.dll",
      "VCRUNTIME140_1.dll",
      "ggml-base.dll",
      "KERNEL32.dll",
    ],
    "ggml-base.dll": ["VCRUNTIME140.dll"],
    "ggml-cpu-haswell.dll": ["ggml-base.dll", "VCRUNTIME140.dll"],
    "ggml-cpu-x64.dll": ["ggml-base.dll", "VCRUNTIME140.dll"],
  };
  const readImports = (sourcePath) => imports[path.basename(sourcePath)] ?? [];
  const bundled = resolveWindowsRuntimeFiles({
    upstreamDir: windowsDir,
    readImports,
    vcRuntimeMode: "bundle",
    vcRuntimeDir: vcDir,
  });
  assert.deepEqual(bundled.bundledVcRuntimeDlls, [
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ]);
  assert.equal(
    bundled.files.some((file) => file.name === "ggml-cpu-x64.dll"),
    true,
  );
  assert.equal(
    bundled.files.some((file) => file.name === "ggml-cpu-haswell.dll"),
    true,
  );

  assert.throws(
    () =>
      resolveWindowsRuntimeFiles({
        upstreamDir: windowsDir,
        readImports,
        vcRuntimeMode: "bundle",
        vcRuntimeDir: undefined,
      }),
    /Missing VC\+\+ runtime DLL/u,
  );
  const systemMode = resolveWindowsRuntimeFiles({
    upstreamDir: windowsDir,
    readImports,
    vcRuntimeMode: "system",
  });
  assert.deepEqual(systemMode.systemVcRuntimeDlls, [
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ]);
  assert.equal(
    systemMode.files.some((file) => /vcruntime|msvcp/iu.test(file.name)),
    false,
  );
});

test("independent runtime release workflow builds on four native runners and publishes only after all succeed", () => {
  const workflow = readRepoFile(".github/workflows/release-local-ai-runtime.yml");
  assert.match(workflow, /^name: Release Local AI Runtime$/mu);
  assert.match(workflow, /^on:\n  workflow_dispatch:/mu);
  assert.doesNotMatch(workflow, /^\s{2}push:/mu);
  // PR 上只对涉及 runtime 构建/发布脚本与本 workflow 的改动触发 build-only 验证。
  assert.match(workflow, /^\s{2}pull_request:\n\s{4}paths:/mu);
  assert.match(workflow, /- "\.github\/workflows\/release-local-ai-runtime\.yml"/u);
  assert.match(workflow, /- "scripts\/release\/local-ai-runtime-\*\.mjs"/u);
  assert.match(workflow, /- "scripts\/release\/build-local-ai-runtime\.mjs"/u);
  assert.match(workflow, /- "scripts\/release\/publish-local-ai-runtime\.mjs"/u);
  assert.match(workflow, /permissions:\n  contents: read/mu);
  assert.match(workflow, /runtime_version:[\s\S]*?default: llama-b9789-r1/u);
  assert.match(workflow, /llama_cpp_tag:[\s\S]*?default: b9789/u);
  assert.match(workflow, /publish:[\s\S]*?default: false/u);
  assert.match(workflow, /publish:[\s\S]*?type: boolean/u);
  assert.doesNotMatch(workflow, /^\s*continue-on-error\s*:/mu, "四平台构建任一失败都必须阻塞发布");

  const expectedRunners = [
    ["build-macos", "macos-latest", "macos-aarch64"],
    ["build-linux-x64", "ubuntu-22.04", "linux-x86_64"],
    ["build-linux-arm64", "ubuntu-24.04-arm", "linux-aarch64"],
    ["build-windows-x64", "windows-latest", "windows-x86_64"],
  ];
  for (const [jobId, runner, platformKey] of expectedRunners) {
    assert.match(workflow, new RegExp(`${jobId}:[\\s\\S]*?runs-on: ${runner}`, "u"));
    assert.ok(
      workflow.includes(`--platform ${platformKey} --output-dir dist-local-ai-runtime`),
      `${jobId} 未调用 ${platformKey} 构建命令`,
    );
    assert.ok(
      workflow.includes(`name: local-ai-runtime-${platformKey}`),
      `${jobId} 未上传 local-ai-runtime-${platformKey} artifact`,
    );
  }
  // macOS runtime 原生构建只在 workflow_dispatch（含 dry-run）运行，不占 PR 的 macOS 槽位。
  const buildMacosBlock =
    workflow.split(/^  build-macos:/mu)[1]?.split(/^  build-linux-x64:/mu)[0] ?? "";
  assert.match(buildMacosBlock, /if: github\.event_name == 'workflow_dispatch'/u);
  for (const jobId of ["build-linux-x64", "build-linux-arm64", "build-windows-x64"]) {
    const block =
      workflow.split(new RegExp(`^  ${jobId}:`, "mu"))[1]?.split(/^  [a-z0-9-]+:/mu)[0] ?? "";
    assert.notEqual(block, "", `${jobId} job block not found`);
    assert.doesNotMatch(block, /if: github\.event_name == 'workflow_dispatch'/u);
  }
  assert.match(workflow, /uname -m/u);
  assert.match(workflow, /PROCESSOR_ARCHITECTURE/u);

  const publishBlock = workflow.split(/^  publish:/mu)[1] ?? "";
  assert.notEqual(publishBlock, "");
  // publish job 只在 workflow_dispatch + 显式 publish + 输入齐全时运行，PR/dry-run 不会上传 R2。
  assert.match(
    publishBlock,
    /if: github\.event_name == 'workflow_dispatch' && inputs\.publish == true && inputs\.runtime_version != '' && inputs\.llama_cpp_tag != ''/u,
  );
  assert.match(publishBlock, /concurrency:\n\s+group: release-local-ai-runtime-publish/u);
  assert.match(publishBlock, /concurrency:[\s\S]*?cancel-in-progress: false/u);
  for (const jobId of [
    "build-macos",
    "build-linux-x64",
    "build-linux-arm64",
    "build-windows-x64",
  ]) {
    assert.match(publishBlock, new RegExp(`- ${jobId}`, "u"));
  }
  assert.match(publishBlock, /publish-local-ai-runtime\.mjs/u);
  assert.match(publishBlock, /Download all runtime artifacts/u);
  for (const secret of [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    "PURGE_TOKEN",
  ]) {
    assert.match(publishBlock, new RegExp(`secrets\\.${secret}`, "u"));
  }
  assert.match(workflow, /--input-dir runtime-artifacts/u);
});

test("runtime manifest schema fixed contract values and purge coverage", () => {
  const platformKey = "macos-aarch64";
  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  const entry = normalizePlatformManifestEntry(
    {
      archive: runtimeArchiveName(DEFAULT_RUNTIME_VERSION, platformKey),
      url: runtimeArchiveUrl(DEFAULT_RUNTIME_VERSION, platformKey),
      sizeBytes: 1024,
      sha256: "a".repeat(64),
      files: [
        { path: serverName, sizeBytes: 100, sha256: "b".repeat(64), executable: true },
        { path: RUNTIME_LICENSE_FILE_NAME, sizeBytes: 50, sha256: "c".repeat(64) },
      ],
    },
    { platformKey, runtimeVersion: DEFAULT_RUNTIME_VERSION },
  );
  const platforms = Object.fromEntries(
    RUNTIME_PLATFORM_KEYS.map((key) => [
      key,
      key === platformKey
        ? entry
        : normalizePlatformManifestEntry(
            {
              archive: runtimeArchiveName(DEFAULT_RUNTIME_VERSION, key),
              url: runtimeArchiveUrl(DEFAULT_RUNTIME_VERSION, key),
              sizeBytes: 1024,
              sha256: "a".repeat(64),
              files: [
                {
                  path: RUNTIME_PLATFORMS[key].serverName,
                  sizeBytes: 100,
                  sha256: "b".repeat(64),
                  executable: true,
                },
                { path: RUNTIME_LICENSE_FILE_NAME, sizeBytes: 50, sha256: "c".repeat(64) },
              ],
            },
            { platformKey: key, runtimeVersion: DEFAULT_RUNTIME_VERSION },
          ),
    ]),
  );
  const manifest = buildRuntimeManifest({
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
    platforms,
  });
  const text = serializeRuntimeManifest(manifest);
  assert.match(text, /"schemaVersion": 1/u);
  assert.match(text, /"runtimeVersion": "llama-b9789-r1"/u);
  assert.match(text, /"llamaCppTag": "b9789"/u);
  assert.match(text, /"cliContractVersion": 1/u);
  assert.deepEqual(Object.keys(JSON.parse(text).platforms), RUNTIME_PLATFORM_KEYS);

  const purgeSource = readRepoFile("scripts/release/purge-download-cache.mjs");
  assert.match(purgeSource, /"\/inkpoint\/ai\/runtime\/manifest\.json"/u);
  assert.match(purgeSource, /"\/inkpoint\/ai\/runtime\/manifest\.json\.sig"/u);
  assert.doesNotMatch(purgeSource, /\.tar\.gz/u);
});

test("Windows VC++ runtime redistribution notice is shipped in repo and enforced in manifest contract", () => {
  const noticeTemplate = readRepoFile("scripts/release/LICENSE.vc-runtime.txt");
  assert.match(noticeTemplate, /Microsoft Visual C\+\+ Redistributable/u);
  assert.match(noticeTemplate, /app-locally/u);
  assert.match(noticeTemplate, /msvcp140\.dll/u);
  assert.match(noticeTemplate, /vcruntime140\.dll/u);
  assert.match(noticeTemplate, /vcruntime140_1\.dll/u);

  const platformKey = "windows-x86_64";
  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  const baseEntry = {
    archive: runtimeArchiveName(DEFAULT_RUNTIME_VERSION, platformKey),
    url: runtimeArchiveUrl(DEFAULT_RUNTIME_VERSION, platformKey),
    sizeBytes: 1024,
    sha256: "a".repeat(64),
    files: [
      { path: serverName, sizeBytes: 100, sha256: "b".repeat(64), executable: true },
      { path: RUNTIME_LICENSE_FILE_NAME, sizeBytes: 50, sha256: "c".repeat(64) },
    ],
  };
  const withVcRuntime = {
    ...baseEntry,
    files: [
      ...baseEntry.files,
      { path: "msvcp140.dll", sizeBytes: 20, sha256: "d".repeat(64) },
      { path: "vcruntime140.dll", sizeBytes: 21, sha256: "e".repeat(64) },
    ],
  };
  assert.throws(
    () =>
      normalizePlatformManifestEntry(withVcRuntime, {
        platformKey,
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
      }),
    /missing LICENSE\.vc-runtime\.txt/u,
  );
  const normalized = normalizePlatformManifestEntry(
    {
      ...withVcRuntime,
      files: [
        ...withVcRuntime.files,
        {
          path: RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
          sizeBytes: 500,
          sha256: "f".repeat(64),
        },
      ],
    },
    { platformKey, runtimeVersion: DEFAULT_RUNTIME_VERSION },
  );
  const noticeEntry = normalized.files.find(
    (file) => file.path === RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  );
  assert.ok(noticeEntry);
  assert.match(noticeEntry.sha256, /^[0-9a-f]{64}$/u);
});
