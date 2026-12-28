import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { verifyMinisignFile } from "./local-ai-runtime-contract.mjs";
import { publishDesktopDownloads } from "./publish-desktop-downloads.mjs";
import { createRehearsalArtifacts } from "./rehearse-desktop-downloads.mjs";
import { generateInstallScript } from "./write-install-script.mjs";
import { generateWindowsInstallScript } from "./write-install-script-windows.mjs";
import {
  generateUpdaterManifest,
  r2UrlFor,
  resolveUpdaterArtifacts,
} from "./write-r2-updater-manifest.mjs";

const production = "https://downloads.jiaqi.im";
const productionPublish = "https://downloads-publish.lijq1103.workers.dev";
const legacy = "https://download.jiaqi.im";
const staging = "https://downloads-staging.lijq1103.workers.dev";
const github = "https://api.github.com";
const storage = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";
const token = "dct_synthetic-test-token";
const version = "0.0.7";
const betaVersion = "0.0.8-beta.1";
const generation = "rel_0123456789abcdef01234567.gen_abcdef0123456789abcdef01";
const productionPreflight = "/api/publish/inkpoint/desktop-preflight";
const requiredWindowsArm64 = {
  REQUIRED_UPDATER_PLATFORMS: "windows-aarch64,windows-aarch64-nsis",
};
let root;
let stableFixture;
let betaFixture;
let dualWindowsFixture;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-downloads-test-"));
  stableFixture = await createRehearsalArtifacts(path.join(root, "stable"), version);
  await fs.appendFile(`${stableFixture.pathByName["Inkpoint.app.tar.gz"]}.sig`, "\n");
  betaFixture = await createRehearsalArtifacts(path.join(root, "beta"), betaVersion, {
    nsisZip: true,
    windowsArm64: true,
  });
  dualWindowsFixture = await createRehearsalArtifacts(path.join(root, "dual"), version, {
    windowsArm64: true,
  });
});

after(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
});

const sum = (data) => createHash("sha256").update(data).digest("hex");

async function assertWindowsSignatureMismatches(fixture, artifactsDir, assertRejected) {
  const [x64, arm64] = ["x64", "arm64"].map((arch) =>
    path.join(
      artifactsDir,
      `${path.relative(fixture.artifactsDir, fixture.pathByName[`Inkpoint_${version}_${arch}-setup.exe`])}.sig`,
    ),
  );
  const x64Signature = await fs.readFile(x64);
  const arm64Signature = await fs.readFile(arm64);
  assert.notDeepEqual(x64Signature, arm64Signature);
  try {
    for (const [x64Sidecar, arm64Sidecar, rejectedArch] of [
      [arm64Signature, x64Signature, "(?:x64|arm64)"],
      [arm64Signature, arm64Signature, "x64"],
      [x64Signature, x64Signature, "arm64"],
    ]) {
      await fs.writeFile(x64, x64Sidecar);
      await fs.writeFile(arm64, arm64Sidecar);
      await assertRejected(
        new RegExp(`Signature verification failed for .*_${rejectedArch}-setup\\.exe`, "u"),
      );
    }
  } finally {
    await fs.writeFile(x64, x64Signature);
    await fs.writeFile(arm64, arm64Signature);
  }
}

