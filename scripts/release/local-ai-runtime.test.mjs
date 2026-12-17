import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_LLAMA_CPP_TAG,
  DEFAULT_RUNTIME_VERSION,
  RUNTIME_CLI_CONTRACT_VERSION,
  RUNTIME_DOWNLOAD_ORIGIN,
  RUNTIME_LICENSE_FILE_NAME,
  RUNTIME_MANIFEST_SCHEMA_VERSION,
  RUNTIME_PLATFORM_KEYS,
  RUNTIME_PLATFORMS,
  RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
  assertLlamaCppTag,
  assertRuntimePlatformKey,
  assertRuntimeVersion,
  assertSafeRuntimeFileName,
  buildRuntimeManifest,
  buildRuntimeUploadPlan,
  buildTauriSignerArgs,
  buildWranglerUploadCommand,
  compareCodeUnits,
  normalizePlatformManifestEntry,
  normalizeRuntimeManifest,
  parseMinisignPublicKey,
  runtimeArchiveName,
  runtimeArchiveR2Key,
  runtimeArchiveUrl,
  runtimeLicenseUrl,
  runtimeManifestR2Key,
  runtimeManifestSignatureR2Key,
  runtimeManifestSignatureUrl,
  runtimeManifestUrl,
  runtimeUpstreamArchiveName,
  runtimeUpstreamAssetUrl,
  serializeRuntimeManifest,
  verifyMinisignSignature,
} from "./local-ai-runtime-contract.mjs";
import {
  buildDeterministicTar,
  gzipDeterministic,
  parseDeterministicTarGz,
  sha256Buffer,
  verifyRuntimeArchiveBuffer,
  verifyRuntimeArchiveFile,
  writeRuntimeArchive,
} from "./local-ai-runtime-tar.mjs";
import {
  assertRuntimeArchivesAbsent,
  buildR2ObjectApiUrl,
  executeUploadPlan,
  findExistingRuntimeArchiveKeys,
  loadAppUpdaterPublicKey,
  loadRuntimePublishInputs,
  renderRuntimeJobSummary,
  runPublish,
  validateTauriSignatureText,
  verifyManifestSignatureWithAppKey,
} from "./publish-local-ai-runtime.mjs";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function makeTempDir(t, prefix = "inkpoint-local-ai-runtime-test-") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function makeEntry(platformKey, runtimeVersion = DEFAULT_RUNTIME_VERSION) {
  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  return {
    archive: runtimeArchiveName(runtimeVersion, platformKey),
    url: runtimeArchiveUrl(runtimeVersion, platformKey),
    sizeBytes: 1024,
    sha256: SHA_A,
    files: [
      { path: serverName, sizeBytes: 100, sha256: SHA_B, executable: true },
      { path: RUNTIME_LICENSE_FILE_NAME, sizeBytes: 50, sha256: SHA_C },
    ],
  };
}

function makePlatforms(runtimeVersion = DEFAULT_RUNTIME_VERSION) {
  return Object.fromEntries(
    RUNTIME_PLATFORM_KEYS.map((platformKey) => [
      platformKey,
      makeEntry(platformKey, runtimeVersion),
    ]),
  );
}

function writePlatformFixture(rootDir, { platformKey, runtimeVersion, origin }) {
  const serverName = RUNTIME_PLATFORMS[platformKey].serverName;
  const filesDir = path.join(rootDir, `files-${platformKey}`);
  fs.mkdirSync(filesDir, { recursive: true });
  const licenseText = "MIT License\n\nPermission is hereby granted, free of charge.\n";
  fs.writeFileSync(path.join(filesDir, RUNTIME_LICENSE_FILE_NAME), licenseText);
  fs.writeFileSync(path.join(filesDir, serverName), `fake-server-${platformKey}`);
  fs.writeFileSync(
    path.join(
      filesDir,
      platformKey === "windows-x86_64" ? "ggml-base.dll" : "libggml-base.0.dylib",
    ),
    `fake-lib-${platformKey}`,
  );

  const artifactDir = path.join(rootDir, `artifact-${platformKey}`);
  fs.mkdirSync(artifactDir, { recursive: true });
  const archiveName = runtimeArchiveName(runtimeVersion, platformKey);
  const archivePath = path.join(artifactDir, archiveName);
  const result = writeRuntimeArchive({
    filesDir,
    archivePath,
    executablePaths: [serverName],
  });
  const entry = normalizePlatformManifestEntry(
    {
      archive: archiveName,
      url: runtimeArchiveUrl(runtimeVersion, platformKey, origin),
      sizeBytes: result.archiveSizeBytes,
      sha256: result.archiveSha256,
      files: result.files,
    },
    { platformKey, runtimeVersion, origin },
  );
  const entryPath = path.join(artifactDir, `${platformKey}.json`);
  fs.writeFileSync(entryPath, `${JSON.stringify(entry, null, 2)}\n`);
  return { artifactDir, archivePath, entry, entryPath, filesDir };
}

function createCompleteFixture(t) {
  const rootDir = makeTempDir(t);
  const inputDir = path.join(rootDir, "runtime-artifacts");
  fs.mkdirSync(inputDir, { recursive: true });
  const runtimeVersion = "llama-b9789-r1";
  const platforms = {};
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    platforms[platformKey] = writePlatformFixture(inputDir, {
      platformKey,
      runtimeVersion,
      origin: RUNTIME_DOWNLOAD_ORIGIN,
    });
  }
  return { rootDir, inputDir, runtimeVersion, platforms };
}

