import { useEffect, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { TocTarget } from "../types";
import "./OutlinePanel.css";

export interface OutlineItem {
  readonly id: string;
  readonly level: number;
  readonly text: string;
  readonly line: number;
}

export interface OutlinePanelProps {
  readonly outline: readonly OutlineItem[];
  readonly activeId?: string | null;
  readonly onJump: (target: Omit<TocTarget, "nonce">) => void;
}

export function OutlinePanel({ outline, activeId = null, onJump }: OutlinePanelProps) {
  const { t } = useTranslation();
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!activeId) {
      return;
    }

    // Keep the active section visible while the user scrolls the editor, but do
    // not steal page focus; this mirrors IDE outline behavior.
    activeItemRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  if (outline.length === 0) {
    return (
      <div className="px-4 py-3 text-[13px] text-[var(--theme-control-subtle)]">
        {t("editor.outline.empty")}
      </div>
    );
  }

  return (
    <nav
      className="outline-panel-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-14 pt-1"
      aria-label={t("editor.outline.navAria")}
    >
      {outline.map((item) => {
        const active = item.id === activeId;

        return (
          <button
            type="button"
            key={`${item.id}-${item.line}`}
            ref={active ? activeItemRef : undefined}
            aria-current={active ? "location" : undefined}
            className={classNames(
              // 背景只由互斥的状态分支给出（base 不带 `bg-*`）：无条件 `bg-transparent` 会压过无伪类的
              // 条件背景，`aria-current` 的当前项就拿不到 `--theme-primary-soft` 底胶囊（只读体检 #2）。
              // `hover:` / `focus-visible:` 变体特异性更高，保留在 base 里即可同时作用于两种状态。
              "mb-0.5 flex h-8 min-h-8 w-full min-w-0 items-center overflow-hidden rounded-lg border-0 pr-2.5 text-left text-[13px] leading-[1.35] transition-colors duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)] focus-visible:outline-none",
              active
                ? "bg-[var(--theme-primary-soft)] font-medium text-[var(--theme-primary)]"
                : "bg-transparent text-[var(--theme-control-text)]",
            )}
            style={{ paddingLeft: 10 + (item.level - 1) * 14 }}
            onClick={() => onJump({ line: item.line, level: item.level, text: item.text })}
            title={item.text}
          >
            <span className="min-w-0 flex-1 truncate">{item.text}</span>
          </button>
        );
      })}
    </nav>
  );
}

function classNames(...values: Array<string | false>): string {
  return values.filter(Boolean).join(" ");
}