async function centerMock(t, settings = {}) {
  const calls = [];
  const uploads = new Map();
  const states = [];
  let registered;
  let requestFailure;
  let firstPutFailed = false;
  let servingStable = "0.0.6";
  const app = settings.app ?? "inkpoint";
  const isProduction = app === "inkpoint";
  const publishOrigin = isProduction ? productionPublish : staging;
  const bucket = isProduction ? "inkpoint-releases" : "downloads-staging-releases";
  const releases = `/api/publish/${app}/releases`;
  const attempts = new Map();
  const catalog = (origin) => {
    const entries = settings.catalog?.[origin] ?? [];
    return { app, total: entries.length, releases: entries };
  };
  const server = http.createServer(async (req, res) => {
    try {
      const origin = req.headers["x-test-origin"];
      const requestUrl = new URL(req.url, origin);
      const pathname = requestUrl.pathname;
      const call = { origin, method: req.method, pathname };
      calls.push(call);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (req.method === "POST") call.body = body.toString();
      const reply = (status, json) => {
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      };

      if (
        isProduction
          ? req.method === "POST" && pathname === productionPreflight
          : req.method === "GET" && pathname === `/api/publish/${app}/preflight`
      ) {
        assert.equal(origin, publishOrigin);
        assert.equal(req.headers.authorization, `Bearer ${token}`);
        assert.equal(req.headers["cache-control"], "no-store");
        let params;
        if (isProduction) {
          assert.equal(requestUrl.search, "");
          assert.equal(req.headers["content-type"], "application/json");
          params = JSON.parse(call.body);
          assert.deepEqual(Object.keys(params).toSorted(), ["channel", "probes", "version"]);
          assert.ok(params.probes.every((name) => /^[A-Za-z0-9_.+-]+$/u.test(name)));
          assert.equal(new Set(params.probes).size, params.probes.length);
        } else {
          assert.equal(requestUrl.searchParams.get("category"), "desktop");
          params = Object.fromEntries(requestUrl.searchParams);
        }
        const { version: candidate, channel, probes } = params;
        assert.equal(channel, candidate.includes("-") ? "beta" : "stable");
        if (settings.redirectPreflight) {
          res.writeHead(302, { location: github }).end();
          return;
        }
        if (settings.preflightStatus || registered?.status === "published") {
          return reply(settings.preflightStatus ?? 409, {});
        }
        if (settings.publicReadFailure) return reply(502, {});
        const state = registered ? "draft" : "available";
        states.push(state);
        return reply(200, {
          app,
          category: "desktop",
          version: candidate,
          channel,
          state,
          ...(isProduction && {
            catalog: catalog(production),
            legacyCatalog: catalog(legacy),
            updater: {
              version: settings.liveVersion ?? servingStable,
              platforms: {
                "darwin-aarch64": { url: `${legacy}/example.tar.gz`, signature: "mock" },
              },
            },
            visibleFiles: probes.filter((name) => settings.visibleFiles?.includes(name)),
          }),
          ...settings.preflightBody,
        });
      }
      if (req.method === "GET" && origin === github) {
        assert.equal(req.headers.authorization, undefined);
        assert.equal(pathname, `/repos/example/editor/releases/tags/v${version}`);
        return reply(settings.githubStatus ?? 200, settings.githubRelease);
      }
      if (req.method === "GET" && pathname === `/api/${app}/releases`) {
        assert.equal(isProduction, false);
        assert.equal(origin, staging);
        assert.equal(req.headers.authorization, undefined);
        return reply(200, catalog(staging));
      }
      if (
        req.method === "POST" &&
        (pathname === releases || pathname === `${releases}/${generation}/complete`)
      ) {
        assert.equal(origin, publishOrigin);
        assert.equal(requestUrl.search, "");
        assert.equal(req.headers.authorization, `Bearer ${token}`);
        if (settings.redirectPublish === pathname) {
          res.writeHead(307, { location: legacy }).end();
          return;
        }
        if (settings.retryPublish && !attempts.has(pathname)) {
          attempts.set(pathname, call.body);
          return reply(503, {});
        }
        if (attempts.has(pathname)) assert.equal(call.body, attempts.get(pathname));
      }
      if (req.method === "POST" && pathname === releases) {
        assert.equal(req.headers["content-type"], "application/json");
        const request = JSON.parse(call.body);
        const draft = { ...request, id: generation, app, status: "draft" };
        const existing = Boolean(registered);
        if (registered) assert.deepEqual(draft, registered);
        registered = draft;
        if (settings.registrationConflict) return reply(409, { code: "conflict" });
        return reply(existing ? 200 : 201, {
          release: registered,
          uploads: request.assets.map(({ fileName }) => {
            const objectKey = [
              "release-staging",
              app,
              "desktop",
              request.channel,
              request.version,
              generation,
              fileName,
            ].join("/");
            const encodedKey = objectKey.split("/").map(encodeURIComponent).join("/");
            const url = `${settings.uploadOrigin ?? storage}/${bucket}/${encodedKey}?synthetic=1`;
            return {
              fileName,
              objectKey,
              method: "PUT",
              url: settings.changeUploadUrl ? settings.changeUploadUrl(url) : url,
              headers: settings.uploadHeaders ?? {},
            };
          }),
        });
      }
      if (req.method === "PUT") {
        assert.equal(origin, storage);
        assert.equal(req.headers.authorization, undefined);
        const fileName = decodeURIComponent(path.posix.basename(pathname));
        const asset = registered.assets.find((record) => record.fileName === fileName);
        assert.equal(asset.sha256, sum(body));
        assert.equal(Number(req.headers["content-length"]), body.length);
        if (uploads.has(fileName)) assert.deepEqual(body, uploads.get(fileName));
        if (settings.failUpload === fileName) return reply(403, { error: "mock refusal" });
        if (settings.failUploadOnce === fileName && !firstPutFailed) {
          firstPutFailed = true;
          return reply(403, { error: "temporary mock refusal" });
        }
        uploads.set(fileName, body);
        return reply(200);
      }
      if (req.method === "POST" && pathname === `${releases}/${generation}/complete`) {
        assert.equal(req.headers["content-type"], undefined);
        assert.equal(call.body, "");
        assert.equal(uploads.size, registered.assets.length);
        if (registered.channel === "stable") servingStable = registered.version;
        registered.status = "published";
        return reply(200, { release: registered });
      }
      assert.fail(`Unexpected mock request: ${req.method} ${requestUrl}`);
    } catch (error) {
      requestFailure = error;
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    assert.ifError(requestFailure);
  });
  const fetchImpl = (url, init) => {
    const logical = new URL(url);
    assert.equal(init.redirect, "error");
    assert.ok([publishOrigin, storage, github].includes(logical.origin));
    const headers = new Headers(init.headers);
    headers.set("x-test-origin", logical.origin);
    return fetch(`http://127.0.0.1:${server.address().port}${logical.pathname}${logical.search}`, {
      ...init,
      headers,
    });
  };
  return { calls, uploads, states, fetchImpl, currentStable: () => servingStable };
}

async function run(t, mock, options = {}) {
  const fixture = options.fixture ?? stableFixture;
  const outputDir = await fs.mkdtemp(path.join(root, "output-"));
  return publishDesktopDownloads({
    environment: options.environment ?? "production",
    env: {
      DOWNLOAD_CENTER_TOKEN: token,
      DOWNLOAD_CENTER_URL: production,
      ...options.env,
    },
    metadata: {
      version: options.version ?? version,
      notes: options.notes ?? "Desktop release test",
      publicKey: fixture.publicKey,
      ...(options.environment === "staging"
        ? {}
        : {
            repository: "example/editor",
            tagName: `v${options.version ?? version}`,
            releaseNotesUrl: `https://github.com/example/editor/releases/tag/v${options.version ?? version}`,
          }),
    },
    artifactsDir: fixture.artifactsDir,
    outputDir,
    fetchImpl: mock.fetchImpl,
  });
}

async function assertUploadedFiles(mock, fixture, releaseVersion, publicOrigin, app) {
  assert.ok(mock.uploads.has(`Inkpoint_${releaseVersion}_aarch64.dmg`));
  const base = `${publicOrigin}/${app}/desktop/${releaseVersion}`;
  const manifest = JSON.parse(mock.uploads.get("updater.json").toString());
  assert.equal(manifest.version, releaseVersion);
  assert.equal(manifest.notes, "Desktop release test");
  const hasArm64 = Object.hasOwn(fixture.pathByName, `Inkpoint_${releaseVersion}_arm64-setup.exe`);
  const slots = Object.keys(manifest.platforms).toSorted();
  assert.deepEqual(slots, [
    "darwin-aarch64",
    "darwin-aarch64-app",
    "linux-aarch64",
    "linux-aarch64-appimage",
    "linux-aarch64-deb",
    "linux-x86_64",
    "linux-x86_64-appimage",
    "linux-x86_64-deb",
    ...(hasArm64 ? ["windows-aarch64", "windows-aarch64-nsis"] : []),
    "windows-x86_64",
    "windows-x86_64-nsis",
  ]);
  for (const [bare, qualified] of [
    ["darwin-aarch64", "darwin-aarch64-app"],
    ["linux-aarch64", "linux-aarch64-appimage"],
    ["linux-x86_64", "linux-x86_64-appimage"],
    ["windows-x86_64", "windows-x86_64-nsis"],
  ]) {
    assert.deepEqual(manifest.platforms[bare], manifest.platforms[qualified]);
  }
  if (hasArm64) {
    assert.deepEqual(
      manifest.platforms["windows-aarch64"],
      manifest.platforms["windows-aarch64-nsis"],
    );
    assert.equal(
      manifest.platforms["windows-aarch64"].url,
      `${base}/Inkpoint_${releaseVersion}_arm64-setup.exe`,
    );
  }
  const payloads = new Set(Object.values(manifest.platforms).map(({ url }) => url));
  const signatureCount = hasArm64 ? 7 : 6;
  assert.equal(payloads.size, signatureCount);
  for (const { url, signature } of Object.values(manifest.platforms)) {
    const name = new URL(url).pathname.split("/").at(-1);
    assert.equal(url, `${base}/${name}`);
    assert.equal(signature, mock.uploads.get(`${name}.sig`).toString().trim());
    assert.deepEqual(
      mock.uploads.get(`${name}.sig`),
      await fs.readFile(`${fixture.pathByName[name]}.sig`),
    );
  }

  for (const [fileName, file] of Object.entries(fixture.pathByName)) {
    assert.deepEqual(mock.uploads.get(fileName), await fs.readFile(file));
  }
  assert.match(mock.uploads.get("install.sh").toString(), new RegExp(`${base}/Inkpoint_`));
  assert.match(mock.uploads.get("install.ps1").toString(), /x64-setup\.exe/u);
  assert.equal(mock.uploads.size, Object.keys(fixture.pathByName).length + signatureCount + 3);
}

test("publishes the existing stable artifact names and six Tauri payloads through the real SDK", async (t) => {
  const mock = await centerMock(t);
  const release = await run(t, mock);
  assert.equal(release.channel, "stable");
  assert.equal(mock.currentStable(), version);
  const writes = mock.calls.filter(({ method }) => method === "POST");
  assert.deepEqual(
    writes.map(({ origin, pathname }) => [origin, pathname]),
    [
      [productionPublish, productionPreflight],
      [productionPublish, "/api/publish/inkpoint/releases"],
      [productionPublish, `/api/publish/inkpoint/releases/${generation}/complete`],
    ],
  );
  assert.equal(mock.calls[0], writes[0]);
  assert.equal(mock.calls[1], writes[1]);
  assert.equal(mock.calls.at(-1), writes[2]);
  assert.deepEqual(JSON.parse(writes[0].body), {
    version,
    channel: "stable",
    probes: [
      `Inkpoint_${version}_aarch64.dmg`,
      `Inkpoint_${version}_x64-setup.exe`,
      "Inkpoint.app.tar.gz",
      `Inkpoint_${version}_amd64.AppImage`,
      `Inkpoint_${version}_aarch64.AppImage`,
      `Inkpoint_${version}_amd64.deb`,
      `Inkpoint_${version}_arm64.deb`,
    ],
  });
  const { assets, ...registration } = JSON.parse(writes[1].body);
  assert.deepEqual(registration, {
    version,
    category: "desktop",
    channel: "stable",
    notes: "Desktop release test",
    releaseNotesUrl: `https://github.com/example/editor/releases/tag/v${version}`,
    tagName: `v${version}`,
  });
  assert.deepEqual(
    assets.find(({ fileName }) => fileName === `Inkpoint_${version}_x64-setup.exe`),
    {
      fileName: `Inkpoint_${version}_x64-setup.exe`,
      platform: "windows-x64",
      arch: "x64",
      contentType: "application/x-msdownload",
      sha256: sum(mock.uploads.get(`Inkpoint_${version}_x64-setup.exe`)),
    },
  );
  assert.equal(writes[2].body, "");
  assert.ok(
    mock.calls.slice(2, -1).every(({ method, origin }) => method === "PUT" && origin === storage),
  );
  await assertUploadedFiles(mock, stableFixture, version, legacy, "inkpoint");
  const previousManifest = generateUpdaterManifest({
    version,
    notes: "Desktop release test",
    artifacts: resolveUpdaterArtifacts(stableFixture.artifactsDir, version),
    urlFor: r2UrlFor(legacy, "inkpoint"),
  });
  assert.equal(
    mock.uploads.get("updater.json").toString(),
    `${JSON.stringify(previousManifest, null, 2)}\n`,
  );
  async function previousInstallerInput(suffix) {
    const name = `Inkpoint_${version}_${suffix}`;
    return [
      r2UrlFor(legacy, "inkpoint")(name, version),
      sum(await fs.readFile(stableFixture.pathByName[name])),
    ];
  }
  const [dmgUrl, dmgSha256] = await previousInstallerInput("aarch64.dmg");
  const [linuxX64Url, linuxX64Sha256] = await previousInstallerInput("amd64.AppImage");
  const [linuxArm64Url, linuxArm64Sha256] = await previousInstallerInput("aarch64.AppImage");
  const [winX64Url, winX64Sha256] = await previousInstallerInput("x64-setup.exe");
  assert.equal(
    mock.uploads.get("install.sh").toString(),
    generateInstallScript({
      version,
      dmgUrl,
      dmgSha256,
      linuxX64Url,
      linuxX64Sha256,
      linuxArm64Url,
      linuxArm64Sha256,
    }),
  );
  assert.equal(
    mock.uploads.get("install.ps1").toString(),
    generateWindowsInstallScript({ version, winX64Url, winX64Sha256 }),
  );
});

test("publishes separate Windows installers and consumes their signed payloads in either directory order", async (t) => {
  const fixture = dualWindowsFixture;
  const reversedDir = path.join(root, "windows-x64-first");
  await fs.cp(fixture.artifactsDir, reversedDir, { recursive: true });
  await fs.rename(path.join(reversedDir, "artifacts-windows-x64"), path.join(reversedDir, "00"));
  const legacyMock = await centerMock(t);
  await run(t, legacyMock);
  const previous = JSON.parse(legacyMock.uploads.get("updater.json"));
  const archive = [];
  for (const artifactsDir of [fixture.artifactsDir, reversedDir]) {
    const mock = await centerMock(t);
    const released = await run(t, mock, {
      fixture: { ...fixture, artifactsDir },
      env: requiredWindowsArm64,
    });
    const manifestBytes = mock.uploads.get("updater.json");
    archive.push(manifestBytes);
    const { platforms } = JSON.parse(manifestBytes);
    assert.deepEqual(Object.keys(platforms), [
      ...Object.keys(previous.platforms),
      "windows-aarch64",
      "windows-aarch64-nsis",
    ]);
    for (const [arch, updaterArch] of [
      ["x64", "x86_64"],
      ["arm64", "aarch64"],
    ]) {
      const fileName = `Inkpoint_${version}_${arch}-setup.exe`;
      const payload = mock.uploads.get(fileName);
      const publishedSignature = mock.uploads.get(`${fileName}.sig`);
      assert.deepEqual(payload, await fs.readFile(fixture.pathByName[fileName]));
      assert.deepEqual(
        publishedSignature,
        await fs.readFile(`${fixture.pathByName[fileName]}.sig`),
      );
      const registered = released.assets.find((asset) => asset.fileName === fileName);
      assert.equal(registered.platform, `windows-${arch}`);
      assert.equal(registered.arch, arch);
      assert.equal(registered.sha256, sum(payload));
      const entry = platforms[`windows-${updaterArch}-nsis`];
      assert.deepEqual(platforms[`windows-${updaterArch}`], entry);
      assert.equal(entry.url, `${legacy}/inkpoint/desktop/${version}/${fileName}`);
      assert.equal(entry.signature, publishedSignature.toString().trim());
      await verifyMinisignFile(fixture.pathByName[fileName], entry.signature, fixture.publicKey);
      assert.ok(mock.uploads.get("install.ps1").toString().includes(sum(payload)));
      assert.ok(mock.uploads.get("install.ps1").toString().includes(entry.url));
    }
    assert.equal(platforms["windows-x86_64"].url, previous.platforms["windows-x86_64"].url);
  }
  assert.deepEqual(archive[0], archive[1]);
});

test("refuses missing, misleading, and incorrectly signed Windows artifacts before SDK preflight", async (t) => {
  const arm = `Inkpoint_${version}_arm64-setup.exe`;
  const mock = await centerMock(t);
  await assert.rejects(
    run(t, mock, { env: requiredWindowsArm64 }),
    /windows-aarch64, windows-aarch64-nsis/u,
  );
  const fixture = dualWindowsFixture;
  const artifactsDir = path.join(root, "windows-arm64-errors");
  await fs.cp(fixture.artifactsDir, artifactsDir, { recursive: true });
  const armPath = path.join(
    artifactsDir,
    path.relative(fixture.artifactsDir, fixture.pathByName[arm]),
  );
  const attempt = () =>
    run(t, mock, { fixture: { ...fixture, artifactsDir }, env: requiredWindowsArm64 });

  await assertWindowsSignatureMismatches(fixture, artifactsDir, (error) =>
    assert.rejects(attempt(), error),
  );
  await fs.rm(`${armPath}.sig`);
  await assert.rejects(attempt(), /windows-aarch64, windows-aarch64-nsis/u);
  await fs.rename(
    armPath,
    path.join(path.dirname(armPath), `Inkpoint_${version}_x64_arm64-setup.exe`),
  );
  await assert.rejects(attempt(), /Unexpected Windows installer filename/u);
  assert.equal(mock.calls.length, 0);
});

test("legacy CLI verifies both Windows signature bindings before generating R2 and tap entries", async () => {
  const work = path.join(root, "legacy-arm64");
  const tauriDir = path.join(work, "apps/desktop/src-tauri");
  await fs.mkdir(tauriDir, { recursive: true });
  const fixture = dualWindowsFixture;
  await fs.writeFile(
    path.join(tauriDir, "tauri.conf.json"),
    JSON.stringify({ plugins: { updater: { pubkey: fixture.publicKey } } }),
  );
  const artifactsDir = path.join(work, "artifacts");
  await fs.cp(fixture.artifactsDir, artifactsDir, { recursive: true });
  const arm = `Inkpoint_${version}_arm64-setup.exe`;
  const x64 = `Inkpoint_${version}_x64-setup.exe`;
  const r2Output = path.join(work, "r2/updater.json");
  const tapOutput = path.join(work, "tap/md-editor-latest.json");
  const runLegacy = () =>
    promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL("./write-r2-updater-manifest.mjs", import.meta.url))],
      {
        cwd: work,
        env: {
          ...requiredWindowsArm64,
          ARTIFACTS_DIR: artifactsDir,
          RELEASE_VERSION: version,
          RELEASE_NOTES: "Desktop release test",
          DISTRIBUTION_URL: "https://downloads.example.invalid",
          OUTPUT_PATH: r2Output,
          TAP_REPOSITORY: "example/tap",
          TAP_RELEASE_TAG: `md-editor-v${version}`,
          TAP_OUTPUT_PATH: tapOutput,
        },
      },
    );
  await runLegacy();
  const r2 = JSON.parse(await fs.readFile(r2Output, "utf8"));
  const tap = JSON.parse(await fs.readFile(tapOutput, "utf8"));
  assert.equal(Object.keys(r2.platforms).length, 12);
  assert.deepEqual(Object.keys(tap.platforms), Object.keys(r2.platforms));
  for (const [key, file] of [
    ["windows-aarch64", arm],
    ["windows-x86_64", x64],
  ]) {
    assert.equal(
      r2.platforms[key].url,
      `https://downloads.example.invalid/inkpoint/desktop/${version}/${file}`,
    );
    assert.equal(
      tap.platforms[key].url,
      `https://github.com/example/tap/releases/download/md-editor-v${version}/${file}`,
    );
    assert.deepEqual(tap.platforms[`${key}-nsis`], tap.platforms[key]);
    assert.deepEqual(r2.platforms[`${key}-nsis`], r2.platforms[key]);
    assert.equal(tap.platforms[key].signature, r2.platforms[key].signature);
    await verifyMinisignFile(
      fixture.pathByName[file],
      tap.platforms[key].signature,
      fixture.publicKey,
    );
  }
  await fs.rm(r2Output);
  await fs.rm(tapOutput);
  async function assertRejected(error) {
    await assert.rejects(runLegacy(), error);
    await assert.rejects(fs.access(r2Output), { code: "ENOENT" });
    await assert.rejects(fs.access(tapOutput), { code: "ENOENT" });
  }
  await assertWindowsSignatureMismatches(fixture, artifactsDir, assertRejected);
  const sidecar = path.join(
    artifactsDir,
    `${path.relative(fixture.artifactsDir, fixture.pathByName[arm])}.sig`,
  );
  await fs.rm(sidecar);
  await assertRejected(/缺少必备平台.*windows-aarch64, windows-aarch64-nsis/u);
});

