/**
 * @file local-ai-runtime-tar.mjs
 * @description 运行时归档的跨平台确定性 tar.gz 读写与校验。
 *
 * 设计取舍：不使用系统 `tar`，而是用 Node 内置 zlib 写出固定 ustar 头的归档，
 * 避免 Windows runner 的路径/编码/时间戳差异导致同一内容产出不同字节；
 * 同时严格拒绝目录项、额外文件、符号链接、硬链接与路径穿越，保证发布物可复现、
 * 且 manifest `files` 清单与归档逐字节一致。归档根目录直接放文件，无顶层目录。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  RUNTIME_PLATFORMS,
  assertSafeNonNegativeInteger,
  assertSafeRuntimeFileName,
  compareCodeUnits,
} from "./local-ai-runtime-contract.mjs";

const BLOCK_SIZE = 512;
const HEADER_SIZE = 512;
const MAX_OCTAL_11 = 0o77777777777;
const EXECUTABLE_MODE = 0o755;
const REGULAR_MODE = 0o644;

export function sha256Buffer(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function sha256File(filePath) {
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

function writeAscii(buffer, offset, length, value) {
  const encoded = Buffer.from(value, "ascii");
  if (encoded.length > length) {
    throw new Error(`Value too long for tar header field: ${value}`);
  }
  encoded.copy(buffer, offset);
}

function writeOctal(buffer, offset, length, value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${label} for tar header: ${value}`);
  }
  const digits = value.toString(8);
  if (digits.length > length - 1) {
    throw new Error(`${label} does not fit in ${length}-byte octal tar field: ${value}`);
  }
  writeAscii(buffer, offset, length, `${digits.padStart(length - 1, "0")}\0`);
}

function buildTarHeader({ name, sizeBytes, mode }) {
  if (sizeBytes > MAX_OCTAL_11) {
    throw new Error(`File too large for ustar archive: ${name} (${sizeBytes} bytes)`);
  }
  const header = Buffer.alloc(HEADER_SIZE, 0);
  writeAscii(header, 0, 100, name);
  writeOctal(header, 100, 8, mode, "mode");
  writeOctal(header, 108, 8, 0, "uid");
  writeOctal(header, 116, 8, 0, "gid");
  writeOctal(header, 124, 12, sizeBytes, "size");
  writeOctal(header, 136, 12, 0, "mtime");
  // 校验和字段先填 8 个空格，计算完整个 header 后再写入。
  header.fill(0x20, 148, 156);
  // typeflag '0' = 普通文件；不写目录/链接项。
  header[156] = 0x30;
  writeAscii(header, 257, 6, "ustar\0");
  writeAscii(header, 263, 2, "00");
  writeOctal(header, 329, 8, 0, "devmajor");
  writeOctal(header, 337, 8, 0, "devminor");

  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, "0");
  if (checksumText.length > 6) {
    throw new Error(`Tar checksum overflow: ${checksum}`);
  }
  writeAscii(header, 148, 8, `${checksumText}\0 `);
  return header;
}

/**
 * 生成确定性 tar 字节流：条目按路径字节序排序，mtime/uid/gid 固定为 0，
 * 仅普通文件、根目录扁平路径，executable 条目 mode=0755，其余 0644。
 */
export function buildDeterministicTar(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("Runtime archive must contain at least one file");
  }
  const seen = new Set();
  const sorted = entries
    .map((entry) => {
      const name = assertSafeRuntimeFileName(entry.path);
      if (seen.has(name)) {
        throw new Error(`Duplicate runtime archive entry: ${name}`);
      }
      seen.add(name);
      if (!Buffer.isBuffer(entry.data)) {
        throw new Error(`Entry data must be a Buffer: ${name}`);
      }
      return {
        name,
        data: entry.data,
        mode: entry.executable === true ? EXECUTABLE_MODE : REGULAR_MODE,
      };
    })
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));

  const chunks = [];
  for (const entry of sorted) {
    chunks.push(
      buildTarHeader({ name: entry.name, sizeBytes: entry.data.length, mode: entry.mode }),
    );
    chunks.push(entry.data);
    const remainder = entry.data.length % BLOCK_SIZE;
    if (remainder !== 0) {
      chunks.push(Buffer.alloc(BLOCK_SIZE - remainder, 0));
    }
  }
  // 两个全零块标记归档结束。
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  return Buffer.concat(chunks);
}

/** gzip 包装使用 Node 内置 zlib（header mtime 固定为 0，输出可复现）。 */
export function gzipDeterministic(tarBuffer) {
  return zlib.gzipSync(tarBuffer, { level: 9 });
}

