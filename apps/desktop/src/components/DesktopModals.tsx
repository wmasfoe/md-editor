import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { ConfirmActionDialog, useEditorUiActions } from "@md-editor/app-ui";
import { useTranslation } from "@md-editor/i18n";
import { MdxComponentMenu } from "./MdxComponentMenu";
import { InsertTableDialog } from "./InsertTableDialog";
import { CommandPalette } from "./CommandPalette";
import { COMMAND_PALETTE_SHORTCUT } from "../app/settings/shortcuts/defaults";
import { matchesRuntimeKeymap } from "../lib/keyboard";
import { createTableMarkdown } from "../app/controller/table-markdown";
import { useDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { mdxComponents, runtime } from "../app/runtime/editor-runtime";
import { useConfirmationStore } from "../app/stores/confirmation-store";
import { useDocumentUiStore, type PendingBlockInsertion } from "../app/stores/document-ui-store";
import { useCjkTypographyStore } from "../app/stores/cjk-typography-store";
import { useExternalConflictStore } from "../app/stores/external-conflict-store";
import { useLinkUpdateStore } from "../app/stores/link-update-store";
import { useToastStore } from "../app/stores/toast-store";
import { useAppSettings } from "../app/settings-context";

import { createLazySurface } from "./LazySurface";
import type { UpdateNoticeDialogProps } from "./updates/UpdateNoticeDialog";

const UpdateNoticeDialog = createLazySurface(
  () => import("./updates/UpdateNoticeDialog").then((module) => module.UpdateNoticeDialog),
  (retry, props) => <UpdateNoticeLoadFailure {...props} retry={retry} />,
);

function UpdateNoticeLoadFailure({
  version,
  onResolve,
  retry,
}: UpdateNoticeDialogProps & { readonly retry: () => void }) {
  const { t } = useTranslation();
  return (
    <ConfirmActionDialog
      confirmation={{
        title: t("settings.updates.noticeTitle", { version: version ?? "" }),
        description: t("common.loadFailed"),
        confirmLabel: t("common.retry"),
        secondaryLabel: t("settings.updates.actions.updateNow"),
      }}
      onResolve={(choice) => {
        if (choice === "confirm") retry();
        else onResolve(choice === "secondary" ? "update" : "later");
      }}
    />
  );
}

const HistoryDrawer = lazy(() =>
  import("./history/HistoryDrawer").then((m) => ({ default: m.HistoryDrawer })),
);

// 本地 MCP 桥默认关闭：对话框只在开关打开后才按需加载，不占启动包体。
const McpBridgeDialogs = lazy(() =>
  import("./mcp/McpBridgeDialogs").then((m) => ({ default: m.McpBridgeDialogs })),
);

// 中文排版预览是低频窗口：只有在真的要审阅 diff 时才加载，
// 连同它用的行级 diff 实现一起，避免把预览代码压进首屏包体。
const CjkTypographyDialog = lazy(() =>
  import("./CjkTypographyDialog").then((m) => ({ default: m.CjkTypographyDialog })),
);

// 外部变更审阅只在真的发生冲突时出现：按需加载，连同它与版本历史抽屉共用的行级 diff
// 实现一起，不把这部分代码压在启动包体里。
const ExternalConflictDialog = lazy(() =>
  import("./ExternalConflictDialog").then((m) => ({ default: m.ExternalConflictDialog })),
);

// 链接修复清单只在用户点开「查看并修复链接」后出现：按需加载，与其余低频窗口一致。
const LinkUpdateDialog = lazy(() =>
  import("./LinkUpdateDialog").then((m) => ({ default: m.LinkUpdateDialog })),
);

/**
 * 查询命令当前生效的快捷键:用户在设置里的自定义覆盖优先,其次是内置 keymap。
 * 覆盖项的 id 与内置 keymap id 一致(见 command-bindings.ts),按 keymap id 合并。
 */
export function findCommandShortcut(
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
  // 显式解绑（`key: ""` 或纯空白）必须返回 undefined：用 `||` 回落到内置键会让命令面板
  // 继续显示旧按键，用户以为“解绑没生效”。只有“根本没有覆盖项”才看内置表。
  if (custom) {
    return custom.key.trim() || undefined;
  }
  return builtIn?.key || undefined;
}

/**
 * 桌面端全局模态弹窗与浮层管理组件。
 *
 * 聚合以下全局对话框：
 * 1. ConfirmActionDialog: 操作确认对话框（如覆盖保存、删除文件确认等）；
 * 2. CommandPalette: 命令面板，支持 Cmd/Ctrl+K 全局快捷键唤起，动作经由 dispatchCommand 分发；
 * 3. MdxComponentMenu: MDX 自定义组件插入菜单；
 * 4. InsertTableDialog: 插入表格行数列数配置对话框；
 * 5. McpBridgeDialogs: 本地 MCP 客户端的选区读取审批与替换评审（diff 预览 + 接受/放弃）；
 * 6. CjkTypographyDialog: 中文排版规范化的确认前 diff 预览；
 * 7. UpdateNoticeDialog: 检测到新版本后的「本次更新内容」提示（同版本只提示一次）；
 * 8. ExternalConflictDialog: 外部变更差异审阅（只有真冲突才出现，按需加载）；
 * 9. LinkUpdateDialog: 移动/改名后的链接修复清单（点开提示后才挂载，按需加载）。
 *
 * 除操作确认与命令面板（随时可能被唤起）外，其余窗口都只在对应状态出现时才挂载，
 * 因此可按需加载：它们的代码（尤其行级 diff 渲染）不该压在首屏包体里。
 * 懒加载只推迟 chunk 拉取，不改变触发时机：计划一就绪就渲染预览。
 */
export function DesktopModals() {
  const { confirmation, resolveConfirmation } = useConfirmationStore();
  const {
    pendingBlockInsertion,
    blockInsertionSequence,
    closeBlockInsertion,
    isHistoryDrawerOpen,
    closeHistoryDrawer,
  } = useDocumentUiStore();
  const mdxRequest = pendingBlockInsertion?.source === "mdx" ? pendingBlockInsertion : null;
  const tableRequest = pendingBlockInsertion?.source === "table" ? pendingBlockInsertion : null;
  const { showToast } = useToastStore();
  const { getRendererPorts } = useEditorUiActions();
  const {
    dispatchCommand,
    getCommandContext,
    insertBlock,
    applyCjkTypography,
    resolveExternalConflict,
  } = useDesktopEditorActions();
  const cjkTypographyPlan = useCjkTypographyStore((state) => state.plan);
  const clearCjkTypographyPlan = useCjkTypographyStore((state) => state.clearPlan);
  const externalConflictReview = useExternalConflictStore((state) => state.review);
  const linkUpdateDialogOpen = useLinkUpdateStore((state) => state.dialogOpen);
  const { settings, updateNotice, resolveUpdateNotice, togglePinnedCommand } = useAppSettings();
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  const closingBlock = useRef<{ request: PendingBlockInsertion; sequence: number } | null>(null);
  const closeInsertion = (request: PendingBlockInsertion) => {
    if (useDocumentUiStore.getState().pendingBlockInsertion !== request) return;
    closingBlock.current = { request, sequence: blockInsertionSequence };
    closeBlockInsertion(request);
  };

  useEffect(() => {
    const onReturnFocus = (event: FocusEvent) => {
      const closing = closingBlock.current;
      if (!closing) return;
      closingBlock.current = null;
      const current = useDocumentUiStore.getState();
      if (
        current.pendingBlockInsertion !== null ||
        current.blockInsertionSequence !== closing.sequence ||
        !(event.target instanceof HTMLElement) ||
        !event.target.matches(".cm-content")
      )
        return;
      const access = getRendererPorts();
      if (access.status !== "available") return;
      const selection = access.ports.getSelectionSnapshot();
      const { target } = closing.request;
      if (
        selection.clientId === target.clientId &&
        selection.documentGeneration === target.documentGeneration
      ) {
        // The modal returns DOM focus. Restore the editor's own DOM selection
        // before the browser's fallback caret can overwrite it. The live selection
        // may already have been mapped through a transaction.
        access.ports.focus();
      }
    };
    window.addEventListener("focusin", onReturnFocus, true);
    return () => window.removeEventListener("focusin", onReturnFocus, true);
  }, [getRendererPorts]);

  // 全局快捷键 Cmd/Ctrl+K 开关命令面板。
  // 必须走 `matchesRuntimeKeymap`（与 command-bindings.ts 的全部全局快捷键同一入口）：
  // 它按 Mod 同时接受 metaKey/ctrlKey 并过滤 IME 组字、Shift/Alt 误触，
  // 而 AppWindowChrome 的 isMacPlatform() 在非 Tauri（浏览器态 E2E、dev 预览）下恒为 true，
  // 会把 chord 错锁成 metaKey，导致 Linux/Windows 上 Ctrl+K 打不开面板。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && matchesRuntimeKeymap(event, COMMAND_PALETTE_SHORTCUT)) {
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
        getCommandContext={getCommandContext}
        pinnedCommandIds={settings.commandPalette.pinnedCommandIds}
        onTogglePinnedCommand={togglePinnedCommand}
      />

      {/* 每次请求都从新草稿开始，即使关闭与同来源重开合并到一次渲染。 */}
      <MdxComponentMenu
        key={`mdx-${blockInsertionSequence}`}
        open={mdxRequest !== null}
        plugins={mdxComponents.listInsertable()}
        onClose={() => {
          if (mdxRequest) closeInsertion(mdxRequest);
        }}
        onInsert={(plugin) =>
          mdxRequest !== null && insertBlock(mdxRequest, plugin.insert?.createSnippet() ?? "")
        }
      />

      {/* 插入表格对话框 */}
      <InsertTableDialog
        key={`table-${blockInsertionSequence}`}
        open={tableRequest !== null}
        onClose={() => {
          if (tableRequest) closeInsertion(tableRequest);
        }}
        onConfirm={(columns, rows) => {
          const markdown = createTableMarkdown(columns, rows);
          return tableRequest !== null && markdown !== null && insertBlock(tableRequest, markdown);
        }}
      />

      {/* 本地 MCP 桥：读取审批与替换评审（评审前绝不改文档） */}
      {settings.mcpBridge.enabled ? (
        <Suspense fallback={null}>
          <McpBridgeDialogs />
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

      {/* 新版本提示：展示本次更新内容，关闭后同版本不再自动出现 */}
      {updateNotice ? (
        <UpdateNoticeDialog
          key={updateNotice.version}
          version={updateNotice.version}
          entry={updateNotice.entry}
          onResolve={(choice) => {
            void resolveUpdateNotice(choice, updateNotice.version);
          }}
        />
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
      {/* 链接修复清单：点开提示后才挂载；应用成功收窗，取消/忽略放弃队列 */}
      {linkUpdateDialogOpen ? (
        <Suspense fallback={null}>
          <LinkUpdateDialog />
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
