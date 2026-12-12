import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const releaseDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Cache layout of tauri-bundler 2.9.4, which is what `@tauri-apps/cli` 2.11.4
 * bundles. The bundler downloads these only when the cache file is missing,
 * then runs `dd` on the linuxdeploy AppImage (ELF bytes 8–10). A newer CLI
 * that changes LINUXDEPLOY_COMMIT_HASH or the cache filename will skip this
 * wrapper; `validate-appimage.mjs` still rejects a bundled libwayland-client.so.0.
 */
export const TAURI_BUNDLER_LINUXDEPLOY_RELEASE = "linuxdeploy";
export const LINUXDEPLOY_DOWNLOAD_ROOT =
  "https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy";
export const GTK_PLUGIN_URL =
  "https://raw.githubusercontent.com/tauri-apps/linuxdeploy-plugin-gtk/master/linuxdeploy-plugin-gtk.sh";
export const WRAPPER_MARKER = "INKPOINT_LINUXDEPLOY_WRAPPER";
export const EXCLUDED_LIBRARY = "libwayland-client.so.0";
export const HOOK_FILENAME = "inkpoint-linuxdeploy-hook.so";
export const WRAPPER_SOURCE = path.join(releaseDir, "linuxdeploy-wrapper.c");
export const HOOK_SOURCE = path.join(releaseDir, "linuxdeploy-exec-hook.c");

export const AMD64_UPDATE_INFORMATION =
  "gh-releases-zsync|wmasfoe|md-editor|latest|Inkpoint_*_amd64.AppImage.zsync";
export const AARCH64_UPDATE_INFORMATION =
  "gh-releases-zsync|wmasfoe|md-editor|latest|Inkpoint_*_aarch64.AppImage.zsync";

const GTK_PLUGIN_ORIGINAL_LINE =
  'env LINUXDEPLOY_PLUGIN_MODE=1 "$LINUXDEPLOY" --appdir="$APPDIR" "${LIBRARIES[@]}"';
const GTK_PLUGIN_PATCHED_LINE = `${GTK_PLUGIN_ORIGINAL_LINE} --exclude-library ${EXCLUDED_LIBRARY}`;

