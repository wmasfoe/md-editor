/**
 * @file file-adapter.ts
 * @module apps/desktop/desktop/file-adapter
 * @description
 * Tauri 桌面端文件系统桥接适配器。
 *
 * 将前端文件树操作、Markdown 打开/读取、图片保存以及文件夹实时监听
 * 映射为底层的 Tauri IPC 命令调用（`invoke(...)`），实现与 Rust 后端 `file_commands` 的协议交互。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  FileServiceAdapter,
  FileTreeMutationResult,
  ImageSaveInput,
  ImageStorageProvider,
  MarkdownDocumentFile,
  MarkdownFolder,
  NativeSaveAdapter,
} from "@md-editor/file-system";
import type { PastedImageFile, DocumentDiskSnapshot } from "../types";

/**
 * 创建用于 Tauri 桌面端的文件系统操作适配器。
 *
 * @returns 符合 `@md-editor/file-system` 契约的 `FileServiceAdapter`
 */
export function createDesktopFileAdapter(): FileServiceAdapter {
  return {
    openMarkdownFile() {
      assertDesktopRuntime();
      return invoke<MarkdownDocumentFile | null>("open_markdown_document");
    },
    openMarkdownFolder() {
      assertDesktopRuntime();
      return invoke<MarkdownFolder | null>("open_markdown_folder");
    },
    readMarkdownFile(path) {
      assertDesktopRuntime();
      return invoke<MarkdownDocumentFile>("open_markdown_document_at_path", { path });
    },
    /**
     * 工作区范围内读取（后台索引专用）：真实路径必须落在 `rootPath` 内，且不授予资产目录。
     *
     * 索引扫描不能用 `readMarkdownFile`：那条路径会顺着符号链接读工作区外的文件，
     * 还会替它打开 asset 目录权限。
     */
    readWorkspaceMarkdownFile(rootPath, path) {
      assertDesktopRuntime();
      return invoke<MarkdownDocumentFile>("read_workspace_markdown_file", { rootPath, path });
    },
    refreshMarkdownFolder(rootPath) {
      assertDesktopRuntime();
      return invoke<MarkdownFolder>("refresh_markdown_folder", { rootPath });
    },
    createMarkdownTreeItem(input) {
      assertDesktopRuntime();
      return invoke<FileTreeMutationResult>("create_markdown_tree_item", {
        rootPath: input.rootPath,
        parentPath: input.parentPath,
        name: input.name,
        kind: input.kind,
      });
    },
    renameMarkdownTreeItem(input) {
      assertDesktopRuntime();
      return invoke<FileTreeMutationResult>("rename_markdown_tree_item", {
        rootPath: input.rootPath,
        path: input.path,
        name: input.name,
      });
    },
    deleteMarkdownTreeItem(input) {
      assertDesktopRuntime();
      return invoke<FileTreeMutationResult>("delete_markdown_tree_item", {
        rootPath: input.rootPath,
        path: input.path,
      });
    },
  };
}

/**
 * 创建用于 Tauri 桌面端的保序原子写盘原生适配器。
 *
 * 将携带了 `NativeSaveOrderingToken` 的任务转发至 Rust 后端的 `save_markdown_document_ordered` 命令。
 */
export function createDesktopNativeSaveAdapter(): NativeSaveAdapter {
  return {
    saveMarkdownJob(job) {
      assertDesktopRuntime();
      return invoke("save_markdown_document_ordered", {
        orderingToken: job.orderingToken,
        markdownLf: job.markdownLf,
        destination: job.destination,
      });
    },
  };
}

/**
 * 保存剪贴板或拖拽的图片二进制字节到本地资产目录。
 *
 * @param input 图片保存上下文与原始字节
 * @returns 包含文件系统绝对路径与 Markdown 相对引用路径的结果对象
 */
export async function savePastedImage(input: ImageSaveInput): Promise<PastedImageFile> {
  assertDesktopRuntime();
  const metadata = {
    documentPath: input.context.documentPath,
    defaultAssetsDir: input.context.defaultAssetsDir,
    preferredName: input.context.preferredName ?? null,
    mimeType: input.mimeType,
  };
  return invoke<PastedImageFile>("save_pasted_image", input.bytes, {
    // Header values are byte-oriented; percent encoding keeps Unicode paths valid.
    headers: { "x-image-metadata": encodeURIComponent(JSON.stringify(metadata)) },
  });
}

/**
 * 创建将图片存储在本地资产目录的提供者。
 */
export function createLocalAssetsImageStorageProvider(): ImageStorageProvider {
  return {
    async save(input) {
      const result = await savePastedImage(input);
      return {
        src: result.markdownPath,
        storageType: "local",
      };
    },
  };
}

/**
 * 检测指定绝对路径在操作系统文件系统中是否存在。
 *
 * @param path 待检查的文件或目录绝对路径
 */
export async function checkPathExists(path: string, workspaceRoot?: string): Promise<boolean> {
  if (!isTauri()) {
    return workspaceRoot === undefined;
  }
  return invoke<boolean>("check_path_exists", { path, workspaceRoot });
}

/** 比较用户选择的文档路径，识别原生文件系统上的符号链接和大小写别名。 */
export function areDocumentPathsEquivalent(left: string, right: string): Promise<boolean> {
  if (!isTauri()) return Promise.resolve(false);
  return invoke<boolean>("are_document_paths_equivalent", { left, right });
}

/**
 * 启动对目标文件夹的底层文件系统变更监听（由 notify crate 支持）。
 *
 * @param path 目标工作空间根目录绝对路径
 */
export async function watchFolder(path: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke("watch_folder", { path });
  } catch (error) {
    console.warn("Failed to watch folder:", path, error);
  }
}

/**
 * 停止对当前监听文件夹的后台监控进程。
 */
export async function unwatchFolder(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke("unwatch_folder");
  } catch (error) {
    console.warn("Failed to unwatch folder:", error);
  }
}

/**
 * 读取目标路径的磁盘内容与内容版本令牌。
 *
 * 返回 `null` 表示文件确实不存在（原生层已跨过原子替换的瞬时缺失窗口）。
 * 外部变更跟随与保存保护都只信任这条读取路径，不从监听事件里推断内容。
 */
export async function readDocumentDiskSnapshot(path: string): Promise<DocumentDiskSnapshot | null> {
  assertDesktopRuntime();
  return invoke<DocumentDiskSnapshot | null>("read_markdown_document_version", { path });
}

/**
 * 监听当前打开文档的磁盘变更（独立文档与工作区文件同一机制）。
 */
export async function watchDocument(path: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke("watch_markdown_document", { path });
  } catch (error) {
    console.debug("Failed to watch document:", path, error);
  }
}

/**
 * 停止监听当前文档。
 */
export async function unwatchDocument(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke("unwatch_markdown_document");
  } catch (error) {
    console.debug("Failed to unwatch document:", error);
  }
}

/**
 * 断言当前代码运行在 Tauri 桌面端环境中，若在普通浏览器则抛出明确异常。
 */
export function assertDesktopRuntime(): void {
  if (!isTauri()) {
    throw new Error("File operations are available in the Tauri desktop app.");
  }
}