test("SDK updater URLs encode literal plus signs while publishing the original signed name", async (t) => {
  const artifactsDir = path.join(root, "encoded-updater-name");
  await fs.cp(stableFixture.artifactsDir, artifactsDir, { recursive: true });
  const original = path.join(
    artifactsDir,
    path.relative(stableFixture.artifactsDir, stableFixture.pathByName["Inkpoint.app.tar.gz"]),
  );
  const fileName = "Inkpoint_stage+arm64.app.tar.gz";
  const renamed = path.join(path.dirname(original), fileName);
  await fs.rename(original, renamed);
  await fs.rename(`${original}.sig`, `${renamed}.sig`);
  const bytes = await fs.readFile(renamed);
  const mock = await centerMock(t, {
    visibleFiles: [fileName],
    githubRelease: {
      tag_name: `v${version}`,
      draft: false,
      prerelease: false,
      assets: [{ name: fileName, state: "uploaded", digest: `sha256:${sum(bytes)}` }],
    },
  });
  await run(t, mock, { fixture: { ...stableFixture, artifactsDir } });
  assert.ok(JSON.parse(mock.calls[0].body).probes.includes(fileName));
  assert.ok(mock.calls[0].body.includes('"Inkpoint_stage+arm64.app.tar.gz"'));
  assert.ok(
    mock.calls.some(
      ({ method, pathname }) =>
        method === "PUT" &&
        pathname ===
          `/inkpoint-releases/release-staging/inkpoint/desktop/stable/${version}/${generation}/Inkpoint_stage%2Barm64.app.tar.gz`,
    ),
  );
  const { platforms } = JSON.parse(mock.uploads.get("updater.json").toString());
  assert.equal(
    platforms["darwin-aarch64"].url,
    `${legacy}/inkpoint/desktop/${version}/Inkpoint_stage%2Barm64.app.tar.gz`,
  );
  assert.deepEqual(platforms["darwin-aarch64-app"], platforms["darwin-aarch64"]);
  assert.deepEqual(mock.uploads.get(fileName), bytes);
  assert.deepEqual(mock.uploads.get(`${fileName}.sig`), await fs.readFile(`${renamed}.sig`));
});

