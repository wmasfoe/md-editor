import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_NATIVE_TARGETS,
  measureNativeTargets,
  measurePathBytes,
  parsePlatformArch,
  parseTargetPathSpec,
} from "./native-metrics.mjs";

test("parsePlatformArch 解析并拒绝非法目标", () => {
  assert.deepEqual(parsePlatformArch("Linux/X64"), {
    target: "linux/x64",
    platform: "linux",
    arch: "x64",
  });
  assert.deepEqual(parsePlatformArch("darwin/arm64"), {
    target: "darwin/arm64",
    platform: "darwin",
    arch: "arm64",
  });
  assert.throws(() => parsePlatformArch("linux"), /非法平台\/架构标识/u);
  assert.throws(() => parsePlatformArch("linux/x64/extra"), /非法平台\/架构标识/u);
});

test("parseTargetPathSpec 解析 target=path 并拒绝缺路径", () => {
  assert.deepEqual(parseTargetPathSpec("linux/x64=/tmp/app.AppImage", "--native-installer"), {
    target: "linux/x64",
    path: "/tmp/app.AppImage",
  });
  assert.throws(
    () => parseTargetPathSpec("linux/x64", "--native-installer"),
    /需要 <platform>\/<arch>=<path>/u,
  );
  assert.throws(
    () => parseTargetPathSpec("linux/x64=", "--native-installer"),
    /需要 <platform>\/<arch>=<path>/u,
  );
});

test("measurePathBytes 测量文件与目录并显式标记缺测", () => {
  const root = mkdtempSync(join(tmpdir(), "md-editor-perf-native-"));
  try {
    const file = join(root, "installer.bin");
    writeFileSync(file, "1234567890");
    const fileResult = measurePathBytes(file);
    assert.equal(fileResult.status, "measured");
    assert.equal(fileResult.kind, "file");
    assert.equal(fileResult.bytes, 10);

    const directory = join(root, "app");
    mkdirSync(join(directory, "nested"), { recursive: true });
    writeFileSync(join(directory, "a.txt"), "12345");
    writeFileSync(join(directory, "nested", "b.txt"), "123");
    symlinkSync(file, join(directory, "link"));
    const dirResult = measurePathBytes(directory);
    assert.equal(dirResult.status, "measured");
    assert.equal(dirResult.kind, "directory");
    assert.equal(dirResult.bytes, 8);
    assert.equal(dirResult.files, 2);
    assert.equal(dirResult.symlinks, 1);
    assert.ok(dirResult.allocatedBytes === null || dirResult.allocatedBytes >= 8);

    assert.deepEqual(measurePathBytes(join(root, "missing.bin")), {
      status: "missing",
      reason: "path-not-found",
      path: join(root, "missing.bin"),
    });
    assert.equal(measurePathBytes(null).reason, "not-provided");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("measureNativeTargets 汇总已测目标并显式标记缺测目标", () => {
  const root = mkdtempSync(join(tmpdir(), "md-editor-perf-native-targets-"));
  try {
    const installer = join(root, "app.AppImage");
    const installDir = join(root, "installed");
    writeFileSync(installer, "installer");
    mkdirSync(installDir);
    writeFileSync(join(installDir, "app.bin"), "installed-bytes");
    const result = measureNativeTargets({
      targets: ["linux/x64", "darwin/arm64"],
      installers: [{ target: "linux/x64", path: installer }],
      installDirs: [{ target: "linux/x64", path: installDir }],
    });
    assert.equal(result.results.length, 2);
    const linux = result.results.find((item) => item.target === "linux/x64");
    assert.equal(linux.status, "measured");
    assert.deepEqual(linux.missingParts, []);
    assert.equal(linux.installers[0].bytes, 9);
    assert.equal(linux.installDirs[0].bytes, 15);
    const darwin = result.results.find((item) => item.target === "darwin/arm64");
    assert.equal(darwin.status, "missing");
    assert.deepEqual(darwin.missingParts, ["installer", "installDir"]);
    assert.deepEqual(result.missingTargets, ["darwin/arm64"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("默认目标覆盖发布工作流的五个平台架构", () => {
  assert.deepEqual(DEFAULT_NATIVE_TARGETS.toSorted(), [
    "darwin/arm64",
    "linux/arm64",
    "linux/x64",
    "windows/arm64",
    "windows/x64",
  ]);
});