/** 生成真实 Ed25519 minisign 密钥对与签名器（仅测试运行时生成，不落盘/不入库）。 */
function createTestMinisignSigner({ keyIdHex = "0123456789abcdef" } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = spki.subarray(spki.length - 32);
  const keyId = Buffer.from(keyIdHex, "hex");
  assert.equal(keyId.length, 8);
  const publicKeyBox = Buffer.concat([Buffer.from("Ed", "ascii"), keyId, rawPublicKey]);
  assert.equal(publicKeyBox.length, 42);
  const publicKeyLine = publicKeyBox.toString("base64");
  const publicKeyText = `untrusted comment: minisign public key: ${keyIdHex.toUpperCase()}\n${publicKeyLine}\n`;
  const tauriPubkey = Buffer.from(publicKeyText, "utf8").toString("base64");

  const sign = (data, { fileName = "manifest.json", prehashed = true } = {}) => {
    const signedPayload = prehashed ? crypto.createHash("blake2b512").update(data).digest() : data;
    const rawSignature = crypto.sign(null, signedPayload, privateKey);
    const signatureBox = Buffer.concat([
      Buffer.from(prehashed ? "ED" : "Ed", "ascii"),
      keyId,
      rawSignature,
    ]);
    const trustedComment = `timestamp:1797513730\tfile:${fileName}`;
    const globalSignature = crypto.sign(
      null,
      Buffer.concat([rawSignature, Buffer.from(trustedComment, "utf8")]),
      privateKey,
    );
    const text = [
      "untrusted comment: signature from tauri secret key",
      signatureBox.toString("base64"),
      `trusted comment: ${trustedComment}`,
      globalSignature.toString("base64"),
      "",
    ].join("\n");
    return Buffer.from(text, "utf8").toString("base64");
  };

  return { keyId, keyIdHex, publicKeyText, tauriPubkey, sign };
}

test("runtime contract exports frozen defaults and stable URL / R2 key mappings", () => {
  assert.equal(DEFAULT_RUNTIME_VERSION, "llama-b9789-r1");
  assert.equal(DEFAULT_LLAMA_CPP_TAG, "b9789");
  assert.equal(RUNTIME_MANIFEST_SCHEMA_VERSION, 1);
  assert.equal(RUNTIME_CLI_CONTRACT_VERSION, 1);
  assert.deepEqual(RUNTIME_PLATFORM_KEYS, [
    "linux-aarch64",
    "linux-x86_64",
    "macos-aarch64",
    "windows-x86_64",
  ]);

  assert.equal(runtimeManifestUrl(), "https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json");
  assert.equal(
    runtimeManifestSignatureUrl(),
    "https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig",
  );
  assert.equal(runtimeManifestR2Key(), "inkpoint/ai/runtime/manifest.json");
  assert.equal(runtimeManifestSignatureR2Key(), "inkpoint/ai/runtime/manifest.json.sig");
  assert.equal(
    runtimeArchiveName("llama-b9789-r1", "macos-aarch64"),
    "llama-b9789-r1-macos-aarch64.tar.gz",
  );
  assert.equal(
    runtimeArchiveUrl("llama-b9789-r1", "linux-x86_64"),
    "https://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-linux-x86_64.tar.gz",
  );
  assert.equal(
    runtimeArchiveR2Key("llama-b9789-r1", "windows-x86_64"),
    "inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-windows-x86_64.tar.gz",
  );
  assert.equal(
    runtimeUpstreamArchiveName("b9789", "linux-aarch64"),
    "llama-b9789-bin-ubuntu-arm64.tar.gz",
  );
  assert.equal(
    runtimeUpstreamAssetUrl("b9789", "windows-x86_64"),
    "https://github.com/ggml-org/llama.cpp/releases/download/b9789/llama-b9789-bin-win-cpu-x64.zip",
  );
  assert.equal(
    runtimeLicenseUrl("b9789"),
    "https://raw.githubusercontent.com/ggml-org/llama.cpp/b9789/LICENSE",
  );

  assertRuntimeVersion("llama-b9789-r1");
  assert.equal(assertLlamaCppTag("b9789"), "b9789");
  assert.equal(assertRuntimePlatformKey("linux-aarch64"), "linux-aarch64");
  for (const invalidVersion of ["", "../x", "Llama-b9789", "a/b", "a b", "-x"]) {
    assert.throws(() => assertRuntimeVersion(invalidVersion), /Invalid runtimeVersion/u);
  }
  assert.throws(() => assertLlamaCppTag("../b9789"), /Invalid llamaCppTag/u);
  assert.throws(() => assertRuntimePlatformKey("macos-x86_64"), /Unknown runtime platformKey/u);
  for (const invalidFile of [
    "",
    ".",
    "..",
    "../evil",
    "dir/file",
    "dir\\file",
    "bad name",
    "a\0b",
  ]) {
    assert.throws(
      () => assertSafeRuntimeFileName(invalidFile),
      /Invalid runtime file|Unsafe runtime|archive root/u,
    );
  }
  assert.equal(assertSafeRuntimeFileName("LICENSE.llama.cpp"), "LICENSE.llama.cpp");
});

