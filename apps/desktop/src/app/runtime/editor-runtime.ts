import {
  createBuiltInEditorFeature,
  createBlockCommandsFeature,
  createDocumentState,
  createEditorRuntime,
  createEditorSearchFeature,
  createFeatureRegistry,
  createMarkdownFormattingFeature,
} from "@md-editor/core";
import { createHostCommandsFeature } from "@md-editor/app-ui";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { officialMdxPlugins } from "@md-editor/mdx-plugins/metadata";
import { createDesktopGraphFeature } from "./graph-commands";
import { createDocumentEditLock } from "./document-edit-lock";
import { windowOperations } from "./workspace-operations";
import { createDocumentLockCommands } from "./document-lock-commands";

// 注册顺序只影响一件事：`keymaps.list()` 的记录顺序，而桌面键盘派发按「先匹配先赢」。
// 域内特性先注册 = 与搬家前一致（用户若存过 `lint.run` = `Mod-Shift-A` 这类与 `ai.*` 撞键的
// 覆盖，赢家仍然是 lint）。域内格式化/搜索特性先于宿主命令注册，命令面板顺序不受影响 ——
// `listAvailable()` 自己按 group + title 排序。
const featureRegistry = createFeatureRegistry();
featureRegistry.register(createBuiltInEditorFeature());
featureRegistry.register(createMarkdownFormattingFeature());
featureRegistry.register(createEditorSearchFeature());
featureRegistry.register(createHostCommandsFeature());
featureRegistry.register(createDesktopGraphFeature());
featureRegistry.register(createBlockCommandsFeature());
featureRegistry.register(createDocumentLockCommands());

// The MDX component registry belongs to the desktop host, not core; the editor
// receives it through its own narrow `mdxComponents` prop.
export const mdxComponents = createBuiltInMdxRegistry(officialMdxPlugins);

// The desktop app owns one EditorRuntime for the whole window. React components
// subscribe to snapshots, while commands and file actions mutate this runtime.
export const documentEditLock = createDocumentEditLock(windowOperations);
const documentState = createDocumentState({
  markdown: "",
  getEditSignal: documentEditLock.documentSignal,
});
documentEditLock.track(documentState);

export const runtime = createEditorRuntime({
  document: documentState,
  features: featureRegistry,
});
