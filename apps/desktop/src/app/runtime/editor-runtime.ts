import {
  createBuiltInEditorFeature,
  createBlockCommandsFeature,
  createDocumentState,
  createEditorRuntime,
  createFeatureRegistry,
} from "@md-editor/core";
import { createHostCommandsFeature } from "@md-editor/app-ui";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { officialMdxPlugins } from "@md-editor/mdx-plugins/metadata";
import { createDesktopSidebarFeature } from "./sidebar-commands";

// 注册顺序只影响一件事：`keymaps.list()` 的记录顺序，而桌面键盘派发按「先匹配先赢」。
// 域内特性先注册 = 与搬家前一致（用户若存过 `lint.run` = `Mod-Shift-A` 这类与 `ai.*` 撞键的
// 覆盖，赢家仍然是 lint）。命令面板顺序不受影响 —— `listAvailable()` 自己按 group + title 排序。
const featureRegistry = createFeatureRegistry();
featureRegistry.register(createBuiltInEditorFeature());
featureRegistry.register(createHostCommandsFeature());
featureRegistry.register(createDesktopSidebarFeature());
featureRegistry.register(createBlockCommandsFeature());

// The desktop app owns one EditorRuntime for the whole window. React components
// subscribe to snapshots, while commands and file actions mutate this runtime.
export const runtime = createEditorRuntime({
  document: createDocumentState({
    markdown: "",
  }),
  mdxComponents: createBuiltInMdxRegistry(officialMdxPlugins),
  features: featureRegistry,
});
