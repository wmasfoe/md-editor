import fs from "node:fs";
import path from "node:path";

const targets = {
  x64: { triple: "x86_64-pc-windows-msvc", machine: 0x8664 },
  arm64: { triple: "aarch64-pc-windows-msvc", machine: 0xaa64 },
};
const tauriDir = "apps/desktop/src-tauri";

function installerName(config, arch) {
  return `${config.productName}_${config.version}_${arch}-setup.exe`;
}

function formatMachine(value) {
  return `0x${value.toString(16).padStart(4, "0").toUpperCase()}`;
}

function assertAppMachine(file, expectedMachine) {
  const fd = fs.openSync(file, "r");
  try {
    // Read only the DOS header and the PE signature plus COFF Machine field.
    const dos = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    if (fs.readSync(fd, dos) !== dos.length || dos.readUInt16LE() !== 0x5a4d) {
      throw new Error(`Invalid DOS header in ${file}`);
    }
    const offset = dos.readUInt32LE(0x3c);
    if (
      offset < dos.length ||
      fs.readSync(fd, pe, 0, pe.length, offset) !== pe.length ||
      pe.readUInt32LE() !== 0x00004550
    ) {
      throw new Error(`Invalid PE header in ${file}`);
    }
    const machine = pe.readUInt16LE(4);
    if (machine !== expectedMachine) {
      throw new Error(
        `${file}: PE Machine is ${formatMachine(machine)}, expected ${formatMachine(expectedMachine)}`,
      );
    }
    console.log(`${file}: PE Machine = ${formatMachine(machine)}`);
  } finally {
    fs.closeSync(fd);
  }
}

function assertNonemptyFile(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size === 0) {
    throw new Error(`Missing or empty Windows artifact: ${file}`);
  }
}

function assertSignature(file) {
  assertNonemptyFile(file);
  if (!fs.readFileSync(file, "utf8").trim()) {
    throw new Error(`Missing or empty Windows signature: ${file}`);
  }
}

function checkBuild(config, arch, signed) {
  if (!Object.hasOwn(targets, arch)) throw new Error(`Unsupported Windows architecture: ${arch}`);
  const { triple, machine } = targets[arch];
  const output = `${tauriDir}/target/${triple}/release`;
  const installer = `${output}/bundle/nsis/${installerName(config, arch)}`;

  // The NSIS bootstrapper itself is x86 even when the packaged application is ARM64.
  assertAppMachine(`${output}/md-editor.exe`, machine);
  assertNonemptyFile(installer);
  if (signed) assertSignature(`${installer}.sig`);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `bundle=${output}/bundle\ninstaller=${installer}\nsignature=${signed ? `${installer}.sig` : ""}\n`,
    );
  }
}

function checkRelease(config, directory) {
  const entries = fs.readdirSync(directory, { recursive: true, withFileTypes: true });
  for (const arch of Object.keys(targets)) {
    const name = installerName(config, arch);
    const installers = entries.filter((entry) => entry.name === name);
    const signatures = entries.filter((entry) => entry.name === `${name}.sig`);
    if (installers.length !== 1 || signatures.length !== 1) {
      throw new Error(`Expected exactly one ${name} and ${name}.sig in ${directory}`);
    }
    const installer = path.join(installers[0].parentPath, name);
    assertNonemptyFile(installer);
    assertSignature(`${installer}.sig`);
    console.log(`Found signed Windows installer: ${installer}`);
  }
}

const [mode, value, signing, ...extra] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(`${tauriDir}/tauri.conf.json`, "utf8"));
if (mode === "build" && ["signed", "unsigned"].includes(signing) && extra.length === 0) {
  checkBuild(config, value, signing === "signed");
} else if (mode === "release" && value && signing === undefined) {
  checkRelease(config, value);
} else {
  throw new Error(
    "Usage: validate-windows-bundle.mjs build <x64|arm64> <signed|unsigned> | release <artifacts-dir>",
  );
}
