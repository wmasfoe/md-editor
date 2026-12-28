/**
 * @file tab-escape.ts
 * @description Tab 局部例外的**叶子契约**：只声明 facet 与调用入口，不依赖任何特性模块。
 *
 * 为什么独立成叶子模块：`wysiwyg/editing/paragraph-indent.ts` 需要在**原缩进判定**的
 * 「块级语义 ⇒ 只消费按键、不动文本」分支里询问「是否把焦点送到可用的脚注按钮」。
 * 若直接 import 交互层，会把投影/浮层的运行期依赖反向灌进缩进模块（循环导入风险）。
 * 这里只有 Facet 与一个纯调用函数，两个方向都只依赖 `@codemirror/*`。
 *
 * 语义（K1 收窄口径）：handler **只**在「原 Tab 行为本应空消费、且存在唯一可用按钮」时
 * 返回 true（已把焦点送到按钮）；其余情况返回 false，调用方保持原行为不变。
 */
import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export type FootnoteTabEscapeHandler = (view: EditorView) => boolean;

/** Per-editor handler for the blocked forward-indent fallback. */
export const footnoteTabEscapeFacet = Facet.define<
  FootnoteTabEscapeHandler,
  FootnoteTabEscapeHandler | null
>({
  combine(values) {
    return values[0] ?? null;
  },
});

/**
 * 询问是否可以把焦点送到脚注按钮。
 *
 * 调用点必须在**原有缩进/结构判定之后**（不得在结构化 Tab 之前统一截获）。
 */
export function tryFootnoteTabEscape(view: EditorView): boolean {
  return view.state.facet(footnoteTabEscapeFacet)?.(view) ?? false;
}
