import type { MarkdownFileTreeNode } from "@md-editor/file-system";

export type SidebarMode = "files" | "outline" | "graph";
export type TreeItemKind = "markdown" | "directory";
export type OpenedAsset = Pick<MarkdownFileTreeNode, "name" | "path">;

export interface FileTreeContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly node: MarkdownFileTreeNode | null;
}

export interface PastedImageInput {
  readonly file: File;
  readonly mimeType: string;
  readonly preferredName?: string;
}

export interface PastedImageFile {
  readonly markdownPath: string;
}

/**
 * 带内容版本令牌的磁盘文档快照（原生 `read_markdown_document_version` 的返回形态）。
 *
 * `version` 是内容摘要，既是「期望基线」的标识，也是判断「读取期间基线是否已被推进」的依据。
 */
export interface DocumentDiskSnapshot {
  readonly filePath: string;
  readonly markdown: string;
  readonly version: string;
}

export interface KeyboardShortcut {
  readonly matches: (event: KeyboardEvent) => boolean;
  readonly run: (event: KeyboardEvent) => void;
  readonly commandId?: string;
}
