/**
 * @file mdx-mode.ts
 * @description MDX 模式配置槽的扩展标识与**纯**重配函数。
 *
 * 为什么需要重配：`mdxMode` 由宿主按**当前文档**判定（`.mdx`、真实大写组件候选），
 * 而渲染器只创建一次。写进静态扩展列表的值永远停在初建那一刻，换文档后后续文档的
 * 真实组件就不会被解析。放进 Compartment 后，宿主在布尔值真正变化时重配一次即可。
 *
 * 本模块**不持有任何状态**：只导出扩展标识（`Compartment` 是 CM6 的静态扩展标识，
 * 同一 state 内只会挂载一次）与一个纯函数。初值与当前值都在各自 `EditorState` 的
 * facet 里读，绝不缓存 view、选项或布尔值到模块级变量——否则两个并存的渲染器会串状态。
 */

import { Compartment, Transaction } from "@codemirror/state";
import { mdxModeFacet, refreshMarkdownParseCoverageEffect } from "../../markdown/range-index.ts";
import type { RendererViewAdapter } from "../types.ts";

/** MDX 模式 facet 的包内私有配置槽（静态扩展标识，非每实例状态）。 */
export const mdxModeCompartment = new Compartment();

/** MDX 模式重配结果（与其它端口保持同一形状）。 */
export interface MdxModePortResult {
  readonly status: "applied" | "noop" | "destroyed";
}

/**
 * 按目标值重配配置槽；当前值从**这份** state 的 facet 读，不依赖任何缓存。
 *
 * - 只在布尔值真正变化时执行，同值调用是 `noop`（常规编辑因此不触发重配）；
 * - 只发一次纯配置事务：无文档变化、不进历史、不重建视图，焦点/选区/IME 全部保留；
 * - 事务里带解析覆盖度刷新，让 `markdownRangeIndexField` 与依赖它的投影按当前文档重算。
 */
export function applyMdxMode(
  view: RendererViewAdapter,
  enabled: boolean,
  destroyed: boolean,
): MdxModePortResult {
  if (destroyed) {
    return { status: "destroyed" };
  }
  if (view.state.facet(mdxModeFacet) === enabled) {
    return { status: "noop" };
  }
  view.dispatch({
    effects: [
      mdxModeCompartment.reconfigure(mdxModeFacet.of(enabled)),
      refreshMarkdownParseCoverageEffect.of(null),
    ],
    annotations: [Transaction.addToHistory.of(false)],
  });
  return { status: "applied" };
}

/**
 * 读取「当前这份 state 的」MDX 模式；视图尚未创建时退回构造选项。
 *
 * 供重建 state 的路径复用：`rootExtensions` 里的初值只在首次创建时正确，
 * 之后每次重建都必须按当前 facet 重新覆盖。
 */
export function currentMdxMode(view: RendererViewAdapter | undefined, initial: boolean): boolean {
  return view ? view.state.facet(mdxModeFacet) : initial;
}
