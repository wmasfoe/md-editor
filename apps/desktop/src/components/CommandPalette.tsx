import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts } from "@md-editor/app-ui";
import type { CommandContext, CommandDescriptor } from "@md-editor/core";
import { runtime } from "../app/runtime/editor-runtime";
import { useDocumentEditLocked, useDocumentSnapshot } from "../app/document-store";
import { useOptionalDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { CommandPalettePinIcon } from "./CommandPalettePinIcon";

const NO_PINS: readonly string[] = [];

export interface CommandPaletteProps {
  /** 面板是否打开(由 Ctrl+K 等快捷键驱动) */
  readonly open: boolean;
  /** 关闭请求(面板自身不直接改全局状态,统一走此回调) */
  readonly onClose: () => void;
  /** 执行命令(走宿主 dispatchCommand,命令逻辑不在此复制) */
  readonly onRun: (commandId: string) => void | Promise<void>;
  /**
   * 查询命令当前生效的快捷键(keymap 字符串,如 `Mod-Shift-B`)。
   * 由宿主合并内置 keymap 与用户自定义覆盖后提供;没有快捷键返回 undefined。
   */
  readonly getShortcut?: (commandId: string) => string | undefined;
  /**
   * 当前真实命令上下文（document + command actions）；不传时尝试从
   * DesktopEditorActionsContext 读取，脱离桌面 Provider 时才回退为空 actions。
   */
  readonly getCommandContext?: () => CommandContext;
  /**
   * 已固定命令的稳定 ID（按用户固定先后顺序）。由宿主注入并负责持久化；
   */
  readonly pinnedCommandIds?: readonly string[];
  /** 固定/取消固定请求；宿主负责持久化，面板只发一次请求。 */
  readonly onTogglePinnedCommand?: (commandId: string) => void;
}

interface PaletteItem {
  readonly command: CommandDescriptor;
  readonly title: string;
  readonly group: string;
}

interface PaletteGroup {
  readonly key: string;
  readonly label: string;
  readonly groupItems: readonly PaletteItem[];
}

/**
 * 命令面板(G007 P3-9 统一 UI 入口)。
 *
 * 数据源 = editor runtime 的 CommandRegistry(单一事实来源,不复制命令逻辑):
 * - 列表:`runtime.commands.listAvailable(context, "command-palette")` 按 when 过滤 + 分组排序;
 * - 执行:回调给宿主 `dispatchCommand`,由宿主构建完整 actions 上下文。
 *
 * 交互:输入框搜索(title + keywords,大小写不敏感)、↑/↓ 导航、Enter 执行、
 * Escape 关闭(HeadlessUI Dialog 内置)、点击执行、空态提示。
 *
 * 固定命令（B2）：
 * - 空查询时在原有分组前增加「已固定」分组，严格按用户固定先后顺序展示；
 *   原分组中的重复项移除，无可展示固定项时不渲染空标题；
 * - 输入查询后沿用原过滤与分组，不把固定项提到前面，也不做相关性重排；
 * - 固定列表只保存稳定命令 ID；当前不可用（缺失/锁定/卸载）的命令不展示，
 *   也不因固定而绕过 `when` 可用性；命令恢复可用后自动重新出现；
 * - 固定按钮与命令按钮是兄弟节点（不嵌套交互元素），点击/键盘切换不会执行命令、
 *   关闭面板或夺走搜索输入焦点。
 */
export function CommandPalette(props: CommandPaletteProps) {
  // Closed palettes stay inert: no document subscription, no command availability
  // recomputation, and no dialog tree mounted until the host opens them.
  return props.open ? <CommandPaletteContent {...props} /> : null;
}

function CommandPaletteContent({
  open,
  onClose,
  onRun,
  getShortcut,
  getCommandContext,
  pinnedCommandIds = NO_PINS,
  onTogglePinnedCommand,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const optionalActions = useOptionalDesktopEditorActions();
  const resolveCommandContext = getCommandContext ?? optionalActions?.getCommandContext;
  const registryVersion = useSyncExternalStore(
    runtime.commands.subscribe,
    () => runtime.commands.version,
    () => runtime.commands.version,
  );
  const documentSnapshot = useDocumentSnapshot();
  const documentEditLocked = useDocumentEditLocked();
  const [query, setQuery] = useState("");
  // 活动命令用稳定 ID 记录：固定/取消固定、可用性变化或分组重排后，
  // 只要命令仍在列表中就继续高亮同一命令；Enter 永远执行当前高亮的这条。
  const [activeCommandId, setActiveCommandId] = useState<string | null>(null);
  const lastActiveIndexRef = useRef(0);
  const executedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeButton = useRef<HTMLButtonElement | null>(null);
  const revealActive = useRef(false);

  useEffect(() => {
    // Headless UI can skip initial focus on touch devices. Keep search ready on open.
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const pinnedIdSet = useMemo(() => new Set(pinnedCommandIds), [pinnedCommandIds]);

  // 从 registry 拉取可用命令(placement = command-palette)。
  // 列表与派发必须用同一份真实 context 判定 when + handler 可用性；命令注册/卸载、
  // 文档变化、actions 变化或面板重新打开都会重新求值，避免缓存过期可用性。
  const allCommands = useMemo(() => {
    // 这些值只作为刷新触发器：可用性必须直接读取当前的 runtime 文档/注册表，
    // 但快照、注册表版本、面板打开态或 actions 变化时都必须重新求值。
    void documentSnapshot;
    void documentEditLocked;
    void open;
    void registryVersion;
    const context = resolveCommandContext
      ? resolveCommandContext()
      : { document: runtime.document, actions: {} };
    return runtime.commands.listAvailable(context, "command-palette");
  }, [documentSnapshot, documentEditLocked, open, registryVersion, resolveCommandContext]);

  const getCommandTitle = useCallback(
    (command: CommandDescriptor): string => {
      const translate = t as (key: string, options?: { defaultValue?: string }) => string;
      return translate(`commands.titles.${command.id}`, { defaultValue: command.title });
    },
    [t],
  );

  const getCommandGroup = useCallback(
    (rawGroup?: string): string => {
      if (!rawGroup) return t("commands.groups.other");
      const groupKeyMap: Record<string, string> = {
        文件: "file",
        编辑: "edit",
        视图: "view",
        插入: "insert",
        AI: "ai",
        设置: "settings",
        工具: "tools",
        格式: "format",
        Blocks: "blocks",
      };
      const key = groupKeyMap[rawGroup] ?? rawGroup.toLowerCase();
      const translate = t as (key: string, options?: { defaultValue?: string }) => string;
      return translate(`commands.groups.${key}`, { defaultValue: rawGroup });
    },
    [t],
  );

  const allItems = useMemo<readonly PaletteItem[]>(
    () =>
      allCommands.map((command) => ({
        command,
        title: getCommandTitle(command),
        group: getCommandGroup(command.group),
      })),
    [allCommands, getCommandGroup, getCommandTitle],
  );

  const needle = query.trim().toLowerCase();

  // 按 title + keywords 过滤(大小写不敏感)；查询态完全沿用原规则与顺序。
  const filteredItems = useMemo<readonly PaletteItem[]>(() => {
    if (!needle) return allItems;
    return allItems.filter(
      ({ command, title }) =>
        title.toLowerCase().includes(needle) ||
        command.title.toLowerCase().includes(needle) ||
        command.id.toLowerCase().includes(needle) ||
        (command.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(needle)),
    );
  }, [allItems, needle]);

  const groups = useMemo<readonly PaletteGroup[]>(() => {
    const result: PaletteGroup[] = [];
    if (!needle && pinnedIdSet.size > 0) {
      const available = new Map(allItems.map((item) => [item.command.id, item]));
      const pinned: PaletteItem[] = [];
      for (const id of pinnedIdSet) {
        const item = available.get(id);
        if (!item) continue;
        pinned.push(item);
      }
      if (pinned.length > 0) {
        result.push({ key: "pinned", label: t("commandPalette.pinned"), groupItems: pinned });
      }
    }

    const byGroup = new Map<string, PaletteItem[]>();
    for (const item of filteredItems) {
      if (!needle && pinnedIdSet.has(item.command.id)) continue;
      let group = byGroup.get(item.group);
      if (!group) {
        group = [];
        byGroup.set(item.group, group);
        result.push({ key: `group:${item.group}`, label: item.group, groupItems: group });
      }
      group.push(item);
    }
    return result;
  }, [allItems, filteredItems, needle, pinnedIdSet, t]);

  const orderedItems = useMemo(() => groups.flatMap((group) => group.groupItems), [groups]);

  const matchedIndex = orderedItems.findIndex((item) => item.command.id === activeCommandId);
  const activeIndex =
    matchedIndex < 0 ? Math.min(lastActiveIndexRef.current, orderedItems.length - 1) : matchedIndex;
  const activeItem = orderedItems[activeIndex];
  const activeId = activeItem?.command.id ?? null;

  useLayoutEffect(() => {
    // Retain the active ID through reordering. If unavailable, settle on a nearby row.
    lastActiveIndexRef.current = Math.max(0, activeIndex);
    if (activeId !== activeCommandId) setActiveCommandId(activeId);
    if (revealActive.current) activeButton.current?.scrollIntoView?.({ block: "nearest" });
    revealActive.current = false;
  }, [activeCommandId, activeId, activeIndex, groups]);

  const handleRun = useCallback(
    (commandId: string) => {
      // Enter / 点击在关闭前可能连发；保证一次交互只执行一次。
      if (executedRef.current) return;
      executedRef.current = true;
      onClose();
      void onRun(commandId);
    },
    [onClose, onRun],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // 输入法组字期间方向键/回车属于候选词选择，不能被面板导航/执行抢走。
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        const index = Math.max(0, Math.min(activeIndex + step, orderedItems.length - 1));
        const target = orderedItems[index];
        if (target && target !== activeItem) {
          revealActive.current = true;
          setActiveCommandId(target.command.id);
        }
      } else if (event.key === "Enter") {
        event.preventDefault();
        // A held Enter can repeat into the input after activating a pin button.
        if (!event.repeat && activeItem) handleRun(activeItem.command.id);
      }
    },
    [activeIndex, activeItem, handleRun, orderedItems],
  );

  return (
    // Dialog 自身占满视口(否则内部 fixed 容器不占布局空间,外层 div 高度为 0,
    // 无障碍/自动化判定会把整个面板当作不可见)
    <Dialog open={open} onClose={onClose} initialFocus={inputRef} className="fixed inset-0 z-[70]">
      <DialogBackdrop className="fixed inset-0 bg-[rgba(18,16,14,0.24)]" />
      <div className="fixed inset-0 grid place-items-start justify-center pt-[12vh]">
        <DialogPanel className="ink-glass-surface w-[min(520px,calc(100vw-2rem))] overflow-hidden rounded-2xl border-0 animate-[ink-pop-in_100ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none">
          {/* 搜索输入框 */}
          <div className="flex items-center gap-2.5 border-b border-[var(--theme-hairline)] px-4 py-3">
            <svg
              aria-hidden="true"
              className="size-4 shrink-0 text-[var(--theme-muted)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => {
                revealActive.current = true;
                setQuery(event.target.value);
                setActiveCommandId(null);
                lastActiveIndexRef.current = 0;
              }}
              onKeyDown={handleKeyDown}
              placeholder={t("commandPalette.placeholder")}
              aria-label={t("commandPalette.searchAria", { defaultValue: "命令搜索" })}
              className="w-full bg-transparent text-sm text-[var(--theme-title)] outline-none placeholder:text-[var(--theme-muted)]"
            />
            <kbd className="shrink-0 rounded-[5px] bg-[var(--theme-surface)] px-1.5 py-0.5 font-mono text-[11px] leading-[1.2] text-[var(--theme-muted)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_1px_rgba(0,0,0,0.04)]">
              Esc
            </kbd>
          </div>

          {/* 命令列表(分组) */}
          <ul className="max-h-[min(52vh,420px)] overflow-x-hidden overflow-y-auto p-1.5">
            {groups.length === 0 ? (
              <li className="px-4 py-6 text-center text-[13px] text-[var(--theme-muted)]">
                {t("commandPalette.empty")}
              </li>
            ) : (
              groups.map(({ key, label, groupItems }) => (
                <li key={key} data-command-group={key}>
                  <div className="px-2.5 pb-1 pt-2.5 text-[11.5px] font-medium text-[var(--theme-muted)]">
                    {label}
                  </div>
                  <ul>
                    {groupItems.map((item) => {
                      const active = item === activeItem;
                      const isPinned = pinnedIdSet.has(item.command.id);
                      return (
                        <li
                          key={item.command.id}
                          className={`command-palette-row flex items-center rounded-lg pr-1 ${
                            active
                              ? "bg-[var(--theme-primary-soft)] font-medium text-[var(--theme-title)]"
                              : "text-[var(--theme-text)] hover:bg-[var(--theme-control-hover)]"
                          }`}
                          onPointerMove={(event) => {
                            // Reparenting a row can change the hover target under a stationary mouse.
                            if (event.pointerType === "mouse") setActiveCommandId(item.command.id);
                          }}
                        >
                          <button
                            ref={active ? activeButton : undefined}
                            type="button"
                            data-command-id={item.command.id}
                            data-command-active={active ? "true" : "false"}
                            className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-primary)]"
                            onClick={() => handleRun(item.command.id)}
                          >
                            <span className="truncate">{item.title}</span>
                            {/* 快捷键以 keycap 展示;没有快捷键的命令右侧留空,不暴露内部命令 id */}
                            <ShortcutKeycaps keymap={getShortcut?.(item.command.id)} />
                          </button>
                          {onTogglePinnedCommand && (
                            <button
                              type="button"
                              data-command-palette-pin={item.command.id}
                              aria-pressed={isPinned}
                              aria-label={t("commandPalette.pinCommand", { title: item.title })}
                              className={`command-palette-pin grid size-7 shrink-0 place-items-center rounded-md border-0 bg-transparent hover:bg-[var(--theme-control-hover)] active:bg-[var(--theme-control-active)] motion-safe:active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] ${
                                isPinned
                                  ? "text-[var(--theme-primary)]"
                                  : "text-[var(--theme-control-subtle)]"
                              }`}
                              onMouseDown={(event) => {
                                // 鼠标按下不把焦点从搜索框抢走，用户可以继续输入。
                                event.preventDefault();
                              }}
                              onClick={() => {
                                // Reparenting a focused pin would drop focus. Return to search before
                                // moving the row, without changing its text or selection.
                                if (document.activeElement !== inputRef.current) {
                                  inputRef.current?.focus({ preventScroll: true });
                                }
                                if (!needle) revealActive.current = true;
                                onTogglePinnedCommand(item.command.id);
                              }}
                            >
                              <CommandPalettePinIcon pinned={isPinned} />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))
            )}
          </ul>

          {/* 底部提示 */}
          <div className="flex items-center gap-3 border-t border-[var(--theme-hairline)] px-4 py-2 text-[11px] text-[var(--theme-muted)]">
            <span>{t("commandPalette.navigate")}</span>
            <span>{t("commandPalette.run")}</span>
            <span className="ml-auto tabular-nums">
              {t("commandPalette.commandCount", { count: allCommands.length })}
            </span>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

/** 命令右侧的快捷键 keycap 组;无快捷键时不渲染 */
function ShortcutKeycaps({ keymap }: { readonly keymap: string | undefined }) {
  if (!keymap) {
    return null;
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      {formatKeymapParts(keymap).map((part, index) => (
        <kbd
          key={`${part}-${index}`}
          className="min-w-5 rounded-[5px] bg-[var(--theme-surface)] px-1.5 py-0.5 text-center font-mono text-[11px] leading-[1.2] text-[var(--theme-muted)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_1px_rgba(0,0,0,0.04)]"
        >
          {part}
        </kbd>
      ))}
    </span>
  );
}