test("beta keeps the stable pointer and accepts the legacy NSIS ZIP form", async (t) => {
  const mock = await centerMock(t);
  const release = await run(t, mock, {
    version: betaVersion,
    fixture: betaFixture,
    env: requiredWindowsArm64,
  });
  assert.equal(release.channel, "beta");
  assert.equal(mock.currentStable(), "0.0.6");
  assert.match(
    JSON.parse(mock.uploads.get("updater.json")).platforms["windows-x86_64"].url,
    /\.nsis\.zip$/u,
  );
  await assertUploadedFiles(mock, betaFixture, betaVersion, legacy, "inkpoint");
});

test("staging uses a separate application, origin, paths and download links", async (t) => {
  const mock = await centerMock(t, { app: "inkpoint-staging" });
  const release = await run(t, mock, {
    environment: "staging",
    fixture: dualWindowsFixture,
    env: { DOWNLOAD_CENTER_URL: staging, ...requiredWindowsArm64 },
  });
  assert.equal(release.app, "inkpoint-staging");
  assert.ok(mock.calls.every(({ origin }) => [staging, storage].includes(origin)));
  assert.deepEqual(
    mock.calls.slice(0, 2).map(({ method, pathname }) => [method, pathname]),
    [
      ["GET", "/api/publish/inkpoint-staging/preflight"],
      ["GET", "/api/inkpoint-staging/releases"],
    ],
  );
  await assertUploadedFiles(mock, dualWindowsFixture, version, staging, "inkpoint-staging");
});

