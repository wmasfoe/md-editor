import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import type { TreeItemKind } from "../../types";

export type EditingState =
  | {
      mode: "create";
      parentPath: string;
      kind: TreeItemKind;
      defaultName: string;
      /** 由根行「新建文件」＋ 发起时，取消后焦点回到该按钮。 */
      origin?: "root-new-file";
    }
  | { mode: "rename"; node: MarkdownFileTreeNode };

export type SearchResultNode = MarkdownFileTreeNode & { kind: "markdown" | "asset" };