test("manifest builder enforces schema, all four platforms, executable and LICENSE rules", () => {
  const manifest = buildRuntimeManifest({
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
    platforms: makePlatforms(),
  });
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.runtimeVersion, DEFAULT_RUNTIME_VERSION);
  assert.equal(manifest.llamaCppTag, DEFAULT_LLAMA_CPP_TAG);
  assert.equal(manifest.cliContractVersion, 1);
  assert.deepEqual(Object.keys(manifest.platforms), RUNTIME_PLATFORM_KEYS);
  assert.deepEqual(Object.keys(manifest), [
    "schemaVersion",
    "runtimeVersion",
    "llamaCppTag",
    "cliContractVersion",
    "platforms",
  ]);
  // files 按路径代码单元稳定排序，服务端 executable 仅保留 true 且其余字段省略/规范顺序。
  const macFiles = manifest.platforms["macos-aarch64"].files;
  assert.deepEqual(
    macFiles.map((file) => file.path),
    [RUNTIME_LICENSE_FILE_NAME, "llama-server"],
  );
  assert.equal(macFiles.find((file) => file.path === "llama-server")?.executable, true);
  assert.equal(
    "executable" in macFiles.find((file) => file.path === RUNTIME_LICENSE_FILE_NAME),
    false,
  );

  // 平台插入顺序不同也必须产出完全一致的 manifest 字节。
  const reversedPlatforms = Object.fromEntries(
    [...RUNTIME_PLATFORM_KEYS]
      .toReversed()
      .map((platformKey) => [platformKey, makeEntry(platformKey)]),
  );
  const manifestReversed = buildRuntimeManifest({
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
    platforms: reversedPlatforms,
  });
  const serialized = serializeRuntimeManifest(manifest);
  assert.equal(serializeRuntimeManifest(manifestReversed), serialized);
  assert.equal(serialized.endsWith("\n"), true);
  assert.deepEqual(normalizeRuntimeManifest(JSON.parse(serialized)), manifest);
  assert.equal(serialized, serializeRuntimeManifest(manifest));

  const missingPlatforms = makePlatforms();
  delete missingPlatforms["linux-aarch64"];
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: missingPlatforms,
      }),
    /missing platforms: linux-aarch64/u,
  );

  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: { ...makePlatforms(), "macos-x86_64": makeEntry("macos-aarch64") },
      }),
    /Unknown runtime platform keys/u,
  );
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        cliContractVersion: 2,
        platforms: makePlatforms(),
      }),
    /Unsupported cliContractVersion/u,
  );
  assert.throws(
    () => normalizeRuntimeManifest({ ...manifest, schemaVersion: 2 }),
    /Unsupported manifest schemaVersion/u,
  );

  const wrongArchive = makePlatforms();
  wrongArchive["linux-x86_64"].archive = "llama-b9789-r1-linux-aarch64.tar.gz";
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: wrongArchive,
      }),
    /archive mismatch/u,
  );

  const wrongUrl = makePlatforms();
  wrongUrl["linux-x86_64"].url = "https://example.com/evil.tar.gz";
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: wrongUrl,
      }),
    /url mismatch/u,
  );

  const nonServerExecutable = makePlatforms();
  nonServerExecutable["macos-aarch64"].files.find(
    (file) => file.path === RUNTIME_LICENSE_FILE_NAME,
  ).executable = true;
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: nonServerExecutable,
      }),
    /Only llama-server may be marked executable/u,
  );

  const serverNotExecutable = makePlatforms();
  delete serverNotExecutable["macos-aarch64"].files.find((file) => file.path === "llama-server")
    .executable;
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: serverNotExecutable,
      }),
    /must mark llama-server executable/u,
  );

  const missingLicense = makePlatforms();
  missingLicense["linux-aarch64"].files = missingLicense["linux-aarch64"].files.filter(
    (file) => file.path !== RUNTIME_LICENSE_FILE_NAME,
  );
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: missingLicense,
      }),
    /must include LICENSE\.llama\.cpp/u,
  );

  const duplicateFile = makePlatforms();
  duplicateFile["macos-aarch64"].files.push({
    path: "llama-server",
    sizeBytes: 1,
    sha256: SHA_C,
  });
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: duplicateFile,
      }),
    /Duplicate file entry/u,
  );

  const traversalFile = makePlatforms();
  traversalFile["macos-aarch64"].files[0].path = "../evil";
  assert.throws(
    () =>
      buildRuntimeManifest({
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
        platforms: traversalFile,
      }),
    /Runtime archive entries must live at archive root|Unsafe runtime file name/u,
  );

  const falseExecutable = makePlatforms();
  falseExecutable["macos-aarch64"].files.find(
    (file) => file.path === RUNTIME_LICENSE_FILE_NAME,
  ).executable = false;
  const normalizedFalse = normalizePlatformManifestEntry(falseExecutable["macos-aarch64"], {
    platformKey: "macos-aarch64",
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
  });
  assert.equal(
    "executable" in normalizedFalse.files.find((file) => file.path === RUNTIME_LICENSE_FILE_NAME),
    false,
  );
});