test("missing credentials and cross-environment or untrusted origins fail before requests", async (t) => {
  const mock = await centerMock(t);
  await assert.rejects(run(t, mock, { env: { DOWNLOAD_CENTER_TOKEN: "" } }), /TOKEN is required/u);
  await assert.rejects(
    run(t, mock, { env: { DOWNLOAD_CENTER_URL: staging } }),
    /approved production/u,
  );
  await assert.rejects(
    run(t, mock, { env: { DOWNLOAD_CENTER_URL: productionPublish } }),
    /approved production/u,
  );
  await assert.rejects(run(t, mock, { environment: "staging" }), /approved staging/u);
  await assert.rejects(
    run(t, mock, { env: { DOWNLOAD_CENTER_URL: `${production}@example.invalid` } }),
    /approved production/u,
  );
  assert.deepEqual(mock.calls, []);
});

test("artifact validation catches missing slots, changed bytes, wrong versions and wrong public keys", async (t) => {
  const mock = await centerMock(t);
  await assert.rejects(run(t, mock, { version: betaVersion }), /artifact version/iu);
  await assert.rejects(
    run(t, mock, { fixture: { ...stableFixture, publicKey: betaFixture.publicKey } }),
    /signature verification failed/iu,
  );

  const damaged = path.join(root, "damaged");
  await fs.cp(stableFixture.artifactsDir, damaged, { recursive: true });
  const fixture = { ...stableFixture, artifactsDir: damaged };
  const armDeb = path.join(damaged, "artifacts-linux-arm64", `Inkpoint_${version}_arm64.deb`);
  await fs.appendFile(armDeb, "tampering");
  await assert.rejects(run(t, mock, { fixture }), /Signature verification failed/u);
  await fs.rm(`${armDeb}.sig`);
  await assert.rejects(run(t, mock, { fixture }), /Missing updater artifacts or signatures/u);

  const missingZsync = path.join(root, "missing-zsync");
  await fs.cp(stableFixture.artifactsDir, missingZsync, { recursive: true });
  await fs.rm(
    path.join(missingZsync, "artifacts-linux-x64", `Inkpoint_${version}_amd64.AppImage.zsync`),
  );
  await assert.rejects(
    run(t, mock, { fixture: { ...stableFixture, artifactsDir: missingZsync } }),
    /Missing or mismatched zsync/u,
  );
  assert.deepEqual(mock.calls, []);
});

