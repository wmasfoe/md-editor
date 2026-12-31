import assert from "node:assert/strict";
import test from "node:test";

import { parseArgs } from "./args.mjs";

test("parseArgs 返回稳定默认值并拆分 CSV", () => {
  const options = parseArgs([]);
  assert.equal(options.label, "current");
  assert.equal(options.out, "scratch/performance/editor-performance-metrics.json");
  assert.deepEqual(options.startupConditionList, ["cold", "warm", "cold-latency"]);
  assert.deepEqual(options.interactionConditionList, ["warm", "cold", "cpu4x"]);
  assert.deepEqual(options.docList, ["short", "mixed-3k", "mixed-long"]);
  assert.equal(options.startupSamples, 2);
  assert.equal(options.latencyMs, 150);
});

test("parseArgs 支持 --key=value、重复 native 参数与数值校验", () => {
  const options = parseArgs([
    "--out=custom.json",
    "--startup-samples",
    "3",
    "--cpu-throttle=6",
    "--native-installer",
    "linux/x64=/tmp/app.AppImage",
    "--native-installer=darwin/arm64=/tmp/app.dmg",
    "--native-install-dir",
    "linux/x64=/tmp/installed",
    "--skip-browser",
  ]);
  assert.equal(options.out, "custom.json");
  assert.equal(options.startupSamples, 3);
  assert.equal(options.cpuThrottle, 6);
  assert.deepEqual(options.nativeInstallers, [
    "linux/x64=/tmp/app.AppImage",
    "darwin/arm64=/tmp/app.dmg",
  ]);
  assert.deepEqual(options.nativeInstallDirs, ["linux/x64=/tmp/installed"]);
  assert.equal(options.skipBrowser, true);
});

test("parseArgs 拒绝未知参数、缺值与非法数值", () => {
  assert.throws(() => parseArgs(["--unknown"]), /未知参数/u);
  assert.throws(() => parseArgs(["--out"]), /缺少取值/u);
  assert.throws(() => parseArgs(["--startup-samples", "0"]), /正整数/u);
  assert.throws(() => parseArgs(["--latency-ms", "abc"]), /正数/u);
  assert.throws(() => parseArgs(["--skip-browser=1"]), /不接受取值/u);
});
