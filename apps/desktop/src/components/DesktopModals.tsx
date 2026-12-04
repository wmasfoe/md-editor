import { Suspense, lazy, useEffect, useState } from "react";
import { ConfirmActionDialog } from "@md-editor/app-ui";
import { CommandPalette } from "./CommandPalette";
import { isMacPlatform } from "../app/AppWindowChrome";
import { useDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { runtime } from "../app/runtime/editor-runtime";
import { useConfirmationStore } from "../app/stores/confirmation-store";
import { useDocumentUiStore } from "../app/stores/document-ui-store";
import { useExternalConflictStore } from "../app/stores/external-conflict-store";
import { useCjkTypographyStore } from "../app/stores/cjk-typography-store";
import { useToastStore } from "../app/stores/toast-store";
import { useAppSettings } from "../app/settings-context";

const HistoryDrawer = lazy(() =>
  import("./history/HistoryDrawer").then((m) => ({ default: m.HistoryDrawer })),
);

// 本地 MCP 桥默认关闭：对话框只在开关打开后才按需加载，不占启动包体。
const McpBridgeDialogs = lazy(() =>
  import("./mcp/McpBridgeDialogs").then((m) => ({ default: m.McpBridgeDialogs })),
);

// 中文排版预览与外部变更审阅都是低频窗口：只有在真的要审阅 diff 时才加载，
// 连同它们共用的行级 diff 实现一起，避免把评审代码压进首屏包体。
const CjkTypographyDialog = lazy(() =>
  import("./CjkTypographyDialog").then((m) => ({ default: m.CjkTypographyDialog })),
);
const ExternalConflictDialog = lazy(() =>
  import("./ExternalConflictDialog").then((m) => ({ default: m.ExternalConflictDialog })),
);

// 插入类窗口同属「用户主动唤起才存在」的一类：静态入图只会拖首屏，不会更快。
const MdxComponentMenu = lazy(() =>
  import("./MdxComponentMenu").then((m) => ({ default: m.MdxComponentMenu })),
);
const InsertTableDialog = lazy(() =>
  import("./InsertTableDialog").then((m) => ({ default: m.InsertTableDialog })),
);

// 新版本提示由异步更新检查驱动，检测不到就没有任何界面：同样按需加载。
const UpdateNoticeDialog = lazy(() =>
  import("./updates/UpdateNoticeDialog").then((m) => ({ default: m.UpdateNoticeDialog })),
);

/**
 * 查询命令当前生效的快捷键:用户在设置里的自定义覆盖优先,其次是内置 keymap。
 * 覆盖项的 id 与内置 keymap id 一致(见 command-bindings.ts),按 keymap id 合并。
 */
function findCommandShortcut(
  commandId: string,
  customShortcuts: readonly {
    readonly id: string;
    readonly commandId: string;
    readonly key: string;
  }[],
): string | undefined {
  const builtIn = runtime.keymaps.list().find((keymap) => keymap.commandId === commandId);
  const custom = customShortcuts.find(
    (shortcut) => shortcut.commandId === commandId || shortcut.id === builtIn?.id,
  );
  return custom?.key || builtIn?.key || undefined;
}

/**
 * 桌面端全局模态弹窗与浮层管理组件。
 *
 * 聚合以下全局对话框：
 * 1. ConfirmActionDialog: 操作确认对话框（如覆盖保存、删除文件确认等）；
 * 2. CommandPalette: 命令面板，支持 Cmd/Ctrl+K 全局快捷键唤起，动作经由 dispatchCommand 分发；
 * 3. MdxComponentMenu: MDX 自定义组件插入菜单；
 * 4. InsertTableDialog: 插入表格行数列数配置对话框；
 * 5. CjkTypographyDialog: 中文排版规范化的确认前 diff 预览；
 * 6. UpdateNoticeDialog: 检测到新版本后的「本次更新内容」提示（同版本只提示一次）；
 * 7. McpBridgeDialogs: 本地 MCP 客户端的选区读取审批与替换评审（diff 预览 + 接受/放弃）；
 * 8. ExternalConflictDialog: 外部变更差异审阅。
 *
 * 除操作确认与命令面板（随时可能被唤起）外，其余窗口都只在对应状态 / 开关 / 异步检查结果
 * 出现时才挂载，因此一律按需加载：它们的代码（尤其行级 diff 渲染）不该压在首屏包体里。
 * 懒加载只推迟 chunk 拉取，不改变触发时机：上下文一到（计划就绪、真冲突、有待审提案）就渲染。
 */
export function DesktopModals() {
  const { confirmation, resolveConfirmation } = useConfirmationStore();
  const {
    isMdxComponentMenuOpen,
    closeMdxComponentMenu,
    isInsertTableDialogOpen,
    closeInsertTableDialog,
    isHistoryDrawerOpen,
    closeHistoryDrawer,
  } = useDocumentUiStore();
  const { showToast } = useToastStore();
  const {
    dispatchCommand,
    insertMdxComponent,
    insertTable,
    applyCjkTypography,
    resolveExternalConflict,
  } = useDesktopEditorActions();
  const cjkTypographyPlan = useCjkTypographyStore((state) => state.plan);
  const clearCjkTypographyPlan = useCjkTypographyStore((state) => state.clearPlan);
  const externalConflictReview = useExternalConflictStore((state) => state.review);
  const { settings, updateNotice, resolveUpdateNotice } = useAppSettings();
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  // 全局快捷键 Cmd/Ctrl+K 开关命令面板
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
      if (mod && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setIsCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      {/* 操作确认对话框 */}
      <ConfirmActionDialog confirmation={confirmation} onResolve={resolveConfirmation} />

      {/* 命令面板：统一的 UI 动作入口，分发至宿主 dispatchCommand */}
      <CommandPalette
        open={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        onRun={(commandId) => void dispatchCommand(commandId)}
        getShortcut={(commandId) => findCommandShortcut(commandId, settings.shortcuts)}
      />

      {/* MDX 组件插入面板 */}
      {isMdxComponentMenuOpen ? (
        <Suspense fallback={null}>
          <MdxComponentMenu
            open={isMdxComponentMenuOpen}
            plugins={runtime.mdxComponents.listInsertable()}
            onClose={closeMdxComponentMenu}
            onInsert={insertMdxComponent}
          />
        </Suspense>
      ) : null}

      {/* 插入表格对话框 */}
      {isInsertTableDialogOpen ? (
        <Suspense fallback={null}>
          <InsertTableDialog
            open={isInsertTableDialogOpen}
            onClose={closeInsertTableDialog}
            onConfirm={insertTable}
          />
        </Suspense>
      ) : null}

      {/* 中文排版规范化：确认前先看选区 diff，应用时才单事务落地 */}
      {cjkTypographyPlan ? (
        <Suspense fallback={null}>
          <CjkTypographyDialog
            plan={cjkTypographyPlan}
            onCancel={clearCjkTypographyPlan}
            onConfirm={applyCjkTypography}
          />
        </Suspense>
      ) : null}

      {/* 本地 MCP 桥：读取审批与替换评审（评审前绝不改文档） */}
      {settings.mcpBridge.enabled ? (
        <Suspense fallback={null}>
          <McpBridgeDialogs />
        </Suspense>
      ) : null}

      {/* 新版本提示：展示本次更新内容，关闭后同版本不再自动出现 */}
      {updateNotice ? (
        <Suspense fallback={null}>
          <UpdateNoticeDialog
            version={updateNotice.version}
            entry={updateNotice.entry}
            onResolve={(choice) => {
              void resolveUpdateNotice(choice, updateNotice.version);
            }}
          />
        </Suspense>
      ) : null}
      {/* 外部变更差异审阅：只有真冲突才出现，三个动作都不静默覆盖磁盘文件 */}
      {externalConflictReview ? (
        <Suspense fallback={null}>
          <ExternalConflictDialog
            review={externalConflictReview}
            onChoose={(choice) => void resolveExternalConflict(choice)}
          />
        </Suspense>
      ) : null}

      {/* 历史版本快照抽屉 */}
      {isHistoryDrawerOpen && (
        <Suspense fallback={null}>
          <HistoryDrawer
            open={isHistoryDrawerOpen}
            filePath={runtime.document.getSnapshot().filePath}
            onClose={closeHistoryDrawer}
            onShowToast={showToast}
          />
        </Suspense>
      )}
    </>
  );
}