test("rejects a correctly signed macOS archive whose embedded version differs", async (t) => {
  const mock = await centerMock(t);
  const fixture = await createRehearsalArtifacts(path.join(root, "wrong-mac-version"), version, {
    appVersion: betaVersion,
  });
  await assert.rejects(run(t, mock, { fixture }), /Version mismatch in Inkpoint\.app\.tar\.gz/u);
  assert.deepEqual(mock.calls, []);
});

test("production preflight rejects historical, current and orphaned assets and fails closed", async (t) => {
  for (const [settings, message] of [
    [{ preflightStatus: 409 }, /HTTP 409/u],
    [{ preflightStatus: 401 }, /HTTP 401/u],
    [{ preflightStatus: 403 }, /HTTP 403/u],
    [{ preflightStatus: 503 }, /HTTP 503/u],
    [{ preflightBody: { state: "published" } }, /Invalid Download Center preflight/u],
    [{ preflightBody: { channel: "beta" } }, /Invalid Download Center preflight/u],
    [{ redirectPreflight: true }, /fetch failed/u],
    [
      { catalog: { [production]: [{ version, category: "desktop", assets: [] }] } },
      /different GitHub release tag/u,
    ],
    [
      { catalog: { [legacy]: [{ version, category: "desktop", assets: [] }] } },
      /different GitHub release tag/u,
    ],
    [{ liveVersion: version }, /already live/u],
    [{ visibleFiles: [`Inkpoint_${version}_aarch64.dmg`], githubStatus: 404 }, /HTTP 404/u],
    [{ publicReadFailure: true }, /HTTP 502/u],
    [{ preflightBody: { catalog: { app: "inkpoint", total: 0 } } }, /Invalid release catalog/u],
    [{ preflightBody: { legacyCatalog: null } }, /Invalid release catalog/u],
    [{ preflightBody: { updater: null } }, /Invalid updater manifest/u],
    [{ preflightBody: { visibleFiles: null } }, /Invalid visible files/u],
    [
      { preflightBody: { visibleFiles: [`Inkpoint_${version}_aarch64.dmg.sig`] } },
      /Invalid visible files/u,
    ],
    [
      { preflightBody: { visibleFiles: ["Inkpoint.app.tar.gz", "Inkpoint.app.tar.gz"] } },
      /Invalid visible files/u,
    ],
  ]) {
    const mock = await centerMock(t, settings);
    await assert.rejects(run(t, mock), message);
    assert.equal(mock.calls[0].pathname, productionPreflight);
    assert.ok(mock.calls.slice(1).every(({ origin }) => origin === github));
  }
});

async function githubMirror() {
  const fileName = `Inkpoint_${version}_aarch64.dmg`;
  const asset = {
    name: fileName,
    state: "uploaded",
    digest: `sha256:${sum(await fs.readFile(stableFixture.pathByName[fileName]))}`,
  };
  const entry = {
    version,
    category: "desktop",
    tagName: `v${version}`,
    assets: [{ fileName, isR2Cached: false }],
  };
  return {
    catalog: { [production]: [entry], [legacy]: [entry] },
    visibleFiles: [fileName],
    githubRelease: { tag_name: entry.tagName, draft: false, prerelease: false, assets: [asset] },
  };
}

test("resumes an interrupted upload for the same GitHub release without republishing once live", async (t) => {
  const mock = await centerMock(t, { ...(await githubMirror()), failUploadOnce: "updater.json" });
  await assert.rejects(run(t, mock), /Upload failed with 403/u);
  assert.equal(mock.currentStable(), "0.0.6");
  const result = await run(t, mock);
  assert.equal(result.id, generation);
  assert.equal(mock.currentStable(), version);
  assert.deepEqual(mock.states, ["available", "draft"]);
  await assert.rejects(run(t, mock), /HTTP 409/u);
  assert.deepEqual(
    mock.calls.filter(({ method }) => method === "POST").map(({ pathname }) => pathname),
    [
      productionPreflight,
      "/api/publish/inkpoint/releases",
      productionPreflight,
      "/api/publish/inkpoint/releases",
      `/api/publish/inkpoint/releases/${generation}/complete`,
      productionPreflight,
    ],
  );
  assert.equal(mock.calls.filter(({ origin }) => origin === github).length, 2);
  await assertUploadedFiles(mock, stableFixture, version, legacy, "inkpoint");
});

test("server conflict wins over a matching GitHub mirror and mismatched bytes never register", async (t) => {
  const mirror = await githubMirror();
  const published = await centerMock(t, { ...mirror, preflightStatus: 409 });
  await assert.rejects(run(t, published), /HTTP 409/u);
  assert.equal(published.calls.length, 1);

  mirror.githubRelease.assets[0].digest = `sha256:${"0".repeat(64)}`;
  const changed = await centerMock(t, mirror);
  await assert.rejects(run(t, changed), /GitHub asset SHA-256 does not match/u);
  assert.equal(changed.calls[0].pathname, productionPreflight);
  assert.ok(changed.calls.slice(1).every(({ origin }) => origin === github));
});

test("the SDK retries registration and completion on the production publish origin", async (t) => {
  const mock = await centerMock(t, { retryPublish: true });
  assert.equal((await run(t, mock)).id, generation);
  assert.deepEqual(
    mock.calls
      .filter(({ method }) => method === "POST")
      .map(({ origin, pathname }) => [origin, pathname]),
    [
      [productionPublish, productionPreflight],
      [productionPublish, "/api/publish/inkpoint/releases"],
      [productionPublish, "/api/publish/inkpoint/releases"],
      [productionPublish, `/api/publish/inkpoint/releases/${generation}/complete`],
      [productionPublish, `/api/publish/inkpoint/releases/${generation}/complete`],
    ],
  );
  await assertUploadedFiles(mock, stableFixture, version, legacy, "inkpoint");
});

