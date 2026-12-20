/**
 * @file hard-break-soft-upgrade.ts
 * @description 把光标处一条**真实软换行**就地升级为硬换行。
 *
 * 场景：`甲\n乙`，光标在 `甲` 后按 Shift+Enter。原实现先在光标处插入 pending `<br>`，
 * 物理 LF 仍留在其后，于是视觉光标停在 `<br>` 之后、LF 之前；继续输入会得到
 * `甲\<br>丙\n乙`——丙与乙被一整行隔开。这里改为把**已有的那条 LF** 升级成硬换行，
 * 不新添 LF，光标直接落在下行正文之前。
 *
 * 只在明确安全的形状下生效，其余情况返回 `null` 交回原有 pending 路径：
 * - 空选区、光标紧邻一条真实软 LF（行尾，且不是文末、不是空段分隔）；
 * - 下行有可续写正文（非空、非块边界）；
 * - 能用反斜杠写法安全表达（复用 `hasSafeHardBreak` 的语法校验）。
 * 不下行改写字面字符、不改不相关软换行、不引入全文扫描。
 */

import type { EditorState } from "@codemirror/state";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import { hasSafeHardBreak } from "./hard-break-safety.ts";

/** 下行文本真正以 `prefix` 开头时返回其长度（用于把光标放到正文前）。 */
function matchedPrefixLength(text: string, prefix: string): number {
  let matched = 0;
  while (matched < prefix.length && text[matched] === prefix[matched]) {
    matched += 1;
  }
  return matched;
}

/** 升级结果：写入起点与需要插入的文本（`\\` + 已有 LF + 续行前缀之外的部分）。 */
export interface SoftUpgradePlan {
  /** 在文档中的插入位置（光标处，即 `甲` 之后） */
  readonly at: number;
  /** 需要插入的文本（反斜杠；LF 与下行前缀都已在文档里） */
  readonly insert: string;
  /** 升级后的光标位置（下行正文之前） */
  readonly cursor: number;
}

/**
 * 计算「把光标处的软 LF 升级为硬换行」的写入计划；不安全时返回 `null`。
 *
 * @param state 当前编辑器状态
 * @param head 空选区的光标位置
 */
export function planSoftLineBreakUpgrade(state: EditorState, head: number): SoftUpgradePlan | null {
  const doc = state.doc;
  // 必须是行尾（光标紧邻这条 LF），且不能是文末。
  const line = doc.lineAt(head);
  if (head !== line.to || line.to >= doc.length) {
    return null;
  }
  // 当前行必须有真实可见正文（空行不是「段内软换行」）。
  if (line.text.trim().length === 0) {
    return null;
  }
  const nextLine = doc.lineAt(line.to + 1);
  // 下行必须还有正文：空行意味着这是段落分隔，不能升级。
  if (nextLine.text.trim().length === 0) {
    return null;
  }
  // 下行要么已带本容器的续行前缀（显式续行），要么是 lazy 续行（完全无前缀）。
  // 其它形状（前缀不同/部分前缀）说明是不同层级，交给容器命令处理。
  const prefix = continuationPrefixAt(state, head);
  const hasOwnPrefix = prefix.length > 0 && nextLine.text.startsWith(prefix);
  const isLazy = nextLine.text.trimStart() === nextLine.text;
  if (prefix.length > 0 && !hasOwnPrefix && !isLazy) {
    return null;
  }
  const marker = "\\";
  const candidate = doc.sliceString(0, head) + marker + doc.sliceString(head);
  // 复用既有语法校验：插入反斜杠后必须形成真实硬换行，且后续正文仍在同一父节点。
  if (!hasSafeHardBreak(candidate, head, 0, marker.length + 1)) {
    return null;
  }
  // 光标必须落在**下行正文之前**：跳过下行已有的显式续行前缀（`> `、`  `、`>   `），
  // 否则后续输入会插在前缀之前，得到 `丙> 乙` / `丙  乙`。
  // 用下行文本实际匹配到的前缀长度，而不是容器推导值——lazy 续行没有前缀。
  // 事务里在 `head` 处插入了 1 个反斜杠，其后的所有偏移都会 +1，
  // 因此光标要基于**插入后**的坐标：正文起点 + marker 长度。
  const contentStart = hasOwnPrefix
    ? nextLine.from + matchedPrefixLength(nextLine.text, prefix)
    : nextLine.from;
  return { at: head, insert: marker, cursor: contentStart + marker.length };
}
