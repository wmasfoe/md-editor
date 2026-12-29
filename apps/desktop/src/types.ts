import type { MarkdownFileTreeNode } from "@md-editor/file-system";

export type SidebarMode = "files" | "outline";
export type TreeItemKind = "markdown" | "directory";
export type OpenedAsset = Pick<MarkdownFileTreeNode, "name" | "path">;

export interface FileTreeContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly node: MarkdownFileTreeNode | null;
  readonly canCreate: boolean;
  readonly canRename: boolean;
  readonly canDelete: boolean;
  readonly renameLabel?: string;
  readonly styleLearning?: "exclude" | "restore" | null;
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

/**
 * 单条批量改写请求（原生 `apply_workspace_text_edits` 的输入）。
 *
 * `expectedVersion` 是读取时拿到的 `content_version` 字节级令牌：原生层在 rename 紧前复验，
 * 不一致即整批中止并回滚。
 */
export interface WorkspaceTextEditPayload {
  /** Canonical target admitted by the desktop lock. */
  readonly path: string;
  /** Original alias, rechecked natively when it differs from the canonical target. */
  readonly sourcePath?: string;
  readonly expectedIdentity?: string;
  readonly expectedVersion?: string | null;
  readonly markdown: string;
}

/** One native read of the file that a closed-document repair is allowed to replace. */
export interface PreparedWorkspaceTextEdit {
  readonly path: string;
  readonly identity: string;
  readonly version: string;
  readonly markdown: string;
}

/** 已写入文件及其新的内容版本令牌（撤销时作为 `expectedVersion`）。 */
export interface AppliedWorkspaceTextEdit {
  readonly path: string;
  readonly version: string;
  readonly identity?: string;
}

/** 失败后的回滚结果：已恢复旧字节的文件与未能恢复的文件。 */
export interface WorkspaceTextEditRollback {
  readonly restored: readonly string[];
  readonly failed: readonly string[];
  /** Atomic rollback itself replaces the file and can change its identity. */
  readonly restoredEdits?: readonly AppliedWorkspaceTextEdit[];
}

/** 整批写入的失败信息（第一个失败点即中止点）。 */
export interface WorkspaceTextEditFailure {
  readonly path: string;
  /** `read` / `conflict` / `temp-write` / `temp-sync` / `rename`。 */
  readonly phase: string;
  readonly code: string;
}

/**
 * 批量写结果。
 *
 * 失败时 `applied` 只包含可确认仍持有新内容和写后身份的文件；成功时是全部写入的文件。
 */
export interface WorkspaceTextEditResult {
  readonly applied: readonly AppliedWorkspaceTextEdit[];
  readonly failure: WorkspaceTextEditFailure | null;
  readonly rollback: WorkspaceTextEditRollback | null;
}

export interface KeyboardShortcut {
  readonly matches: (event: KeyboardEvent) => boolean;
  readonly run: (event: KeyboardEvent) => void;
  readonly commandId?: string;
}
