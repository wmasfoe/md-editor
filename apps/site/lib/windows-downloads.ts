import { ARTIFACT_NAME_PREFIX, buildVersionApiUrl } from "./site-links";

type WindowsArch = "x64" | "arm64";
type WindowsReleaseAsset = { version: string; fileName: string };
export type WindowsReleaseDownloads = Partial<Record<WindowsArch, WindowsReleaseAsset>>;

export function parseWindowsReleaseDownloads(manifest: unknown): WindowsReleaseDownloads | null {
  const data = manifest as {
    app?: unknown;
    desktop?: {
      version?: unknown;
      assets?: Partial<Record<`windows_${WindowsArch}`, Partial<WindowsReleaseAsset>>>;
    };
  } | null;
  const { version, assets } = data?.desktop ?? {};
  if (
    data?.app !== "inkpoint" ||
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/.test(version) ||
    !assets ||
    typeof assets !== "object" ||
    Array.isArray(assets)
  )
    return null;

  const downloads: WindowsReleaseDownloads = {};
  for (const arch of ["x64", "arm64"] as const) {
    const asset = assets[`windows_${arch}`];
    const fileName = `${ARTIFACT_NAME_PREFIX}_${version}_${arch}-setup.exe`;
    if (asset?.version === version && asset.fileName === fileName) {
      downloads[arch] = { version, fileName };
    }
  }
  return downloads;
}

export async function fetchWindowsReleaseDownloads(
  domain: string,
  signal: AbortSignal,
): Promise<WindowsReleaseDownloads | null> {
  try {
    const response = await fetch(buildVersionApiUrl("inkpoint", domain), {
      signal,
      redirect: "error",
    });
    return response.ok ? parseWindowsReleaseDownloads(await response.json()) : null;
  } catch {
    // A failed manifest request leaves the established x64 entry available.
    return null;
  }
}
