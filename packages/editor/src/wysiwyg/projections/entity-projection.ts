/**
 * @file entity-projection.ts
 * @description 正文 HTML 实体（`&amp;` / `&#65;` …）的视觉投影。
 *
 * 投影只换**呈现**，不动文档：源码区间与全部源偏移原样保留，非激活态把整段实体源码
 * 替换为解码后的字面字符（`&amp;` → `&`），光标进入（含选区触及）即恢复源码，供查看与编辑。
 * 解码走 `@md-editor/shared/html-entities`（CommonMark §2.5：必须分号、位数受限、
 * 未知实体原样）—— 与导出/预览同一份实现，避免编辑器与产物看到不同的字面。
 *
 * 三条边界：
 * - 未知实体（`&MadeUpEntity;`）或空解码结果 → 不投影，源码照常可见（不假装成有效实体）；
 * - 源码模式下不投影 —— 但本模块只由 `decorations.ts` 的布局投影调用，那条路径本身只在
 *   wysiwyg 模式产出装饰，因此不重复判模式；
 * - 只处理 `complete` 覆盖的 `Entity` 记录：半解析态宁可不投影。
 */

import type { EditorState, Range } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import { decodeMarkdownEntities } from "@md-editor/shared/html-entities";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";

/** 解码后的实体字符（单字符或组合序列），以纯文本节点呈现。 */
class EntityTextWidget extends WidgetType {
  readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  override eq(other: WidgetType): boolean {
    return other instanceof EntityTextWidget && other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-md-entity";
    span.textContent = this.text;
    return span;
  }

  /** 让点击落在挂件上时由 CodeMirror 按位置处理（不吞事件）。 */
  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * 为一条 `Entity` 记录构建视觉投影装饰。
 *
 * @param record - 范围索引记录（`nodeName === "Entity"`）
 * @param active - 光标/选区是否触及该记录（激活 → 显示源码）
 * @param state - 编辑器状态（读取源码原文）
 */
export function buildEntityLayoutDecorations(
  record: MarkdownRangeRecord,
  active: boolean,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (record.parserCoverage !== "complete" || record.nodeName !== "Entity") {
    return [];
  }
  const raw = state.sliceDoc(record.fullRange.from, record.fullRange.to);
  const decoded = decodeMarkdownEntities(raw);
  // 解不动（未知实体）或解出空串 → 保持源码可见，不制造「消失的字符」。
  if (decoded.length === 0 || decoded === raw) {
    return [];
  }
  if (active) {
    // 激活态：不产出装饰，源码原样可见（可查看、可改写成别的实体或字面字符）。
    return [];
  }
  return [
    Decoration.replace({
      widget: new EntityTextWidget(decoded),
      inclusive: false,
      wysiwygRecordId: record.id,
      wysiwygRole: "entity-decoded",
    }).range(record.fullRange.from, record.fullRange.to),
  ];
}
