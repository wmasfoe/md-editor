import type { MarkdownFileTreeNode } from "@md-editor/file-system";

export function isFileTreeChildName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\]/u.test(name);
}

/** Mirrors Path::extension: a leading dot alone is not an extension, a trailing dot is empty. */
export function fileTreeNameExtension(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : undefined;
}

export function withDefaultMarkdownExtension(name: string): string {
  return fileTreeNameExtension(name) === undefined ? `${name}.md` : name;
}

/** Predict only the suffix policy; the mutation service still validates and applies the name. */
export function fileTreeRenameTargetName(source: MarkdownFileTreeNode, name: string): string {
  if (source.kind === "directory") return name;
  if (source.kind === "markdown") return withDefaultMarkdownExtension(name);
  const extension = fileTreeNameExtension(name);
  if (extension) return name;
  const originalExtension = fileTreeNameExtension(source.name);
  if (!originalExtension) return name;
  const stem = extension === "" ? name.slice(0, -1) : name;
  return `${stem}.${originalExtension}`;
}
