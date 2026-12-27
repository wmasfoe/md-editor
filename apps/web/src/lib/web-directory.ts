import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";

export interface FileSystemHandleLike {
  readonly kind: "file" | "directory";
  readonly name: string;
  isSameEntry?(other: FileSystemHandleLike): Promise<boolean>;
}

export interface FileSystemWritableFileStreamLike {
  write(data: unknown): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface FileSystemFileHandleLike extends FileSystemHandleLike {
  readonly kind: "file";
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
  move?(newName: string): Promise<void>;
}

export interface FileSystemDirectoryHandleLike extends FileSystemHandleLike {
  readonly kind: "directory";
  queryPermission?(options: { mode: "readwrite" }): Promise<PermissionState>;
  resolve?(handle: FileSystemHandleLike): Promise<string[] | null>;
  entries(): AsyncIterable<[string, FileSystemHandleLike]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemDirectoryHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  move?(newName: string): Promise<void>;
}

const IGNORED_NAMES = new Set([
  ".git",
  ".github",
  "node_modules",
  ".vscode",
  ".idea",
  ".DS_Store",
  "dist",
  "build",
  ".next",
  ".vercel",
  ".turbo",
]);

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdx"]);
const ASSET_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico"]);

function getFileExtension(filename: string): string {
  const dotIndex = filename.lastIndexOf(".");
  return dotIndex >= 0 ? filename.slice(dotIndex).toLowerCase() : "";
}

function getFileKind(filename: string): "markdown" | "asset" | "other" {
  const ext = getFileExtension(filename);
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return "markdown";
  }
  if (ASSET_EXTENSIONS.has(ext)) {
    return "asset";
  }
  return "other";
}

export interface DirectorySnapshot {
  readonly root: FileSystemDirectoryHandleLike;
  readonly folder: MarkdownFolder;
  readonly files: Map<string, FileSystemFileHandleLike>;
  readonly directories: Map<string, FileSystemDirectoryHandleLike>;
  readonly assets: Map<string, File>;
}

// 扫描期间只持有候选数据。即使读取失败或请求过期，也不会修改现有目录或创建需回收的 URL。
export async function scanDirectory(
  root: FileSystemDirectoryHandleLike,
): Promise<DirectorySnapshot> {
  const files = new Map<string, FileSystemFileHandleLike>();
  const directories = new Map<string, FileSystemDirectoryHandleLike>();
  const assets = new Map<string, File>();
  const rootName = root.name;
  const rootPath = `/${rootName}`;
  directories.set(rootPath, root);

  const scanNode = async (
    dirHandle: FileSystemDirectoryHandleLike,
    currentPath: string,
  ): Promise<MarkdownFileTreeNode[]> => {
    const children: MarkdownFileTreeNode[] = [];

    for await (const [name, handle] of dirHandle.entries()) {
      if (IGNORED_NAMES.has(name) || name.startsWith(".")) {
        continue;
      }

      const childPath = `${currentPath}/${name}`;

      if (handle.kind === "directory") {
        const subDirHandle = handle as FileSystemDirectoryHandleLike;
        directories.set(childPath, subDirHandle);
        const subChildren = await scanNode(subDirHandle, childPath);
        children.push({
          name,
          path: childPath,
          kind: "directory",
          children: subChildren,
        });
      } else if (handle.kind === "file") {
        const kind = getFileKind(name);
        if (kind !== "other") {
          const fileHandle = handle as FileSystemFileHandleLike;
          files.set(childPath, fileHandle);
          children.push({
            name,
            path: childPath,
            kind,
          });

          // 如果是静态图片资源，先读取文件，提交目录后再生成 Object URL
          if (kind === "asset") {
            try {
              const file = await fileHandle.getFile();
              assets.set(childPath, file);
            } catch (err) {
              console.warn("Failed to pre-cache asset blob URL:", err);
            }
          }
        }
      }
    }

    // 排序规则：目录在前，文件在后；同级按字母升序排序
    return children.toSorted((a, b) => {
      if (a.kind === "directory" && b.kind !== "directory") {
        return -1;
      }
      if (a.kind !== "directory" && b.kind === "directory") {
        return 1;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
  };

  const treeChildren = await scanNode(root, rootPath);
  const folder: MarkdownFolder = {
    rootPath,
    rootName,
    tree: {
      name: rootName,
      path: rootPath,
      kind: "directory",
      children: treeChildren,
    },
  };

  return { root, folder, files, directories, assets };
}

// 未知不能证明可沿用文档身份，也不能证明两次写入可以并发。
export async function compareEntries(a: FileSystemHandleLike, b: FileSystemHandleLike) {
  if (a === b) return "same";
  try {
    const result = await a.isSameEntry?.(b);
    if (result === true) return "same";
    if (result === false) return "different";
  } catch {
    // 句柄已失效或浏览器无法比较。
  }
  return "unknown";
}

// 对支持原生查找的目录同时检查名称别名（大小写、规范化）；其余适配器按枚举结果定位。
export async function lookupEntry(
  parent: FileSystemDirectoryHandleLike,
  name: string,
): Promise<FileSystemFileHandleLike | FileSystemDirectoryHandleLike | null> {
  if (parent.getFileHandle) {
    try {
      return await parent.getFileHandle(name);
    } catch (error) {
      if (
        !(error instanceof Error || error instanceof DOMException) ||
        !["NotFoundError", "TypeMismatchError"].includes(error.name)
      )
        throw error;
      if (error.name === "TypeMismatchError") return parent.getDirectoryHandle(name);
    }
  }
  for await (const [key, value] of parent.entries())
    if (key === name) return value as FileSystemFileHandleLike | FileSystemDirectoryHandleLike;
  return null;
}
