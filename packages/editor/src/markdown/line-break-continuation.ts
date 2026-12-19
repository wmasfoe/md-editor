/**
 * @file line-break-continuation.ts
 * @description 真实 Markdown 硬换行（反斜杠 / 两个以上空格）后下一行的续行前缀与 ASCII 空白长度。
 *
 * CommonMark 6.7（示例 636/637）：硬换行后的续行前缀之后，行首 ASCII 空格/Tab 被忽略；
 * 但容器所需的引用/列表缩进前缀属于结构范围，只计入一次，不能把全角空格、实体或正文当空白吞掉。
 * 仅用于纯文本计算，由投影、编辑命令与剪贴板校验共用。
 */

import { continuationPrefixForText } from "./line-break-prefix.ts";

export interface HardBreakContinuationLengths {
  /** 命中的容器续行前缀长度（引用 `> ` / 列表缩进等） */
  readonly structuralLength: number;
  /** 容器前缀 + 紧随其后的 ASCII 空格/Tab 总长度 */
  readonly continuationLength: number;
}

/**
 * @param breakLineText - 硬换行标记所在行的完整文本（含容器前缀）
 * @param nextLineText - 硬换行物理换行后的下一行完整文本
 */
export function hardBreakContinuationLengths(
  breakLineText: string,
  nextLineText: string,
): HardBreakContinuationLengths {
  const required = continuationPrefixForText(breakLineText);
  let structuralLength = 0;
  while (
    structuralLength < required.length &&
    structuralLength < nextLineText.length &&
    nextLineText[structuralLength] === required[structuralLength]
  ) {
    structuralLength += 1;
  }
  let continuationLength = structuralLength;
  while (continuationLength < nextLineText.length) {
    const character = nextLineText[continuationLength];
    if (character !== " " && character !== "\t") {
      break;
    }
    continuationLength += 1;
  }
  return { structuralLength, continuationLength };
}
