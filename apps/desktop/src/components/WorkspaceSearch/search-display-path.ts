import { relativePathFromRoot } from "@md-editor/file-system";

/** POSIX backslashes are literal filename characters, not separators. */
export function searchRelativePath(root: string, path: string): string {
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/iu.test(root)) return relativePathFromRoot(root, path);
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Show the shortest path suffix that distinguishes each displayed file. */
export function shortestSearchPaths(paths: readonly string[]): ReadonlyMap<string, string> {
  const unique = [...new Set(paths)];
  const suffixes = unique.map((path) => {
    const segments = path.split("/");
    return segments.map((_, index) => segments.slice(index).join("/")).toReversed();
  });
  const counts = new Map<string, number>();
  for (const list of suffixes) {
    for (const suffix of list) counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
  }
  return new Map(
    unique.map((path, index) => [
      path,
      suffixes[index]!.find((suffix) => counts.get(suffix) === 1) ?? path,
    ]),
  );
}