test("runtime archive writer is deterministic and round-trips exact entries, modes and hashes", (t) => {
  const root = makeTempDir(t);
  const filesDir = path.join(root, "staging");
  fs.mkdirSync(filesDir);
  fs.writeFileSync(path.join(filesDir, "llama-server"), "server-bytes");
  fs.writeFileSync(path.join(filesDir, "libllama.0.dylib"), "lib-bytes");
  fs.writeFileSync(
    path.join(filesDir, RUNTIME_LICENSE_FILE_NAME),
    "MIT License\nPermission is hereby granted",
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
  assert.equal(first.archiveSizeBytes, second.archiveSizeBytes);
  assert.deepEqual(fs.readFileSync(firstArchive), fs.readFileSync(secondArchive));

  const entries = parseDeterministicTarGz(fs.readFileSync(firstArchive));
  assert.deepEqual(
    entries.map((entry) => entry.path),
    [RUNTIME_LICENSE_FILE_NAME, "libllama.0.dylib", "llama-server"],
  );
  assert.equal(entries.find((entry) => entry.path === "llama-server")?.mode, 0o755);
  assert.equal(entries.find((entry) => entry.path === "llama-server")?.executable, true);
  assert.equal(entries.find((entry) => entry.path === "libllama.0.dylib")?.mode, 0o644);
  assert.equal(entries.find((entry) => entry.path === "libllama.0.dylib")?.executable, false);
  assert.deepEqual(
    first.files.map((file) => file.path),
    [RUNTIME_LICENSE_FILE_NAME, "libllama.0.dylib", "llama-server"],
  );
  assert.equal(first.files.find((file) => file.path === "llama-server")?.executable, true);
  assert.equal(
    first.files.find((file) => file.path === RUNTIME_LICENSE_FILE_NAME)?.executable,
    undefined,
  );

  const entry = normalizePlatformManifestEntry(
    {
      archive: runtimeArchiveName(DEFAULT_RUNTIME_VERSION, "macos-aarch64"),
      url: runtimeArchiveUrl(DEFAULT_RUNTIME_VERSION, "macos-aarch64"),
      sizeBytes: first.archiveSizeBytes,
      sha256: first.archiveSha256,
      files: first.files,
    },
    { platformKey: "macos-aarch64", runtimeVersion: DEFAULT_RUNTIME_VERSION },
  );
  assert.equal(
    verifyRuntimeArchiveFile({
      archivePath: firstArchive,
      entry,
      platformKey: "macos-aarch64",
    }).length,
    3,
  );

  // 额外条目（归档里有、manifest 没列）必须拒绝。
  const extraArchive = path.join(root, "extra.tar.gz");
  const extra = writeRuntimeArchive({
    filesDir,
    archivePath: extraArchive,
    executablePaths: ["llama-server"],
  });
  const missingOneFileEntry = {
    ...entry,
    sizeBytes: extra.archiveSizeBytes,
    sha256: extra.archiveSha256,
    files: entry.files.filter((file) => file.path !== "libllama.0.dylib"),
  };
  assert.throws(
    () =>
      verifyRuntimeArchiveFile({
        archivePath: extraArchive,
        entry: missingOneFileEntry,
        platformKey: "macos-aarch64",
      }),
    /file count mismatch/u,
  );

  // 归档字节篡改必须被 sha/size 校验拒绝。
  const tamperedArchive = path.join(root, "tampered.tar.gz");
  const bytes = Buffer.from(fs.readFileSync(firstArchive));
  bytes[bytes.length - 1] ^= 0xff;
  fs.writeFileSync(tamperedArchive, bytes);
  assert.throws(
    () =>
      verifyRuntimeArchiveFile({
        archivePath: tamperedArchive,
        entry,
        platformKey: "macos-aarch64",
      }),
    /sha256 mismatch/u,
  );

  // 服务端未置执行位（归档 mode 0644）时必须触发 mode mismatch。
  const nonExecutableArchive = path.join(root, "non-exec.tar.gz");
  const nonExecutableResult = writeRuntimeArchive({
    filesDir,
    archivePath: nonExecutableArchive,
    executablePaths: [],
  });
  assert.throws(
    () =>
      verifyRuntimeArchiveBuffer({
        archiveBuffer: fs.readFileSync(nonExecutableArchive),
        files: nonExecutableResult.files.map((file) =>
          file.path === "llama-server" ? { ...file, executable: true } : file,
        ),
        platformKey: "macos-aarch64",
      }),
    /mode mismatch/u,
  );

  assert.throws(
    () => buildDeterministicTar([{ path: "../evil", data: Buffer.from("x") }]),
    /archive root|Unsafe runtime file name/u,
  );
  assert.throws(() => buildDeterministicTar([]), /at least one file/u);
  assert.throws(
    () =>
      gzipDeterministic(Buffer.alloc(0)) &&
      parseDeterministicTarGz(gzipDeterministic(Buffer.alloc(0))),
    /not block aligned|missing the tar end marker/u,
  );
  // 损坏的 gzip 字节必须解析失败。
  assert.throws(
    () => parseDeterministicTarGz(Buffer.from("not-a-gzip")),
    /incorrect header check/u,
  );
});

test("publish input validation requires all four platforms and complete archive integrity", (t) => {
  const { inputDir, runtimeVersion } = createCompleteFixture(t);
  const loaded = loadRuntimePublishInputs({
    inputDir,
    runtimeVersion,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
  });
  assert.deepEqual(Object.keys(loaded.manifest.platforms), RUNTIME_PLATFORM_KEYS);
  assert.equal(loaded.manifest.runtimeVersion, runtimeVersion);
  assert.equal(loaded.manifestText, serializeRuntimeManifest(loaded.manifest));
  assert.equal(loaded.manifestSha256, sha256Buffer(Buffer.from(loaded.manifestText, "utf8")));
  assert.deepEqual(Object.keys(loaded.archivePathsByPlatform), RUNTIME_PLATFORM_KEYS);

  // 重复加载必须得到完全一致的 manifest 字节（可复现）。
  const loadedAgain = loadRuntimePublishInputs({
    inputDir,
    runtimeVersion,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
  });
  assert.equal(loadedAgain.manifestText, loaded.manifestText);
  assert.equal(loadedAgain.manifestSha256, loaded.manifestSha256);

  // 缺少某平台条目必须拒绝。
  const missingDir = makeTempDir(t);
  fs.cpSync(inputDir, missingDir, { recursive: true });
  const removedEntry = fs
    .readdirSync(missingDir, { recursive: true })
    .find((entry) => String(entry).endsWith("windows-x86_64.json"));
  assert.ok(removedEntry);
  fs.rmSync(path.join(missingDir, String(removedEntry)));
  assert.throws(
    () =>
      loadRuntimePublishInputs({
        inputDir: missingDir,
        runtimeVersion,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
      }),
    /missing platform entries for windows-x86_64/u,
  );

  // 归档字节被篡改必须拒绝。
  const tamperedDir = makeTempDir(t);
  fs.cpSync(inputDir, tamperedDir, { recursive: true });
  const archive = fs
    .readdirSync(tamperedDir, { recursive: true })
    .find((entry) => String(entry).endsWith("llama-b9789-r1-macos-aarch64.tar.gz"));
  assert.ok(archive);
  const archivePath = path.join(tamperedDir, String(archive));
  fs.appendFileSync(archivePath, Buffer.from([0]));
  assert.throws(
    () =>
      loadRuntimePublishInputs({
        inputDir: tamperedDir,
        runtimeVersion,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
      }),
    /size mismatch|sha256 mismatch/u,
  );

  // 条目 URL 与目标 runtimeVersion 不一致必须拒绝。
  const mismatchDir = makeTempDir(t);
  fs.cpSync(inputDir, mismatchDir, { recursive: true });
  const entryFile = fs
    .readdirSync(mismatchDir, { recursive: true })
    .find((entry) => String(entry).endsWith("linux-aarch64.json"));
  assert.ok(entryFile);
  const entryPath = path.join(mismatchDir, String(entryFile));
  const entry = JSON.parse(fs.readFileSync(entryPath, "utf8"));
  entry.url = entry.url.replace("llama-b9789-r1", "llama-b9789-r2");
  fs.writeFileSync(entryPath, JSON.stringify(entry));
  assert.throws(
    () =>
      loadRuntimePublishInputs({
        inputDir: mismatchDir,
        runtimeVersion,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
      }),
    /url mismatch/u,
  );

  // 同一平台出现重复条目文件必须拒绝。
  const duplicateDir = makeTempDir(t);
  fs.cpSync(inputDir, duplicateDir, { recursive: true });
  fs.mkdirSync(path.join(duplicateDir, "duplicate"));
  fs.copyFileSync(
    path.join(duplicateDir, "artifact-linux-x86_64", "linux-x86_64.json"),
    path.join(duplicateDir, "duplicate", "linux-x86_64.json"),
  );
  assert.throws(
    () =>
      loadRuntimePublishInputs({
        inputDir: duplicateDir,
        runtimeVersion,
        llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
      }),
    /Expected exactly one linux-x86_64\.json/u,
  );
});

test("upload plan uploads all archives before manifest and signature with safe command args", () => {
  const archivePathsByPlatform = Object.fromEntries(
    RUNTIME_PLATFORM_KEYS.map((platformKey) => [platformKey, `/tmp/${platformKey}.tar.gz`]),
  );
  const plan = buildRuntimeUploadPlan({
    bucket: "inkpoint-releases",
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
    manifestPath: "/tmp/out/manifest.json",
    manifestSignaturePath: "/tmp/out/manifest.json.sig",
    archivePathsByPlatform,
  });

  assert.equal(plan.length, 6);
  assert.deepEqual(
    plan.map((step) => step.kind),
    ["archive", "archive", "archive", "archive", "manifest", "manifest-signature"],
  );
  assert.deepEqual(
    plan.slice(0, 4).map((step) => step.platformKey),
    RUNTIME_PLATFORM_KEYS,
  );
  for (const step of plan.slice(0, 4)) {
    assert.equal(step.command, "npx");
    assert.deepEqual(step.args.slice(0, 5), [
      "wrangler",
      "r2",
      "object",
      "put",
      `inkpoint-releases/${step.r2Key}`,
    ]);
    assert.ok(step.r2Key.startsWith("inkpoint/ai/runtime/"));
    assert.ok(step.args.includes("--remote"));
    assert.equal(step.args.at(-1), "--remote");
    assert.ok(step.args.includes("application/gzip"));
    assert.match(step.display, /^npx "wrangler" "r2" "object" "put"/u);
  }
  assert.equal(plan[4].r2Key, "inkpoint/ai/runtime/manifest.json");
  assert.deepEqual(plan[4].args.slice(0, 5), [
    "wrangler",
    "r2",
    "object",
    "put",
    "inkpoint-releases/inkpoint/ai/runtime/manifest.json",
  ]);
  assert.ok(plan[4].args.includes("--file"));
  assert.ok(plan[4].args.includes("/tmp/out/manifest.json"));
  assert.ok(plan[4].args.includes("application/json"));
  assert.equal(plan[5].r2Key, "inkpoint/ai/runtime/manifest.json.sig");
  assert.ok(plan[5].args.includes("/tmp/out/manifest.json.sig"));
  assert.ok(plan[5].args.includes("text/plain"));

  assert.throws(
    () =>
      buildRuntimeUploadPlan({
        bucket: "inkpoint-releases",
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
        manifestPath: "/tmp/manifest.json",
        manifestSignaturePath: "/tmp/manifest.json.sig",
        archivePathsByPlatform: {
          "linux-x86_64": "/tmp/linux-x86_64.tar.gz",
        },
      }),
    /Missing archive paths for platforms/u,
  );
  assert.throws(
    () =>
      buildWranglerUploadCommand({
        bucket: "bad/bucket",
        key: "inkpoint/ai/runtime/manifest.json",
        filePath: "/tmp/manifest.json",
      }),
    /Invalid R2 bucket name/u,
  );
  assert.throws(
    () =>
      buildWranglerUploadCommand({
        bucket: "inkpoint-releases",
        key: "inkpoint/ai/runtime/../evil",
        filePath: "/tmp/manifest.json",
      }),
    /Invalid runtime R2 key/u,
  );
  assert.throws(
    () =>
      buildWranglerUploadCommand({
        bucket: "inkpoint-releases",
        key: "inkpoint/ai/runtime/manifest.json",
        filePath: "",
      }),
    /filePath is required/u,
  );

  assert.deepEqual(buildTauriSignerArgs("/tmp/out/manifest.json"), [
    "--filter",
    "@md-editor/desktop",
    "exec",
    "tauri",
    "signer",
    "sign",
    "/tmp/out/manifest.json",
  ]);
  assert.throws(() => buildTauriSignerArgs("/tmp/out/other.json"), /file named manifest\.json/u);
});

test("signature text, summary rendering and compareCodeUnits stay deterministic", () => {
  const signatureText = `${Buffer.from(
    "untrusted comment: signature from tauri secret key\nRUQ...\ntrusted comment: timestamp:1\tfile:manifest.json\nabc==\n",
  ).toString("base64")}\n`;
  assert.equal(validateTauriSignatureText(signatureText), signatureText);
  assert.throws(() => validateTauriSignatureText(""), /empty/u);
  const wrongFile = Buffer.from(
    "untrusted comment: x\ntrusted comment: file:other.json\n",
  ).toString("base64");
  assert.throws(() => validateTauriSignatureText(wrongFile), /does not look like/u);

  const manifest = buildRuntimeManifest({
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
    platforms: makePlatforms(),
  });
  const summary = renderRuntimeJobSummary({
    manifest,
    manifestSha256: SHA_A,
    manifestUrl: runtimeManifestUrl(),
  });
  assert.match(summary, /## Local AI Runtime published/u);
  assert.match(summary, /https:\/\/download\.jiaqi\.im\/inkpoint\/ai\/runtime\/manifest\.json/u);
  assert.match(summary, new RegExp(SHA_A, "u"));
  for (const platformKey of RUNTIME_PLATFORM_KEYS) {
    assert.match(summary, new RegExp(platformKey, "u"));
    assert.match(
      summary,
      new RegExp(runtimeArchiveName(DEFAULT_RUNTIME_VERSION, platformKey), "u"),
    );
  }

  // 代码单元排序不受 locale 影响：大写字母排在小写字母之前。
  assert.equal(["a", "B", "A"].toSorted(compareCodeUnits).join(""), "ABa");
  assert.equal(compareCodeUnits("a", "a"), 0);
  assert.equal(compareCodeUnits("a", "b"), -1);
  assert.equal(compareCodeUnits("b", "a"), 1);
});

test("Windows manifest entries with bundled VC++ runtime require the VC runtime notice and per-file hashes", (t) => {
  const platformKey = "windows-x86_64";
  const entry = makeEntry(platformKey);
  entry.files.push(
    { path: "msvcp140.dll", sizeBytes: 10, sha256: SHA_A },
    { path: "vcruntime140.dll", sizeBytes: 11, sha256: SHA_B },
  );
  assert.throws(
    () =>
      normalizePlatformManifestEntry(entry, {
        platformKey,
        runtimeVersion: DEFAULT_RUNTIME_VERSION,
      }),
    /bundles Microsoft VC\+\+ runtime DLLs but is missing LICENSE\.vc-runtime\.txt/u,
  );
  entry.files.push({
    path: RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
    sizeBytes: 12,
    sha256: SHA_C,
  });
  const normalized = normalizePlatformManifestEntry(entry, {
    platformKey,
    runtimeVersion: DEFAULT_RUNTIME_VERSION,
  });
  assert.equal(
    normalized.files.some((file) => file.path === RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME),
    true,
  );
  assert.equal(
    normalized.files.every((file) => /^[0-9a-f]{64}$/u.test(file.sha256)),
    true,
  );

  // 归档与 manifest 逐文件列出并校验 sha256/size；缺少声明文件时被 manifest 校验拒绝。
  const root = makeTempDir(t);
  const filesDir = path.join(root, "windows-files");
  fs.mkdirSync(filesDir);
  fs.writeFileSync(path.join(filesDir, "llama-server.exe"), "server");
  fs.writeFileSync(path.join(filesDir, "msvcp140.dll"), "vc-dll");
  fs.writeFileSync(
    path.join(filesDir, RUNTIME_LICENSE_FILE_NAME),
    "MIT License\nPermission is hereby granted",
  );
  fs.writeFileSync(
    path.join(filesDir, RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME),
    "Microsoft Visual C++ Redistributable notice\n",
  );
  const archivePath = path.join(root, "windows.tar.gz");
  const archived = writeRuntimeArchive({
    filesDir,
    archivePath,
    executablePaths: ["llama-server.exe"],
  });
  const rawEntry = {
    archive: runtimeArchiveName("llama-b9789-r1", platformKey),
    url: runtimeArchiveUrl("llama-b9789-r1", platformKey),
    sizeBytes: archived.archiveSizeBytes,
    sha256: archived.archiveSha256,
    files: archived.files,
  };
  const archiveEntry = normalizePlatformManifestEntry(rawEntry, {
    platformKey,
    runtimeVersion: "llama-b9789-r1",
  });
  assert.equal(
    verifyRuntimeArchiveFile({ archivePath, entry: archiveEntry, platformKey }).length,
    4,
  );
  assert.throws(
    () =>
      normalizePlatformManifestEntry(
        {
          ...rawEntry,
          files: archived.files.filter(
            (file) => file.path !== RUNTIME_VC_RUNTIME_LICENSE_FILE_NAME,
          ),
        },
        { platformKey, runtimeVersion: "llama-b9789-r1" },
      ),
    /missing LICENSE\.vc-runtime\.txt/u,
  );
});

test("R2 preflight refuses existing immutable archives and fails closed on check errors", async () => {
  const runtimeVersion = DEFAULT_RUNTIME_VERSION;
  const expectedKeys = RUNTIME_PLATFORM_KEYS.map((platformKey) =>
    runtimeArchiveR2Key(runtimeVersion, platformKey),
  );
  assert.equal(
    buildR2ObjectApiUrl({
      accountId: "acc123",
      bucket: "inkpoint-releases",
      key: expectedKeys[0],
    }),
    `https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/inkpoint-releases/objects/${expectedKeys[0]}`,
  );
  assert.throws(
    () =>
      buildR2ObjectApiUrl({
        accountId: "bad/account",
        bucket: "inkpoint-releases",
        key: expectedKeys[0],
      }),
    /Invalid Cloudflare account id/u,
  );

  const requestedUrls = [];
  const existingKey = expectedKeys[1];
  const existingResult = await findExistingRuntimeArchiveKeys({
    bucket: "inkpoint-releases",
    runtimeVersion,
    accountId: "acc123",
    apiToken: "test-token",
    fetchImpl: async (url, init) => {
      requestedUrls.push({ url, init });
      return new Response(null, { status: url.endsWith(existingKey) ? 200 : 404 });
    },
  });
  assert.deepEqual(existingResult.checkedKeys, expectedKeys);
  assert.deepEqual(existingResult.existingKeys, [existingKey]);
  assert.equal(requestedUrls.length, RUNTIME_PLATFORM_KEYS.length);
  for (const request of requestedUrls) {
    assert.equal(request.init.method, "GET");
    assert.equal(request.init.headers.Authorization, "Bearer test-token");
  }
  await assert.rejects(
    () =>
      assertRuntimeArchivesAbsent({
        bucket: "inkpoint-releases",
        runtimeVersion,
        accountId: "acc123",
        apiToken: "test-token",
        fetchImpl: async (url) =>
          new Response(null, { status: url.endsWith(existingKey) ? 200 : 404 }),
      }),
    new RegExp(
      `Refusing to publish runtime .*${existingKey.replaceAll("/", "\\/")}.*bump runtime_version`,
      "u",
    ),
  );

  const absent = await assertRuntimeArchivesAbsent({
    bucket: "inkpoint-releases",
    runtimeVersion,
    accountId: "acc123",
    apiToken: "test-token",
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
  assert.deepEqual(absent.existingKeys, []);
  assert.deepEqual(absent.checkedKeys, expectedKeys);

  // 非 404 的 API 错误必须 fail closed，不能误判为不存在而继续上传。
  await assert.rejects(
    () =>
      findExistingRuntimeArchiveKeys({
        bucket: "inkpoint-releases",
        runtimeVersion,
        accountId: "acc123",
        apiToken: "test-token",
        fetchImpl: async () => new Response("denied", { status: 403 }),
      }),
    /HTTP 403 denied/u,
  );
  await assert.rejects(
    () =>
      findExistingRuntimeArchiveKeys({
        bucket: "inkpoint-releases",
        runtimeVersion,
        accountId: "acc123",
        apiToken: "test-token",
        fetchImpl: async () => {
          throw new Error("network down");
        },
      }),
    /network down/u,
  );
});

test("minisign public key parsing and verification accept real Ed25519 signatures and reject tampering", (t) => {
  const signer = createTestMinisignSigner();
  const payload = Buffer.from('{"schemaVersion":1}\n', "utf8");
  const signature = signer.sign(payload);

  const parsedFromTauriWrapper = parseMinisignPublicKey(signer.tauriPubkey);
  assert.equal(parsedFromTauriWrapper.keyId.toString("hex"), signer.keyIdHex);
  assert.equal(parsedFromTauriWrapper.publicKey.length, 32);
  assert.equal(parsedFromTauriWrapper.isPrehashed, false);
  const parsedFromPubText = parseMinisignPublicKey(signer.publicKeyText);
  assert.equal(parsedFromPubText.keyId.toString("hex"), signer.keyIdHex);
  const keyLine = signer.publicKeyText.trim().split("\n").at(-1);
  const parsedFromKeyLine = parseMinisignPublicKey(keyLine);
  assert.equal(parsedFromKeyLine.keyId.toString("hex"), signer.keyIdHex);

  const verified = verifyMinisignSignature({
    data: payload,
    signatureText: signature,
    publicKey: signer.tauriPubkey,
  });
  assert.equal(verified.keyId, signer.keyIdHex);
  assert.equal(verified.trustedComment, "timestamp:1797513730\tfile:manifest.json");

  // legacy 非预哈希签名（Ed）同样兼容。
  const legacySignature = signer.sign(payload, { prehashed: false });
  assert.equal(
    verifyMinisignSignature({
      data: payload,
      signatureText: legacySignature,
      publicKey: signer.publicKeyText,
    }).keyId,
    signer.keyIdHex,
  );

  // 载荷被篡改。
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: Buffer.from('{"schemaVersion":2}\n', "utf8"),
        signatureText: signature,
        publicKey: signer.tauriPubkey,
      }),
    /does not match the App updater public key/u,
  );
  // 公钥不匹配（不同 key id 与相同 key id 两种都要拒绝）。
  const otherSigner = createTestMinisignSigner({ keyIdHex: "fedcba9876543210" });
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: payload,
        signatureText: signature,
        publicKey: otherSigner.tauriPubkey,
      }),
    /key id does not match/u,
  );
  const sameIdWrongKey = createTestMinisignSigner({ keyIdHex: signer.keyIdHex });
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: payload,
        signatureText: signature,
        publicKey: sameIdWrongKey.tauriPubkey,
      }),
    /does not match the App updater public key/u,
  );
  // trusted comment 必须指向 manifest.json。
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: payload,
        signatureText: signer.sign(payload, { fileName: "other.json" }),
        publicKey: signer.tauriPubkey,
      }),
    /does not reference file:manifest\.json/u,
  );
  // 篡改签名字节或全局签名。
  const decodedSig = Buffer.from(
    Buffer.from(signature, "base64").toString("utf8").trimEnd().split("\n")[1],
    "base64",
  );
  decodedSig[10] ^= 0xff;
  const tamperedSigText = Buffer.from(
    Buffer.from(signature, "base64")
      .toString("utf8")
      .trimEnd()
      .split("\n")
      .map((line, index) => (index === 1 ? decodedSig.toString("base64") : line))
      .join("\n") + "\n",
    "utf8",
  ).toString("base64");
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: payload,
        signatureText: tamperedSigText,
        publicKey: signer.tauriPubkey,
      }),
    /does not match the App updater public key/u,
  );
  const globalTampered = Buffer.from(signature, "base64").toString("utf8").trimEnd().split("\n");
  const globalLine = Buffer.from(globalTampered[3], "base64");
  globalLine[0] ^= 0xff;
  globalTampered[3] = globalLine.toString("base64");
  const tamperedGlobalText = Buffer.from(`${globalTampered.join("\n")}\n`, "utf8").toString(
    "base64",
  );
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: payload,
        signatureText: tamperedGlobalText,
        publicKey: signer.tauriPubkey,
      }),
    /global signature verification failed/u,
  );
  // 损坏的输入。
  assert.throws(() => parseMinisignPublicKey(""), /required/u);
  assert.throws(() => parseMinisignPublicKey("not base64!!!"), /Invalid base64/u);
  assert.throws(
    () => parseMinisignPublicKey(Buffer.from("short").toString("base64")),
    /Invalid minisign public key/u,
  );
  assert.throws(
    () =>
      verifyMinisignSignature({
        data: "not-buffer",
        signatureText: signature,
        publicKey: signer.tauriPubkey,
      }),
    /requires a Buffer payload/u,
  );

  // 从临时 tauri.conf.json 读取 updater 公钥并做端到端验签。
  const root = makeTempDir(t);
  const configPath = path.join(root, "tauri.conf.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({ plugins: { updater: { pubkey: signer.tauriPubkey } } }),
  );
  assert.equal(loadAppUpdaterPublicKey({ configPath }), signer.tauriPubkey);
  assert.equal(
    verifyManifestSignatureWithAppKey({
      manifestBytes: payload,
      signatureText: signature,
      publicKey: loadAppUpdaterPublicKey({ configPath }),
    }).keyId,
    signer.keyIdHex,
  );
  fs.writeFileSync(configPath, JSON.stringify({ plugins: { updater: {} } }));
  assert.throws(() => loadAppUpdaterPublicKey({ configPath }), /Missing plugins\.updater\.pubkey/u);
});