/** GNU coreutils installs every applet as `<prefix><applet>` beside `gnucp`. */
export const GNU_COREUTILS_PREFIX = "gnu";
const APPLET_NAME = /^[A-Za-z0-9[.]+$/u;
const UUTILS_MARKER = /uutils/iu;

function defaultCacheDir() {
  if (process.env.XDG_CACHE_HOME) return path.join(process.env.XDG_CACHE_HOME, "tauri");
  return path.join(os.homedir(), ".cache", "tauri");
}

function curlDownload(url, destination) {
  execFileSync("curl", ["-fsSL", "--retry", "3", "-o", destination, url], {
    stdio: ["ignore", "ignore", "pipe"],
  });
}

function fileContains(filePath, needle) {
  return fs.readFileSync(filePath).includes(Buffer.from(needle));
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const descriptor = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest("hex");
}

/**
 * Arch token used in `linuxdeploy-<arch>.AppImage`. Tauri maps the Rust target
 * triple's first component, except `i686` which the upstream asset calls `i386`.
 */
export function linuxdeployArch(nodeArch = process.arch) {
  if (nodeArch === "x64" || nodeArch === "x86_64") return "x86_64";
  if (nodeArch === "arm64" || nodeArch === "aarch64") return "aarch64";
  if (nodeArch === "ia32" || nodeArch === "i686") return "i386";
  if (nodeArch === "arm" || nodeArch === "armhf") return "armhf";
  throw new Error(`No linuxdeploy build for architecture ${nodeArch}.`);
}

export function linuxdeployCacheName(arch = linuxdeployArch()) {
  return `linuxdeploy-${arch}.AppImage`;
}

/**
 * linuxdeploy resolves sidecar dependencies such as libllama.so through
 * LD_LIBRARY_PATH. CI sets that variable to the binaries directory; a developer
 * shell may already point it somewhere else, so the sidecar directory is
 * prepended unless it is already present.
 */
export function prependLibraryDirectory(existing, directory) {
  const entries = (existing ?? "").split(path.delimiter).filter(Boolean);
  if (entries.includes(directory)) return entries.join(path.delimiter);
  return [directory, ...entries].join(path.delimiter);
}

export function updateInformationForArch(arch = linuxdeployArch()) {
  if (arch === "x86_64") return AMD64_UPDATE_INFORMATION;
  if (arch === "aarch64") return AARCH64_UPDATE_INFORMATION;
  throw new Error(`No AppImage update information for linuxdeploy arch ${arch}.`);
}

export function normalizeUpdateInformation(raw) {
  return String(raw).replaceAll("\0", "").trim();
}

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const UPD_INFO_SECTION = ".upd_info";

function readExact(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const bytesRead = fs.readSync(fd, buffer, 0, length, position);
  if (bytesRead !== length) {
    throw new Error(`Short ELF read at offset ${position}: expected ${length}, got ${bytesRead}.`);
  }
  return buffer;
}

function parseElf64SectionHeader(buffer) {
  return {
    name: buffer.readUInt32LE(0),
    offset: Number(buffer.readBigUInt64LE(24)),
    size: Number(buffer.readBigUInt64LE(32)),
    link: buffer.readUInt32LE(40),
  };
}

/**
 * Bytes appimagetool stores for `appimagetool -u`. Returns null when the file
 * is not an ELF (synthetic test runtimes). Throws when a real AppImage ELF has
 * no `.upd_info` section.
 *
 * Do not exec `--appimage-updateinformation`. release-desktop.yml and this
 * build set APPIMAGE_EXTRACT_AND_RUN=1, and that runtime path forwards the
 * flag to the payload. The desktop app then starts and dies in GTK init,
 * which is not evidence that the section is missing.
 */
export function readAppImageUpdateInformation(imagePath) {
  const fd = fs.openSync(imagePath, "r");
  try {
    const ident = readExact(fd, 0, 16);
    if (!ident.subarray(0, 4).equals(ELF_MAGIC)) return null;
    if (ident[4] !== 2 || ident[5] !== 1) {
      throw new Error(`${imagePath} is an ELF AppImage but not 64-bit little-endian.`);
    }

    const header = readExact(fd, 0, 64);
    const sectionOffset = Number(header.readBigUInt64LE(40));
    const sectionEntrySize = header.readUInt16LE(58);
    let sectionCount = header.readUInt16LE(60);
    let stringIndex = header.readUInt16LE(62);
    if (sectionEntrySize < 64 || sectionOffset <= 0) {
      throw new Error(`${imagePath} has no ELF section headers.`);
    }

    const sectionAt = (index) =>
      parseElf64SectionHeader(readExact(fd, sectionOffset + index * sectionEntrySize, 64));

    // shnum/shstrndx of 0 or 0xffff means the real value is in section header 0.
    if (sectionCount === 0 || stringIndex === 0xffff) {
      const first = sectionAt(0);
      if (sectionCount === 0) sectionCount = first.size;
      if (stringIndex === 0xffff) stringIndex = first.link;
    }
    if (sectionCount <= 0 || stringIndex >= sectionCount) {
      throw new Error(`${imagePath} has an unusable ELF section header table.`);
    }

    const stringHeader = sectionAt(stringIndex);
    if (stringHeader.size <= 0 || stringHeader.size > 1024 * 1024) {
      throw new Error(`${imagePath} has an unusable ELF section name table.`);
    }
    const names = readExact(fd, stringHeader.offset, stringHeader.size);

    for (let index = 0; index < sectionCount; index += 1) {
      const section = sectionAt(index);
      const nameEnd = names.indexOf(0, section.name);
      const name = names.toString("utf8", section.name, nameEnd === -1 ? names.length : nameEnd);
      if (name !== UPD_INFO_SECTION) continue;
      if (section.size <= 0 || section.size > 64 * 1024) {
        throw new Error(`${imagePath} has an empty or oversized ${UPD_INFO_SECTION} section.`);
      }
      const raw = readExact(fd, section.offset, section.size).toString("utf8");
      const updateInformation = normalizeUpdateInformation(raw);
      if (!updateInformation) {
        throw new Error(`${imagePath} has an empty ${UPD_INFO_SECTION} section.`);
      }
      return updateInformation;
    }

    throw new Error(`${imagePath} has no ${UPD_INFO_SECTION} section.`);
  } finally {
    fs.closeSync(fd);
  }
}

/** Text header of an appimagetool `.zsync`. The body after the blank line is binary. */
export function readZsyncFilename(zsyncPath) {
  if (!fs.existsSync(zsyncPath) || fs.statSync(zsyncPath).size === 0) {
    throw new Error(`AppImage zsync is missing: ${zsyncPath}`);
  }
  const head = Buffer.alloc(1024);
  const fd = fs.openSync(zsyncPath, "r");
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const match = head
    .subarray(0, bytesRead)
    .toString("utf8")
    .match(/^Filename:\s*(.+)$/mu);
  if (!match) {
    throw new Error(`AppImage zsync has no Filename header: ${zsyncPath}`);
  }
  return match[1].trim();
}

export function expectedUpdateInformation(appImageName) {
  if (appImageName.includes("_aarch64.") || appImageName.includes("_arm64.")) {
    return AARCH64_UPDATE_INFORMATION;
  }
  if (appImageName.includes("_amd64.") || appImageName.includes("_x86_64.")) {
    return AMD64_UPDATE_INFORMATION;
  }
  return null;
}

/**
 * The GTK plugin copies Gdk/GObject/Pango by re-invoking linuxdeploy. That
 * invocation is separate from the outer `--exclude-library` and will bundle
 * libwayland-client.so.0 unless the flag is on this line too.
 */
export function patchGtkPluginScript(source) {
  if (source.includes(GTK_PLUGIN_PATCHED_LINE)) return source;
  if (!source.includes(GTK_PLUGIN_ORIGINAL_LINE)) {
    throw new Error(
      "linuxdeploy-plugin-gtk.sh no longer contains the library deploy invocation this build patches. Refusing to bundle libwayland-client.so.0.",
    );
  }
  return source.replace(
    GTK_PLUGIN_ORIGINAL_LINE,
    `# Inkpoint: libwayland-client.so.0 must come from the host (AppImage excludelist).\n${GTK_PLUGIN_PATCHED_LINE}`,
  );
}

export function isUutilsCoreutils(versionOutput) {
  return UUTILS_MARKER.test(String(versionOutput ?? ""));
}

/** Absolute path of the first executable named `name` on `pathEnv`, or null. */
export function findExecutableOnPath(name, pathEnv = process.env.PATH) {
  for (const directory of String(pathEnv ?? "").split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * `cp (GNU coreutils) 9.10` etc. The version banner is the only portable way to
 * tell a GNU applet apart from an unrelated binary that merely sits in the same
 * directory under a `gnu` name (gnuplot, gnugo, gnuchess, …).
 */
const GNU_COREUTILS_BANNER = /GNU coreutils/iu;

function reportsGnuCoreutils(executable) {
  const result = spawnSync(executable, ["--version"], { encoding: "utf8" });
  return GNU_COREUTILS_BANNER.test(`${result.stdout ?? ""}${result.stderr ?? ""}`);
}

/** Applets published as `<prefix><applet>` inside `gnuBinDir`, confirmed by their version banner. */
export function gnuCoreutilsApplets(
  gnuBinDir,
  { prefix = GNU_COREUTILS_PREFIX, probe = reportsGnuCoreutils } = {},
) {
  return fs
    .readdirSync(gnuBinDir)
    .filter((name) => name.length > prefix.length && name.startsWith(prefix))
    .filter((name) => APPLET_NAME.test(name.slice(prefix.length)))
    .filter((name) => {
      const candidate = path.join(gnuBinDir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
      } catch {
        return false;
      }
      return probe(candidate);
    })
    .map((name) => ({ applet: name.slice(prefix.length), target: path.join(gnuBinDir, name) }))
    .toSorted((left, right) => left.applet.localeCompare(right.applet));
}

/**
 * Symlinks every GNU coreutils applet into `shimDir` under its plain name, so
 * prepending `shimDir` to PATH gives bundling scripts GNU `cp`, `mkdir`, …
 * The directory is rebuilt from scratch: a stale link left by an older GNU
 * coreutils that no longer ships an applet would otherwise sit on PATH and
 * swallow that command name (execvp stops at a dangling link).
 * Returns the linked applet names.
 */
export function writeGnuCoreutilsShim(gnuBinDir, shimDir, { probe } = {}) {
  const applets = gnuCoreutilsApplets(gnuBinDir, { probe });
  if (applets.length === 0) {
    throw new Error(
      `No GNU coreutils applets found in ${gnuBinDir} (expected gnucp, gnumkdir, …).`,
    );
  }

  // Only ever `~/.cache/md-editor/gnu-coreutils-shim`, owned by this build step.
  fs.rmSync(shimDir, { recursive: true, force: true });
  fs.mkdirSync(shimDir, { recursive: true, mode: 0o755 });
  for (const { applet, target } of applets) {
    fs.symlinkSync(target, path.join(shimDir, applet));
  }
  return applets.map(({ applet }) => applet);
}

function defaultCoreutilsShimDir() {
  const cacheRoot = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cacheRoot, "md-editor", "gnu-coreutils-shim");
}

/**
 * Ubuntu 25.10+ ships uutils coreutils as `/usr/bin/cp`. That implementation
 * drops the destination prefix when `--parents` copies an absolute directory,
 * so linuxdeploy-plugin-gtk's `copy_tree` copies /usr/share/glib-2.0/schemas
 * onto itself and the AppImage build aborts with "are the same file".
 * GNU coreutils stays installed beside it under a `gnu` prefix (gnucp,
 * gnumkdir, …), so a PATH shim mapping the plain applet names back to the GNU
 * binaries keeps third-party bundling scripts on the semantics they assume.
 * Returns null when the host already ships GNU coreutils.
 */
export function prepareGnuCoreutilsShim({
  pathEnv = process.env.PATH,
  shimDir = defaultCoreutilsShimDir(),
  platform = process.platform,
  readVersion = (executable) =>
    spawnSync(executable, ["--version"], { encoding: "utf8" }).stdout ?? "",
  probe = reportsGnuCoreutils,
} = {}) {
  if (platform !== "linux") return null;

  const cpPath = findExecutableOnPath("cp", pathEnv);
  if (!cpPath || !isUutilsCoreutils(readVersion(cpPath))) return null;

  const gnuCp = findExecutableOnPath(`${GNU_COREUTILS_PREFIX}cp`, pathEnv);
  if (!gnuCp) {
    throw new Error(
      `\`cp\` resolves to uutils coreutils (${cpPath}) and its \`--parents\` handling breaks the AppImage GTK plugin, but no GNU coreutils binary (gnucp) was found on PATH. Install GNU coreutils (e.g. \`apt install gnu-coreutils\`).`,
    );
  }

  const applets = writeGnuCoreutilsShim(path.dirname(gnuCp), shimDir, { probe });
  return { shimDir, gnuCp, applets };
}

function compileWithGcc(args) {
  try {
    execFileSync("gcc", args, { stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString() : error.message;
    throw new Error(
      `gcc is required to prepare the linuxdeploy exclude wrapper (${stderr.trim()}).`,
      { cause: error },
    );
  }
}

/**
 * Installs the ELF wrapper at the path Tauri executes, keeps the upstream
 * AppImage beside it as `*.real`, and patches the cached GTK plugin script.
 * Safe to run on every build: Tauri will not re-download files that exist.
 */
export function prepareLinuxDeployTools({
  cacheDir = defaultCacheDir(),
  arch = linuxdeployArch(),
  platform = process.platform,
  download = curlDownload,
  compileWrapper = (output) => {
    compileWithGcc(["-O2", "-o", output, WRAPPER_SOURCE]);
  },
  compileHook = (output) => {
    compileWithGcc(["-shared", "-fPIC", "-O2", "-o", output, HOOK_SOURCE, "-ldl"]);
  },
} = {}) {
  if (platform !== "linux") return null;

  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o755 });
  const cacheName = linuxdeployCacheName(arch);
  const cachePath = path.join(cacheDir, cacheName);
  const realPath = `${cachePath}.real`;
  const downloadUrl = `${LINUXDEPLOY_DOWNLOAD_ROOT}/${cacheName}`;

  if (fs.existsSync(cachePath) && !fileContains(cachePath, WRAPPER_MARKER)) {
    fs.renameSync(cachePath, realPath);
  }
  if (!fs.existsSync(realPath) || fs.statSync(realPath).size === 0) {
    download(downloadUrl, realPath);
  }
  fs.chmodSync(realPath, 0o755);

  compileWrapper(cachePath);
  fs.chmodSync(cachePath, 0o755);
  if (!fileContains(cachePath, WRAPPER_MARKER)) {
    throw new Error(`linuxdeploy wrapper ${cachePath} is missing ${WRAPPER_MARKER}.`);
  }

  const hookPath = path.join(cacheDir, HOOK_FILENAME);
  compileHook(hookPath);
  fs.chmodSync(hookPath, 0o755);

  const gtkPluginPath = path.join(cacheDir, "linuxdeploy-plugin-gtk.sh");
  if (!fs.existsSync(gtkPluginPath) || fs.statSync(gtkPluginPath).size === 0) {
    download(GTK_PLUGIN_URL, gtkPluginPath);
  }
  const patched = patchGtkPluginScript(fs.readFileSync(gtkPluginPath, "utf8"));
  fs.writeFileSync(gtkPluginPath, patched);
  fs.chmodSync(gtkPluginPath, 0o755);

  return { cachePath, realPath, hookPath, gtkPluginPath, downloadUrl };
}

/**
 * appimagetool writes a sibling `.zsync` when update info is embedded. This
 * only fills the gap: `zsyncmake` reads the AppImage and must not rewrite it,
 * because a release build's minisign `.sig` already covers those bytes.
 */
export function ensureAppImageZsyncFiles(bundleDir, extraSearchDirs = []) {
  const images = fs.readdirSync(bundleDir).filter((name) => name.endsWith(".AppImage"));
  for (const name of images) {
    const imagePath = path.join(bundleDir, name);
    const zsyncPath = `${imagePath}.zsync`;
    if (fs.existsSync(zsyncPath) && fs.statSync(zsyncPath).size > 0) {
      console.log(`AppImage zsync: ${zsyncPath}`);
      continue;
    }

    for (const dir of extraSearchDirs) {
      const stray = path.join(dir, `${name}.zsync`);
      if (!fs.existsSync(stray) || fs.statSync(stray).size === 0) continue;
      fs.renameSync(stray, zsyncPath);
      break;
    }
    if (fs.existsSync(zsyncPath) && fs.statSync(zsyncPath).size > 0) continue;

    const digestBefore = sha256File(imagePath);
    execFileSync("zsyncmake", ["-o", zsyncPath, imagePath], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    const digestAfter = sha256File(imagePath);
    if (digestBefore !== digestAfter) {
      throw new Error(`zsyncmake modified ${imagePath}; refusing to ship a rewritten AppImage.`);
    }
    console.log(`AppImage zsync: ${zsyncPath}`);
  }
}
