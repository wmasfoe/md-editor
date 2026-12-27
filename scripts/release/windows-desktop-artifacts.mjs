const windowsInstallerPattern =
  /^Inkpoint_\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?_(x64|arm64)-setup\.exe$/u;

export function windowsInstallerName(version, arch) {
  return `Inkpoint_${version}_${arch}-setup.exe`;
}

export function windowsInstallerArch(fileName) {
  return windowsInstallerPattern.exec(fileName)?.[1];
}
