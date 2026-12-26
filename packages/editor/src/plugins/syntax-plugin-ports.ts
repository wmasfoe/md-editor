/**
 * @file syntax-plugin-ports.ts
 * @description 语法插件宿主端口的**渲染器侧默认实现**。
 *
 * facet 本身定义在契约层（`@md-editor/plugin-sdk/syntax` 的 `syntaxPluginHostPortsFacet`），
 * 因为 facet 实例必须被宿主与插件共享同一引用才能命中；若定义在渲染器里，插件就得
 * import 渲染器才能读到它——正是本模块要消除的反向依赖。
 *
 * 本模块只负责把渲染器自带的媒体查看器实现**注入**该 facet：
 * - 使用 `createCodeMirrorRenderer` 的宿主无需配置即获得完整能力；
 * - 自定义宿主可用 `syntaxPluginHostPortsFacet.of(customPorts)` 覆盖；
 * - 不想要浮层的宿主传 `of({})`，插件据此优雅降级。
 */

import { Compartment, Transaction } from "@codemirror/state";
import {
  syntaxPluginHostPortsFacet,
  type SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";

import { CalloutFooterWidget, CalloutHeaderWidget } from "../wysiwyg/widgets/callout-widget.ts";
import { closeMediaViewerFor, openMediaViewer } from "../media-viewer/index.ts";
import type { RendererViewAdapter } from "../renderer/types.ts";

// The compartment is a configuration key. Its value belongs to each EditorState.
export const syntaxPluginHostPortsCompartment = new Compartment();

export function setViewSyntaxPluginHostPorts(
  view: RendererViewAdapter,
  ports: SyntaxPluginHostPorts,
) {
  if (view.state.facet(syntaxPluginHostPortsFacet) === ports) return;
  view.dispatch({
    effects: syntaxPluginHostPortsCompartment.reconfigure(syntaxPluginHostPortsFacet.of(ports)),
    annotations: Transaction.addToHistory.of(false),
  });
}

/**
 * 渲染器默认端口实现（延迟构造以利 tree-shake：未使用媒体查看器的宿主不会引入该模块）。
 */
export function createDefaultSyntaxPluginHostPorts(
  translate?: (key: string, fallback: string) => string,
): SyntaxPluginHostPorts {
  return {
    translateEditorMessage: translate,
    // 宿主语言经 translator 透传；插件契约本身不带语言，避免插件自行猜测 locale。
    openMediaViewer: (options) => openMediaViewer({ ...options, translate }),
    closeMediaViewerFor: (host) => closeMediaViewerFor(host),
    createCalloutHeaderWidget: ({ type, title, recordId }) =>
      new CalloutHeaderWidget(type, title, recordId),
    createCalloutFooterWidget: () => new CalloutFooterWidget(),
  };
}