function readCString(buffer, offset, length, label) {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  const bytes = end === -1 ? slice : slice.subarray(0, end);
  const value = bytes.toString("utf8");
  if (value.includes("\0")) {
    throw new Error(`Invalid NUL in tar ${label}`);
  }
  return value;
}

function parseOctalField(buffer, offset, length, label) {
  const raw = buffer
    .subarray(offset, offset + length)
    .toString("ascii")
    .replaceAll("\0", "")
    .trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid octal tar field ${label}: ${JSON.stringify(raw)}`);
  }
  return Number.parseInt(raw, 8);
}

function verifyChecksum(header) {
  const expected = parseOctalField(header, 148, 8, "checksum");
  let sum = 0;
  for (let index = 0; index < header.length; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (sum !== expected) {
    throw new Error(`Tar header checksum mismatch: expected ${expected}, computed ${sum}`);
  }
}

/**
 * 解析本模块生成的确定性 tar.gz（也用于发布前校验下载/落盘的归档）。
 * 严格拒绝目录项、符号链接、硬链接、非根路径、重复条目与尾随垃圾数据。
 */
export function parseDeterministicTarGz(archiveBuffer) {
  if (!Buffer.isBuffer(archiveBuffer)) {
    throw new Error("Archive payload must be a Buffer");
  }
  const tar = zlib.gunzipSync(archiveBuffer);
  if (tar.length === 0 || tar.length % BLOCK_SIZE !== 0) {
    throw new Error("Runtime archive tar stream is not block aligned");
  }
  const entries = [];
  const seen = new Set();
  let offset = 0;
  let ended = false;

  while (offset < tar.length) {
    const header = tar.subarray(offset, offset + HEADER_SIZE);
    if (header.length !== HEADER_SIZE) {
      throw new Error("Truncated tar header");
    }
    if (header.every((byte) => byte === 0)) {
      // 结束标记必须是全零块，且剩余部分也全是零（允许标准的两块结束标记）。
      const remaining = tar.subarray(offset);
      if (remaining.length < BLOCK_SIZE * 2 || !remaining.every((byte) => byte === 0)) {
        throw new Error("Runtime archive has an invalid tar end marker or trailing data");
      }
      ended = true;
      break;
    }
    verifyChecksum(header);
    const name = assertSafeRuntimeFileName(readCString(header, 0, 100, "name"));
    const prefix = readCString(header, 345, 155, "prefix");
    if (prefix !== "") {
      throw new Error(`Runtime archive entry must not use ustar prefix: ${prefix}`);
    }
    const typeflag = String.fromCharCode(header[156]);
    if (typeflag !== "0") {
      throw new Error(
        `Runtime archive entry ${name} has unsupported typeflag ${JSON.stringify(typeflag)} (only regular files allowed)`,
      );
    }
    const linkname = readCString(header, 157, 100, "linkname");
    if (linkname !== "") {
      throw new Error(`Runtime archive entry ${name} must not be a link`);
    }
    const magic = readCString(header, 257, 6, "magic");
    if (magic !== "ustar") {
      throw new Error(
        `Runtime archive entry ${name} has invalid ustar magic ${JSON.stringify(magic)}`,
      );
    }
    const sizeBytes = assertSafeNonNegativeInteger(
      parseOctalField(header, 124, 12, "size"),
      `${name}.sizeBytes`,
    );
    const mode = parseOctalField(header, 100, 8, "mode");
    if (seen.has(name)) {
      throw new Error(`Duplicate runtime archive entry: ${name}`);
    }
    seen.add(name);

    const dataStart = offset + HEADER_SIZE;
    const dataEnd = dataStart + sizeBytes;
    if (dataEnd > tar.length) {
      throw new Error(`Truncated tar payload for ${name}`);
    }
    const data = Buffer.from(tar.subarray(dataStart, dataEnd));
    const paddedSize = Math.ceil(sizeBytes / BLOCK_SIZE) * BLOCK_SIZE;
    offset = dataStart + paddedSize;
    if (offset > tar.length) {
      throw new Error(`Truncated tar padding for ${name}`);
    }
    entries.push({ path: name, sizeBytes, mode, executable: (mode & 0o111) !== 0, data });
  }

  if (!ended) {
    throw new Error("Runtime archive is missing the tar end marker");
  }
  if (entries.length === 0) {
    throw new Error("Runtime archive contains no files");
  }
  return entries.toSorted((left, right) => compareCodeUnits(left.path, right.path));
}

/**
 * 从目录读取普通文件写出确定性 tar.gz，并返回 manifest 需要的归档元数据与文件清单。
 * 目录内不允许子目录、符号链接或其他非普通文件；`executablePaths` 只能包含目录内文件。
 */
export function writeRuntimeArchive({ filesDir, archivePath, executablePaths = [] }) {
  const executableSet = executablePaths instanceof Set ? executablePaths : new Set(executablePaths);
  const names = fs.readdirSync(filesDir);
  if (names.length === 0) {
    throw new Error(`No runtime files found in ${filesDir}`);
  }
  const entries = [];
  for (const name of names.toSorted(compareCodeUnits)) {
    assertSafeRuntimeFileName(name);
    const filePath = path.join(filesDir, name);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile()) {
      throw new Error(`Runtime archive entry must be a regular file: ${name}`);
    }
    const data = fs.readFileSync(filePath);
    entries.push({ path: name, data, executable: executableSet.has(name) });
  }
  for (const executablePath of executableSet) {
    if (!entries.some((entry) => entry.path === executablePath)) {
      throw new Error(`Executable path does not exist in runtime staging: ${executablePath}`);
    }
  }

  const tarBuffer = buildDeterministicTar(entries);
  const archiveBuffer = gzipDeterministic(tarBuffer);
  fs.writeFileSync(archivePath, archiveBuffer);

  const files = entries.map((entry) => ({
    path: entry.path,
    sizeBytes: entry.data.length,
    sha256: sha256Buffer(entry.data),
    ...(entry.executable === true ? { executable: true } : {}),
  }));

  return {
    archivePath,
    archiveSizeBytes: archiveBuffer.length,
    archiveSha256: sha256Buffer(archiveBuffer),
    files,
  };
}

/**
 * 校验磁盘上的归档与平台 manifest 条目的 archive/size/sha 及 files 逐项一致。
 * 任何缺失、额外条目、内容篡改、权限位不符或非普通文件都会抛错。
 */
export function verifyRuntimeArchiveFile({ archivePath, entry, platformKey }) {
  const archiveBuffer = fs.readFileSync(archivePath);
  if (archiveBuffer.length !== entry.sizeBytes) {
    throw new Error(
      `Runtime archive size mismatch for ${platformKey}: expected ${entry.sizeBytes}, got ${archiveBuffer.length}`,
    );
  }
  const actualSha = sha256Buffer(archiveBuffer);
  if (actualSha !== entry.sha256) {
    throw new Error(
      `Runtime archive sha256 mismatch for ${platformKey}: expected ${entry.sha256}, got ${actualSha}`,
    );
  }
  return verifyRuntimeArchiveBuffer({ archiveBuffer, files: entry.files, platformKey });
}

export function verifyRuntimeArchiveBuffer({ archiveBuffer, files, platformKey }) {
  const serverName = platformKey ? RUNTIME_PLATFORMS[platformKey].serverName : undefined;
  const parsed = parseDeterministicTarGz(archiveBuffer);
  const parsedByPath = new Map(parsed.map((item) => [item.path, item]));
  const expectedByPath = new Map(files.map((item) => [item.path, item]));
  if (parsed.length !== files.length) {
    throw new Error(
      `Runtime archive ${platformKey ?? ""} file count mismatch: archive=${parsed.length}, manifest=${files.length}`,
    );
  }
  for (const expected of files) {
    assertSafeRuntimeFileName(expected.path);
    const actual = parsedByPath.get(expected.path);
    if (!actual) {
      throw new Error(`Runtime archive missing manifest file: ${expected.path}`);
    }
    if (actual.sizeBytes !== expected.sizeBytes) {
      throw new Error(`Runtime file size mismatch for ${expected.path}`);
    }
    const digest = sha256Buffer(actual.data);
    if (digest !== expected.sha256) {
      throw new Error(`Runtime file sha256 mismatch for ${expected.path}`);
    }
    const expectedExecutable = expected.executable === true;
    if (serverName && expected.path === serverName && !expectedExecutable) {
      throw new Error(`Server entry ${serverName} must be marked executable`);
    }
    const expectedMode = expectedExecutable ? EXECUTABLE_MODE : REGULAR_MODE;
    if (actual.mode !== expectedMode) {
      throw new Error(
        `Runtime file mode mismatch for ${expected.path}: expected ${expectedMode.toString(8)}, got ${actual.mode.toString(8)}`,
      );
    }
  }
  for (const actual of parsed) {
    if (!expectedByPath.has(actual.path)) {
      throw new Error(`Runtime archive contains unexpected file: ${actual.path}`);
    }
  }
  return parsed;
}
