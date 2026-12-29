import { dirname, normalizePath } from "@md-editor/file-system";

export type WorkspacePathStyle = "posix" | "windows";

export function desktopPathStyle(): WorkspacePathStyle {
  return typeof navigator !== "undefined" && /^Win/iu.test(navigator.platform)
    ? "windows"
    : "posix";
}

/** Normalize separators and namespace on Windows, preserving file name case. */
export function workspacePathIdentity(path: string, style: WorkspacePathStyle): string {
  return style === "windows" ? normalizePath(path) : path;
}

export function workspacePathContains(
  path: string,
  root: string,
  style: WorkspacePathStyle,
): boolean {
  if (style === "posix") {
    // Backslashes can occur anywhere in an actual POSIX component.
    if (!root.startsWith("/") || path.split("/").some((part) => part === "." || part === "..")) {
      return false;
    }
    return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
  }
  // This is a lexical prefilter only. The native reader checks the actual opened handle.
  const parent = workspacePathIdentity(root, style).toLowerCase();
  const child = workspacePathIdentity(path, style).toLowerCase();
  return (
    !!parent && (child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`))
  );
}

export function workspacePathParent(path: string, style: WorkspacePathStyle): string {
  if (style === "windows") return dirname(path);
  const lastSlash = path.lastIndexOf("/");
  return lastSlash === 0 ? "/" : lastSlash < 0 ? "." : path.slice(0, lastSlash);
}
