/**
 * @file hard-break-tag-slash.ts
 * @description 「本次会话待定 `<br>` → 反斜杠硬换行」的纯写入计划。
 *
 * 普通键入（`inputHandler`）与输入法组合收尾（`compositionend` 的刷新事务）做的是同一件事：
 * 标签后面已经/即将出现正文时，若 `标记 + 换行 + 续行前缀 + 正文` 能被 Markdown 解析成真实
 * 硬换行、且正文仍属同一父节点，就把 `<br>` 换成反斜杠写法。
 *
 * 独立成模块的原因：两条入口只在「正文从哪来」上不同，marker / 续行前缀 / 配对反斜杠与语法
 * 安全判定必须逐字一致，不能各写一份。本模块只做纯计算：不派发事务、不持状态、不改文档。
 */

import type { EditorState } from "@codemirror/state";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import { hasSafeHardBreak } from "./hard-break-safety.ts";

/**
 * 待定标签的会话事实。
 *
 * 只声明写入计划真正需要的字段，因此可以直接接受 `HardBreakSessionEntry`
 * （后者带 `kind` / `expected` 等额外字段），也便于测试构造最小输入。
 */
export interface PendingTagFacts {
  /** 标签在文档中的起点（`<br>` 的 `<`） */
  readonly from: number;
  /** 标签在文档中的终点（`<br>` 之后） */
  readonly to: number;
  /** 创建标签时所属容器的续行前缀；缺省时按当前位置真实容器链推导 */
  readonly continuationPrefix?: string;
  /** 用户采用的换行标记写法（默认反斜杠 `\`） */
  readonly markerText?: string;
  /** 写入 `<br>` 时在标签前补的配对反斜杠数量（0 或 1） */
  readonly guard?: number;
}

/** 回写计划：把 `[from, to)` 的 `<br>` 换成 `slashText`。 */
export interface PendingTagSlashPlan {
  /**
   * 替换 `<br>` 的源码（标记 + 换行 + 续行前缀）。
   * 同时就是会话条目要记录的 `expected`：后续键入与删除都拿它逐字校验，
   * 所以不再单独返回一份同值字段。
   */
  readonly slashText: string;
  /** 用户采用的换行标记写法（会话条目沿用，普通 Enter 与删除都按它判定） */
  readonly markerText: string;
  /** 继承自待定标签的配对反斜杠数量（0 或 1） */
  readonly guard: number;
}

/**
 * 计算把待定 `<br>` 回写成反斜杠硬换行的计划；语法不安全时返回 `null`。
 *
 * 候选文档 = 标签前原文 + `slashText` + `additionalInsert` + 标签后原文。
 * 标签前若已有配对反斜杠（`guard: 1`），它仍留在原地，把原有字面反斜杠配成偶数个；
 * 新写入的硬换行反斜杠正好落在 `tag.from`，因此 `breakStart` 恒为 `tag.from`。
 *
 * @param state 当前编辑器状态（用于推导续行前缀并拼出候选文档）
 * @param tag 待定标签的会话事实
 * @param additionalInsert 标签之后**尚未写进文档**、但会与本标记一起构成硬换行正文的文本：
 *   - 键入路径传本次输入的 `text`（它还没落到 doc 里）；
 *   - 组合收尾传 `""`，因为上屏正文已经存在于 `tag.to` 之后的文档中，
 *     若再拼一次就会把同一段正文重复计进语法判定。
 */
export function planPendingTagSlash(
  state: EditorState,
  tag: PendingTagFacts,
  additionalInsert: string,
): PendingTagSlashPlan | null {
  const markerText = tag.markerText ?? "\\";
  const prefix = tag.continuationPrefix ?? continuationPrefixAt(state, tag.from);
  const guard = tag.guard ?? 0;
  const slashText = `${markerText}\n${prefix}`;
  const markerLength = markerText.length + 1;
  const doc = state.doc;
  const candidate =
    doc.sliceString(0, tag.from) + slashText + additionalInsert + doc.sliceString(tag.to);
  if (
    !hasSafeHardBreak(candidate, tag.from, prefix.length, markerLength, {
      source: doc.toString(),
      position: tag.from,
    })
  ) {
    return null;
  }
  return { slashText, markerText, guard };
}