test("the SDK refuses redirects on both production publish routes", async (t) => {
  for (const redirectPublish of [
    "/api/publish/inkpoint/releases",
    `/api/publish/inkpoint/releases/${generation}/complete`,
  ]) {
    const mock = await centerMock(t, { redirectPublish });
    await assert.rejects(run(t, mock), {
      message: `POST ${redirectPublish} request failed`,
    });
    assert.equal(mock.calls.at(-1).pathname, redirectPublish);
    assert.ok(mock.calls.every(({ origin }) => [productionPublish, storage].includes(origin)));
    assert.equal(mock.currentStable(), "0.0.6");
  }
});

test("beta resumes the same staging generation without changing stable", async (t) => {
  const mock = await centerMock(t, { failUploadOnce: "Inkpoint.app.tar.gz" });
  const inputs = { version: betaVersion, fixture: betaFixture };
  await assert.rejects(run(t, mock, inputs), /Upload failed with 403/u);
  assert.ok(mock.calls.every(({ pathname }) => !pathname.endsWith("/complete")));
  assert.equal((await run(t, mock, inputs)).id, generation);
  assert.deepEqual(mock.states, ["available", "draft"]);
  assert.equal(mock.currentStable(), "0.0.6");
  assert.ok(
    mock.calls
      .filter(({ method }) => method === "PUT")
      .every(({ pathname }) =>
        pathname.startsWith(
          `/inkpoint-releases/release-staging/inkpoint/desktop/beta/${betaVersion}/${generation}/`,
        ),
      ),
  );
  await assertUploadedFiles(mock, betaFixture, betaVersion, legacy, "inkpoint");
});

test("SDK rejects an unexpected upload destination, registration conflict and failed upload without completing", async (t) => {
  for (const settings of [
    { uploadOrigin: legacy },
    { changeUploadUrl: (url) => url.replace("/inkpoint/", "/inkpoint-staging/") },
    {
      changeUploadUrl: (url) => url.replace("/inkpoint-releases/", "/downloads-staging-releases/"),
    },
    { changeUploadUrl: (url) => url.replace("/release-staging/", "/public/") },
    { changeUploadUrl: (url) => url.replace("/stable/", "/beta/") },
    { changeUploadUrl: (url) => url.replace(`/${generation}/`, "/rel_dead.gen_beef/") },
    {
      changeUploadUrl: (url) =>
        url.replace(`/${generation}/`, `/${generation.replace("abc", "123")}/`),
    },
    { changeUploadUrl: (url) => url.replace(/[^/]+\?synthetic=1$/u, "unlisted.dmg?synthetic=1") },
    { uploadHeaders: { Authorization: `Bearer ${token}` } },
    { registrationConflict: true },
    { failUpload: "updater.json" },
  ]) {
    const mock = await centerMock(t, settings);
    await assert.rejects(run(t, mock));
    if (!settings.failUpload) assert.ok(mock.calls.every(({ method }) => method !== "PUT"));
    assert.deepEqual(
      mock.calls.filter(({ method }) => method === "POST").map(({ pathname }) => pathname),
      [productionPreflight, "/api/publish/inkpoint/releases"],
    );
  }
});

async function assertTapRecovery(t, windows) {
  const fixture = windows === "x64-only" ? stableFixture : dualWindowsFixture;
  const work = path.join(root, `tap-recovery-${windows}`);
  const checkout = path.join(work, "source");
  const committed = path.join(work, "committed");
  const app = path.join(checkout, "apps/desktop");
  const notes = `## ${version}\n- Original release notes`;
  const tag = `desktop-v${version}`;
  await fs.mkdir(path.join(app, "src-tauri"), { recursive: true });
  await fs.mkdir(committed);
  await fs.writeFile(path.join(app, "CHANGELOG.md"), `${notes}\n`);
  await fs.writeFile(
    path.join(app, "src-tauri/tauri.conf.json"),
    JSON.stringify({
      version,
      plugins: { updater: { pubkey: fixture.publicKey } },
    }),
  );
  await fs.cp(
    fileURLToPath(new URL("./", import.meta.url)),
    path.join(checkout, "scripts/release"),
    { recursive: true },
  );
  await fs.symlink(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    path.join(checkout, "node_modules"),
    "dir",
  );
  const exec = promisify(execFile);
  const git = (...args) => exec("git", args, { cwd: checkout });
  await git("init", "-q");
  await git("add", "apps", "scripts");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  await git("-c", "tag.gpgsign=false", "tag", tag);

  const artifactsDir = path.join(work, "artifacts");
  await fs.cp(fixture.artifactsDir, artifactsDir, { recursive: true });
  const originalDmg = path.join(artifactsDir, "artifacts-macos", `Inkpoint_${version}_aarch64.dmg`);
  const dmgName = `Inkpoint_${version}_special+test_aarch64.dmg`;
  const dmg = path.join(path.dirname(originalDmg), dmgName);
  await fs.rename(originalDmg, dmg);
  const dmgUrl = `${legacy}/inkpoint/desktop/${version}/Inkpoint_${version}_special%2Btest_aarch64.dmg`;
  const mock = await centerMock(t);
  await run(t, mock, { notes, fixture: { ...fixture, artifactsDir } });
  assert.deepEqual(mock.uploads.get(dmgName), await fs.readFile(dmg));
  assert.ok(mock.uploads.get("install.sh").toString().includes(dmgUrl));
  for (const name of ["updater.json", "install.sh", "install.ps1"]) {
    await fs.writeFile(path.join(committed, name), mock.uploads.get(name));
  }
  const recover = (output) =>
    exec(
      process.execPath,
      [
        fileURLToPath(new URL("./recover-desktop-tap.mjs", import.meta.url)),
        tag,
        artifactsDir,
        committed,
        output,
      ],
      { cwd: checkout },
    );
  const output = path.join(work, "tap");
  await recover(output);
  assert.deepEqual(
    await fs.readFile(path.join(output, "install-md-editor.sh")),
    mock.uploads.get("install.sh"),
  );
  assert.deepEqual(
    await fs.readFile(path.join(output, "install-md-editor.ps1")),
    mock.uploads.get("install.ps1"),
  );
  const cask = await fs.readFile(path.join(output, "Casks/md-editor.rb"), "utf8");
  assert.match(cask, /sha256 "[a-f0-9]{64}"/u);
  assert.ok(cask.includes(`url "${dmgUrl}"`));
  const updater = JSON.parse(await fs.readFile(path.join(output, "md-editor-latest.json"), "utf8"));
  assert.equal(
    updater.platforms["darwin-aarch64"].url,
    `https://github.com/wmasfoe/homebrew-tap/releases/download/md-editor-${tag}/Inkpoint.app.tar.gz`,
  );
  assert.equal(
    updater.platforms["darwin-aarch64"].signature,
    JSON.parse(mock.uploads.get("updater.json")).platforms["darwin-aarch64"].signature,
  );
  const committedPlatforms = JSON.parse(mock.uploads.get("updater.json")).platforms;
  assert.deepEqual(Object.keys(updater.platforms), Object.keys(committedPlatforms));
  assert.equal(Object.keys(updater.platforms).length, windows === "x64-only" ? 10 : 12);
  for (const [key, { signature, url }] of Object.entries(updater.platforms)) {
    assert.equal(signature, committedPlatforms[key].signature);
    assert.equal(
      new URL(url).pathname.split("/").at(-1),
      new URL(committedPlatforms[key].url).pathname.split("/").at(-1),
    );
  }

  if (windows === "dual architecture") {
    const rejectedSignatures = path.join(work, "rejected-signatures");
    await assertWindowsSignatureMismatches(fixture, artifactsDir, async (error) => {
      await assert.rejects(recover(rejectedSignatures), error);
      await assert.rejects(fs.access(rejectedSignatures), { code: "ENOENT" });
    });
  }
  await fs.appendFile(path.join(committed, "install.ps1"), "\n");
  const rejected = path.join(work, "rejected");
  await assert.rejects(recover(rejected), /Committed install.ps1 differs/u);
  await assert.rejects(fs.access(rejected), { code: "ENOENT" });
}

