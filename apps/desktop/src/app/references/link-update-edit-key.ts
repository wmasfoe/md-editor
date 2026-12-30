import type { LinkUpdateEdit } from "./link-update-plan";

/**
 * 计划项身份：同一文档内、内容身份（occurrence）相同的引用。
 *
 * 对话框用它作为勾选 id，apply 用它做合并键，因此必须由计划层唯一提供，调用方不自行拼字符串。
 *
 * 身份取 `sourcePath + occurrence` 而不是地址范围：清单开着时源文档被编辑、或自动重算产出新计划，
 * 同一引用会拿到新的 `targetRange`；按范围计身份会让它变成「新增行」被重新勾上，用户刚取消的选择悄悄丢失。
 * occurrence 按「引用类型 + 目标地址 + 源码切片」计，行号与偏移漂移都不改变它，而 apply 本来就用它定位。
 */
export function linkUpdateEditKey(edit: LinkUpdateEdit): string {
  return (
    edit.retainedId ??
    `${edit.sourcePath}\u0000${edit.occurrence.key}\u0000${edit.occurrence.ordinal}`
  );
}
