/**
 * @file source-hard-break-dim.ts
 * @description 源码模式下真实硬换行的行尾反斜杠 `\` 的浅色弱化投影。
 *
 * ## 职责边界
 *
 * 只在**源码模式**（`editorModeField === "source"`）给「真实硬换行的行尾反斜杠」
 * 挂一个纯 `Decoration.mark`：
 *
 * - **不隐藏字符**：反斜杠仍在文档里、仍在 DOM 里，光标可落其上、可被选中/复制；
 * - **不改文档**：无 `Decoration.replace`、无挂件、无事务副作用；
 * - **不加 `atomicRanges`**：光标、选区、退格与等宽列宽全部保持原生语义；
 * - **不接管按键**：弱化是纯视觉层，编辑手感与未弱化时完全一致。
 *
 * ## 为什么不写进 `line-break-projection.ts`
 *
 * 那个字段是**所见即所得**投影：源码模式下必须恒为空（标记不可见才符合源码模式的
 * 预期，见其文件头「源码模式不产生装饰」）。本需求恰好相反——源码模式下才出现弱化，
 * 两种语义互斥，混进同一个 StateField 会让两边的边界条件互相污染。因此独立成字段，
 * 复用同一份「真实硬换行」判定（`isEffectiveHardBreakRecord`）保证口径一致。
 *
 * ## 边界判定为什么这么严
 *
 * `HardBreak` 记录只是「语法树认为这里有硬换行」的**候选**，`fullRange` 覆盖标记文本
 * 与行尾换行（`\\\n`、`  \n`、`\\\r\n` 等）。弱化只对**单反斜杠 + 换行**成立，因此：
 *
 * 1. `isEffectiveHardBreakRecord`：容器作用域结束后紧跟独立 `<br>` 的行尾反斜杠是
 *    **字面内容**（`- 甲\` + 换行 + `<br>`），不能弱化，否则把正文标成语法标记；
 * 2. 行尾双空格硬换行（`甲  \n乙`）：`fullRange` 里没有反斜杠，标记长度 ≠ 1 自然跳过；
 * 3. 偶数字面转义（`甲\\` + 换行）：语法上不是硬换行，根本不会产出 `HardBreak` 记录，
 *    即使产出，`markerTo === from + 1` 与逐字比较也会拦住；
 * 4. ATX 标题末尾、文末无换行、围栏/行内代码内的反斜杠：不产出可用的 `HardBreak`
 *    记录，或 `raw` 不以换行结尾（`newlineLength === 0`）而跳过。
 *
 * ## 组合输入（IME）期间的取舍
 *
 * 组合期间中文候选窗未定稿，全量重建装饰会扰动 DOM 节点（选区抖动、候选窗错位）。
 * 因此 `input.type.compose` 事务只对既有装饰做位置映射；`compositionend` 由渲染层
 * 派发 `refreshWysiwygProjectionEffect`，触发一次全量重建。
 */

import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { refreshWysiwygProjectionEffect } from "../state/types.ts";

/** 源码模式下硬换行行尾反斜杠的弱化类名（样式见 `styles/core-css.ts`）。 */
export const SOURCE_HARD_BREAK_BACKSLASH_CLASS = "cm-md-source-hard-break-backslash";

/**
 * 模块级单例 mark：所有反斜杠共用一个 `Decoration` 实例，
 * 避免每次重建都新建对象（CodeMirror 的装饰对象按引用比较）。
 */
const SOURCE_HARD_BREAK_BACKSLASH_MARK = Decoration.mark({
  class: SOURCE_HARD_BREAK_BACKSLASH_CLASS,
});

export interface SourceHardBreakDimState {
  readonly mode: "wysiwyg" | "source";
  readonly rangeIndexVersion: number;
  readonly decorations: DecorationSet;
}

/**
 * 源码模式硬换行反斜杠弱化字段。
 *
 * 只提供 `decorations`，**不提供** `atomicRanges`——本投影是纯视觉弱化。
 */
export const sourceHardBreakDimField = StateField.define<SourceHardBreakDimState>({
  create(state) {
    return compileSourceHardBreakDim(state);
  },
  update(previous, transaction) {
    const state = transaction.state;
    const mode = state.field(editorModeField, false) ?? "wysiwyg";
    const index = state.field(markdownRangeIndexField, false);
    if (!transaction.docChanged) {
      // 仅光标/选区移动：模式、范围索引版本都没变且没有刷新 effect 时，
      // 直接复用上一个状态对象（零重建、零分配）。
      const refreshed = transaction.effects.some((effect) =>
        effect.is(refreshWysiwygProjectionEffect),
      );
      if (mode === previous.mode && index?.version === previous.rangeIndexVersion && !refreshed) {
        return previous;
      }
      return compileSourceHardBreakDim(state);
    }
    if (mode === "source" && transaction.isUserEvent("input.type.compose")) {
      // IME 组合期间只映射位置：重建会换掉 DOM 节点，导致候选窗错位。
      return {
        mode,
        rangeIndexVersion: index?.version ?? previous.rangeIndexVersion,
        decorations: previous.decorations.map(transaction.changes),
      };
    }
    return compileSourceHardBreakDim(state);
  },
  provide(field) {
    return EditorView.decorations.from(field, (state) => state.decorations);
  },
});

/** 装配入口：目前只有一个字段，保留函数形态与其它投影模块一致。 */
export function createSourceHardBreakDimExtensions(): Extension {
  return [sourceHardBreakDimField];
}

/** 从范围索引派生弱化装饰；非源码模式或无索引时恒为空。 */
function compileSourceHardBreakDim(state: EditorState): SourceHardBreakDimState {
  const mode = state.field(editorModeField, false) ?? "wysiwyg";
  const index = state.field(markdownRangeIndexField, false);
  if (mode !== "source" || !index) {
    return Object.freeze({
      mode,
      rangeIndexVersion: index?.version ?? 0,
      decorations: Decoration.none,
    });
  }
  const decorations: Range<Decoration>[] = [];
  for (const record of index.records) {
    if (record.nodeName !== "HardBreak" || record.parserCoverage !== "complete") {
      continue;
    }
    // 容器作用域结束后紧跟独立换行标签时，该反斜杠是字面内容而不是硬换行标记。
    if (!isEffectiveHardBreakRecord(state, record)) {
      continue;
    }
    const raw = state.sliceDoc(record.fullRange.from, record.fullRange.to);
    const newlineLength = raw.endsWith("\r\n") ? 2 : raw.endsWith("\n") ? 1 : 0;
    if (newlineLength === 0) {
      continue;
    }
    const markerTo = record.fullRange.to - newlineLength;
    // 只认「恰好一个字符且是反斜杠」的标记：双空格硬换行与其它形态一律跳过。
    if (markerTo !== record.fullRange.from + 1) {
      continue;
    }
    if (state.sliceDoc(record.fullRange.from, markerTo) !== "\\") {
      continue;
    }
    decorations.push(SOURCE_HARD_BREAK_BACKSLASH_MARK.range(record.fullRange.from, markerTo));
  }
  return Object.freeze({
    mode,
    rangeIndexVersion: index.version,
    decorations: decorations.length ? Decoration.set(decorations, true) : Decoration.none,
  });
}