for (const windows of ["x64-only", "dual architecture"]) {
  test(`clean tap recovery preserves ${windows} releases and rejects changed committed bytes`, (t) =>
    assertTapRecovery(t, windows));
}

test(
  "the legacy workflow writes all four Linux sidecars with their original bytes",
  {
    skip: process.platform === "win32",
  },
  async () => {
    const workspace = await fs.mkdtemp(path.join(root, "legacy-workflow-"));
    const shim = path.join(workspace, "bin");
    const capture = path.join(workspace, "writes.jsonl");
    const npxRecorder = path.join(workspace, "fake-npx.cjs");
    const workflow = await fs.readFile(
      new URL("../../.github/workflows/release-desktop.yml", import.meta.url),
      "utf8",
    );
    const step = workflow.match(
      /      - name: Upload Desktop Artifacts & Manifests to Cloudflare R2\n([\s\S]+?)(?=\n      - name:)/u,
    )?.[1];
    const block = step
      ?.split("        run: |\n")[1]
      ?.split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    assert.ok(block, "Legacy R2 workflow commands are available");
    await fs.mkdir(shim);
    await fs.cp(stableFixture.artifactsDir, path.join(workspace, "release-artifacts"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(shim, "npx"),
      '#!/bin/sh\nexec "$TEST_NODE" "$TEST_NPX_RECORDER" "$@"\n',
      { mode: 0o755 },
    );
    await fs.writeFile(
      npxRecorder,
      `
    const assert = require("node:assert/strict");
    const { appendFileSync, readFileSync } = require("node:fs");
    const args = process.argv.slice(2);
    assert.deepEqual(args.slice(0, 4), ["wrangler", "r2", "object", "put"]);
    const payload = readFileSync(args[args.indexOf("--file") + 1]).toString("base64");
    appendFileSync(process.env.TEST_CAPTURE, JSON.stringify({ key: args[4], payload }) + "\\n");
  `,
    );
    await fs.writeFile(
      path.join(shim, "node"),
      `#!/bin/sh
case "$1" in
  scripts/release/write-r2-updater-manifest.mjs) exec "$TEST_NODE" "$TEST_SOURCE/$1" ;;
  scripts/release/update-r2-version-manifest.mjs|scripts/release/sync-r2-releases-manifest.mjs|scripts/release/purge-download-cache.mjs) exit 0 ;;
  *) exit 78 ;;
esac
`,
      { mode: 0o755 },
    );
    const exec = promisify(execFile);
    const runLegacy = () =>
      exec("/bin/bash", ["-e", "-o", "pipefail", "-c", block], {
        cwd: workspace,
        env: {
          PATH: `${shim}${path.delimiter}${process.env.PATH}`,
          TEST_NODE: process.execPath,
          TEST_SOURCE: fileURLToPath(new URL("../../", import.meta.url)),
          TEST_NPX_RECORDER: npxRecorder,
          TEST_CAPTURE: capture,
          CLOUDFLARE_API_TOKEN: "synthetic",
          CLOUDFLARE_ACCOUNT_ID: "synthetic",
          R2_BUCKET_NAME: "mock-bucket",
          RELEASE_VERSION: version,
          RELEASE_NOTES: "Synthetic release notes",
          IS_PRERELEASE: "false",
          REQUIRED_UPDATER_PLATFORMS:
            "darwin-aarch64,windows-x86_64,linux-x86_64-appimage,linux-x86_64-deb",
        },
      });

    await runLegacy();
    const writes = (await fs.readFile(capture, "utf8")).trim().split("\n").map(JSON.parse);
    const signatures = writes.filter(({ key }) => /\.(?:AppImage|deb)\.sig$/u.test(key));
    const linux = Object.keys(stableFixture.pathByName).filter((name) =>
      /\.(?:AppImage|deb)$/u.test(name),
    );
    assert.equal(signatures.length, 4);
    for (const name of linux) {
      const signature = signatures.find(
        ({ key }) => key === `mock-bucket/inkpoint/desktop/${version}/${name}.sig`,
      );
      const bytes = await fs.readFile(`${stableFixture.pathByName[name]}.sig`);
      assert.deepEqual(Buffer.from(signature.payload, "base64"), bytes);
    }

    const missingFile = path.relative(
      stableFixture.artifactsDir,
      stableFixture.pathByName[linux[0]],
    );
    await fs.rm(path.join(workspace, "release-artifacts", `${missingFile}.sig`));
    await fs.writeFile(capture, "");
    await assert.rejects(runLegacy(), /Missing updater signature/u);
    assert.equal(await fs.readFile(capture, "utf8"), "");
  },
);