test("publish flow rejects duplicate archives, verifies signatures before upload and writes summary only on success", async (t) => {
  const fixture = createCompleteFixture(t);
  const signer = createTestMinisignSigner();
  const outputDir = path.join(fixture.rootDir, "publish-out");
  const summaryPath = path.join(fixture.rootDir, "summary.md");
  const baseOptions = {
    inputDir: fixture.inputDir,
    outputDir,
    runtimeVersion: fixture.runtimeVersion,
    llamaCppTag: DEFAULT_LLAMA_CPP_TAG,
    bucket: "inkpoint-releases",
    dryRun: false,
    skipPurge: true,
    help: false,
  };
  const env = {
    TAURI_SIGNING_PRIVATE_KEY: "test-private-key",
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
    CLOUDFLARE_API_TOKEN: "test-token",
    CLOUDFLARE_ACCOUNT_ID: "acc123",
  };

  const makeSpawn = ({ failOnUploadIndex, signatureFile = "manifest.json" } = {}) => {
    const calls = [];
    let uploadCount = 0;
    const spawnSyncImpl = (command, args) => {
      calls.push({ command, args });
      if (args.includes("signer") && args.includes("sign")) {
        const manifestPath = args.at(-1);
        const data = fs.readFileSync(manifestPath);
        fs.writeFileSync(`${manifestPath}.sig`, signer.sign(data, { fileName: signatureFile }));
        return { status: 0 };
      }
      if (args.includes("put")) {
        uploadCount += 1;
        if (failOnUploadIndex === uploadCount) {
          return { status: 1 };
        }
      }
      return { status: 0 };
    };
    return { calls, spawnSyncImpl };
  };

  // 1) dry-run 不访问网络、不签名/上传，也不写“已发布” summary。
  const dryRunFetchCalls = [];
  const dryRunSpawn = makeSpawn();
  const dryRunResult = await runPublish(
    { ...baseOptions, dryRun: true },
    {
      env,
      spawnSyncImpl: dryRunSpawn.spawnSyncImpl,
      fetchImpl: async (...args) => {
        dryRunFetchCalls.push(args);
        return new Response(null, { status: 404 });
      },
      publicKey: signer.tauriPubkey,
      summaryPath,
    },
  );
  assert.equal(dryRunResult.dryRun, true);
  assert.equal(dryRunSpawn.calls.length, 0);
  assert.equal(dryRunFetchCalls.length, 0);
  assert.equal(fs.existsSync(summaryPath), false);

  // 2) 归档已存在时拒绝发布：不上传任何对象、不写 summary。
  const duplicateSpawn = makeSpawn();
  const duplicateUploadCalls = [];
  await assert.rejects(
    () =>
      runPublish(baseOptions, {
        env,
        spawnSyncImpl: (command, args) => {
          const result = duplicateSpawn.spawnSyncImpl(command, args);
          if (args.includes("put")) duplicateUploadCalls.push(args);
          return result;
        },
        fetchImpl: async (url) =>
          new Response(null, {
            status: url.endsWith(
              runtimeArchiveR2Key(fixture.runtimeVersion, RUNTIME_PLATFORM_KEYS[0]),
            )
              ? 200
              : 404,
          }),
        publicKey: signer.tauriPubkey,
        summaryPath,
      }),
    /Refusing to publish runtime/u,
  );
  assert.equal(duplicateUploadCalls.length, 0);
  assert.equal(fs.existsSync(summaryPath), false);

  // 3) 签名与 App 公钥不匹配（错公钥/错文件名）时不得上传、不写 summary。
  const wrongKeySpawn = makeSpawn();
  const wrongKeyUploadCalls = [];
  await assert.rejects(
    () =>
      runPublish(baseOptions, {
        env,
        spawnSyncImpl: (command, args) => {
          const result = wrongKeySpawn.spawnSyncImpl(command, args);
          if (args.includes("put")) wrongKeyUploadCalls.push(args);
          return result;
        },
        fetchImpl: async () => new Response(null, { status: 404 }),
        publicKey: createTestMinisignSigner({ keyIdHex: "aaaaaaaaaaaaaaaa" }).tauriPubkey,
        summaryPath,
      }),
    /key id does not match|does not match the App updater public key/u,
  );
  assert.equal(wrongKeyUploadCalls.length, 0);
  assert.equal(fs.existsSync(summaryPath), false);

  const wrongFileSpawn = makeSpawn({ signatureFile: "other.json" });
  await assert.rejects(
    () =>
      runPublish(baseOptions, {
        env,
        spawnSyncImpl: wrongFileSpawn.spawnSyncImpl,
        fetchImpl: async () => new Response(null, { status: 404 }),
        publicKey: signer.tauriPubkey,
        summaryPath,
      }),
    /does not look like|does not reference file:manifest\.json/u,
  );
  assert.equal(fs.existsSync(summaryPath), false);

  // 4) 上传归档失败时立即中止，不会继续上传 manifest/sig，也不写 summary。
  const failureSpawn = makeSpawn({ failOnUploadIndex: 2 });
  await assert.rejects(
    () =>
      runPublish(baseOptions, {
        env,
        spawnSyncImpl: failureSpawn.spawnSyncImpl,
        fetchImpl: async () => new Response(null, { status: 404 }),
        publicKey: signer.tauriPubkey,
        summaryPath,
      }),
    /Upload failed for inkpoint\/ai\/runtime\/llama-b9789-r1\/llama-b9789-r1-linux-x86_64\.tar\.gz/u,
  );
  const failurePutKeys = failureSpawn.calls
    .filter((call) => call.args.includes("put"))
    .map((call) => call.args[4]);
  assert.deepEqual(
    failurePutKeys,
    RUNTIME_PLATFORM_KEYS.slice(0, 2).map(
      (platformKey) =>
        `inkpoint-releases/${runtimeArchiveR2Key(fixture.runtimeVersion, platformKey)}`,
    ),
  );
  assert.equal(
    failurePutKeys.some(
      (key) => key.endsWith("manifest.json") || key.endsWith("manifest.json.sig"),
    ),
    false,
  );
  assert.equal(fs.existsSync(summaryPath), false);

  // 5) 全部成功：四平台归档按序上传，manifest 与 sig 最后上传，之后才写 summary。
  const successSpawn = makeSpawn();
  const successFetchCalls = [];
  const result = await runPublish(baseOptions, {
    env,
    spawnSyncImpl: successSpawn.spawnSyncImpl,
    fetchImpl: async (url) => {
      successFetchCalls.push(url);
      return new Response(null, { status: 404 });
    },
    publicKey: signer.tauriPubkey,
    summaryPath,
  });
  assert.equal(result.dryRun, false);
  assert.equal(successFetchCalls.length, RUNTIME_PLATFORM_KEYS.length);
  const putKeys = successSpawn.calls
    .filter((call) => call.args.includes("put"))
    .map((call) => call.args[4]);
  assert.deepEqual(putKeys, [
    ...RUNTIME_PLATFORM_KEYS.map(
      (platformKey) =>
        `inkpoint-releases/${runtimeArchiveR2Key(fixture.runtimeVersion, platformKey)}`,
    ),
    "inkpoint-releases/inkpoint/ai/runtime/manifest.json",
    "inkpoint-releases/inkpoint/ai/runtime/manifest.json.sig",
  ]);
  const summary = fs.readFileSync(summaryPath, "utf8");
  assert.match(summary, /## Local AI Runtime published/u);
  assert.match(summary, /llama-b9789-r1-windows-x86_64\.tar\.gz/u);
  assert.equal(fs.existsSync(path.join(outputDir, "manifest.json.sig")), true);

  // 6) executeUploadPlan 在上传失败时返回前已中止，不会执行后续步骤。
  const executedSteps = [];
  assert.throws(
    () =>
      executeUploadPlan(
        [
          { kind: "archive", platformKey: "a", r2Key: "k1", command: "npx", args: ["put", "k1"] },
          {
            kind: "manifest",
            r2Key: "manifest",
            command: "npx",
            args: ["put", "manifest"],
          },
          {
            kind: "manifest-signature",
            r2Key: "sig",
            command: "npx",
            args: ["put", "sig"],
          },
        ],
        {
          env,
          spawnSyncImpl: (command, args) => {
            executedSteps.push(args[1]);
            return { status: args[1] === "manifest" ? 1 : 0 };
          },
        },
      ),
    /Upload failed/u,
  );
  assert.deepEqual(executedSteps, ["k1", "manifest"]);
});
