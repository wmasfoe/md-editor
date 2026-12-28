import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts } from "@md-editor/app-ui";
import type { CommandContext, CommandDescriptor } from "@md-editor/core";
import { runtime } from "../app/runtime/editor-runtime";
import { useDocumentEditLocked, useDocumentSnapshot } from "../app/document-store";
import { useOptionalDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";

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
}

interface PaletteItem {
  readonly command: CommandDescriptor;
  readonly title: string;
  readonly group: string;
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
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLUListElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 面板每次打开时重置搜索与选中项(避免残留上次状态)
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      // 打开后聚焦输入框(HeadlessUI 的 initialFocus 需要 stable ref,这里用微任务兜底)
      const frame = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [open]);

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

  // 按 title + keywords 过滤(大小写不敏感)
  const items = useMemo<readonly PaletteItem[]>(() => {
    const needle = query.trim().toLowerCase();
    const mapped = allCommands.map((command) => ({
      command,
      title: getCommandTitle(command),
      group: getCommandGroup(command.group),
    }));

    if (!needle) {
      return mapped;
    }

    return mapped.filter(
      ({ command, title }) =>
        title.toLowerCase().includes(needle) ||
        command.title.toLowerCase().includes(needle) ||
        command.id.toLowerCase().includes(needle) ||
        (command.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(needle)),
    );
  }, [allCommands, getCommandGroup, getCommandTitle, query]);

  // 选中项越界保护(过滤结果变少时回退到最后一项)
  useEffect(() => {
    if (activeIndex >= items.length && items.length > 0) {
      setActiveIndex(items.length - 1);
    }
  }, [activeIndex, items.length]);

  const handleRun = useCallback(
    (commandId: string) => {
      onClose();
      void onRun(commandId);
    },
    [onClose, onRun],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => Math.min(index + 1, items.length - 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => Math.max(index - 1, 0));
      } else if (event.key === "Enter") {
        event.preventDefault();
        const item = items[activeIndex];
        if (item) {
          handleRun(item.command.id);
        }
      }
    },
    [activeIndex, handleRun, items],
  );

  // 分组展示:按 group 顺序(registry 已按 group 排序),组内保持原顺序;
  // 每组的 start 记录全局扁平索引起点,供 ↑/↓ 导航与选中高亮定位
  const groups = useMemo(() => {
    const order: string[] = [];
    const byGroup = new Map<string, PaletteItem[]>();
    for (const item of items) {
      let bucket = byGroup.get(item.group);
      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        order.push(item.group);
      }
      bucket.push(item);
    }
    let offset = 0;
    return order.map((group) => {
      const groupItems = byGroup.get(group) ?? [];
      const start = offset;
      offset += groupItems.length;
      return { group, groupItems, start };
    });
  }, [items]);

  return (
    // Dialog 自身占满视口(否则内部 fixed 容器不占布局空间,外层 div 高度为 0,
    // 无障碍/自动化判定会把整个面板当作不可见)
    <Dialog open={open} onClose={onClose} className="fixed inset-0 z-[70]">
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
                setQuery(event.target.value);
                setActiveIndex(0);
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
          <ul ref={listRef} className="max-h-[min(52vh,420px)] overflow-y-auto p-1.5">
            {groups.length === 0 ? (
              <li className="px-4 py-6 text-center text-[13px] text-[var(--theme-muted)]">
                {t("commandPalette.empty")}
              </li>
            ) : (
              groups.map(({ group, groupItems, start }) => (
                <li key={group}>
                  <div className="px-2.5 pb-1 pt-2.5 text-[11.5px] font-medium text-[var(--theme-muted)]">
                    {group}
                  </div>
                  <ul>
                    {groupItems.map((item, groupIndex) => {
                      // 组内索引 + 组起点 = 全局扁平索引,供 ↑/↓ 导航定位
                      const flat = start + groupIndex;
                      const active = flat === activeIndex;
                      return (
                        <li key={item.command.id}>
                          <button
                            type="button"
                            className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] ${
                              active
                                ? "bg-[var(--theme-primary-soft)] font-medium text-[var(--theme-primary)]"
                                : "text-[var(--theme-text)] hover:bg-[var(--theme-control-hover)]"
                            }`}
                            onMouseEnter={() => setActiveIndex(flat)}
                            onClick={() => handleRun(item.command.id)}
                          >
                            <span className="truncate">{item.title}</span>
                            {/* 快捷键以 keycap 展示;没有快捷键的命令右侧留空,不暴露内部命令 id */}
                            <ShortcutKeycaps keymap={getShortcut?.(item.command.id)} />
                          </button>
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
