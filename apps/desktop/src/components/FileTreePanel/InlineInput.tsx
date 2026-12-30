import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import { isComposingKeyboardEvent } from "../../lib/keyboard";

export interface InlineInputCommitSource {
  /** 键盘 Enter 提交（确认后焦点回到重命名/新建结果行）。 */
  readonly kind: "keyboard" | "blur";
  readonly input: HTMLInputElement;
}

export interface InlineInputProps {
  readonly defaultValue: string;
  readonly paddingLeft: number;
  readonly action?: "rename" | "newFile" | "newFolder";
  readonly canAutoFocus?: () => boolean;
  readonly onCommit: (name: string, source: InlineInputCommitSource) => void | Promise<void>;
  readonly onCancel: () => void;
}

/**
 * 树内行内编辑输入框（重命名 / 新建）：
 * 1. 挂载即聚焦并自动选中文件名主干（保留扩展名）；
 * 2. Enter 提交、Escape 取消，每个编辑会话最多 settle 一次（Enter 后紧跟的
 *    blur 不会二次提交，Escape 取消后的失焦也不会误触发保存）；
 * 3. IME 组字期间不处理 Enter/Escape，交给输入法先消费候选与取消；
 * 4. Escape 阻止冒泡/默认行为，避免连带关闭窄窗抽屉或触发外层快捷键。
 */
export function InlineInput({
  defaultValue,
  paddingLeft,
  action = "rename",
  canAutoFocus,
  onCommit,
  onCancel,
}: InlineInputProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  const composingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const canAutoFocusOnMount = useRef(canAutoFocus);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || canAutoFocusOnMount.current?.() === false) return;
    el.focus();
    // 自动选中主干文件名（排除 .md / .mdx 等后缀）
    const dotIndex = el.value.lastIndexOf(".");
    el.setSelectionRange(0, dotIndex > 0 ? dotIndex : el.value.length);
  }, []);

  const settle = (kind: "commit" | "cancel", source: "keyboard" | "blur" = "blur") => {
    if (settledRef.current) return;
    settledRef.current = true;
    if (kind === "cancel") {
      onCancel();
      return;
    }
    const input = inputRef.current;
    if (!input) return;
    const commit = onCommit(input.value, { kind: source, input });
    if (commit) {
      setPending(true);
      const finish = () => {
        settledRef.current = false;
        setPending(false);
      };
      void commit.then(finish, finish);
    }
  };

  return (
    <div className="flex h-8 min-h-8 items-center pr-2" style={{ paddingInlineStart: paddingLeft }}>
      <input
        ref={inputRef}
        type="text"
        data-file-tree-inline-input=""
        aria-label={t(`fileTree.contextMenu.${action}`)}
        readOnly={pending}
        defaultValue={defaultValue}
        className="h-6 w-full min-w-0 rounded-md border border-[var(--theme-primary)] bg-[var(--theme-surface)] px-2 text-[13px] leading-tight text-[var(--theme-title)] ring-2 ring-[var(--theme-primary-soft)] outline-none"
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onBlur={() => {
          // 失焦提交沿用原有行内编辑语义；取消/已提交后的会话由 settledRef 拦下。
          settle("commit");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          // Keep candidate acceptance/cancellation in the IME without closing the drawer.
          event.stopPropagation();
          if (composingRef.current || isComposingKeyboardEvent(event.nativeEvent)) {
            return;
          }
          event.preventDefault();
          if (event.repeat) return;
          settle(event.key === "Enter" ? "commit" : "cancel", "keyboard");
        }}
      />
    </div>
  );
}
