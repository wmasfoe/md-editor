import { getCurrentLocale } from "@md-editor/i18n";
import { exportMarkdown } from "../lib/export-helper";
import type { RecoveryCopy } from "../lib/web-recovery";

// Web 专有的会话恢复提示，跟随宿主当前语言，不改变共享翻译接口。
const labels = {
  en: {
    copies: "Unsaved copies",
    conflict: "File changed or could not be verified",
    warning: "These copies disappear when you reload or close this tab. Export them first.",
    action: "Export copy",
  },
  zh: {
    copies: "未保存的副本",
    conflict: "文件已更改或无法核实",
    warning: "刷新或关闭标签页后，副本将丢失。请提前导出。",
    action: "导出副本",
  },
  "zh-Hant": {
    copies: "未儲存的副本",
    conflict: "檔案已變更或無法核實",
    warning: "重新整理或關閉分頁後，副本將遺失。請先匯出。",
    action: "匯出副本",
  },
  ja: {
    copies: "未保存のコピー",
    conflict: "ファイルが変更されたか、確認できません",
    warning: "このタブを再読み込みするか閉じるとコピーは失われます。先に書き出してください。",
    action: "コピーを書き出す",
  },
};

export function WebRecoveryCopies({ copies }: { copies: readonly RecoveryCopy[] }) {
  const text = labels[getCurrentLocale()];
  const conflict = copies.some((copy) => copy.conflict);
  return (
    <details
      className="pointer-events-auto max-w-full rounded-xl bg-[var(--theme-surface)] px-3 py-1 text-[13px] text-[var(--theme-title)] shadow-[var(--theme-shadow)]"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      <summary
        role="button"
        className="cursor-pointer rounded-lg px-1 py-2 hover:bg-[var(--theme-hover)] focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)]"
      >
        <span aria-live="polite">
          {conflict && text.conflict + " · "}
          {text.copies} ({copies.length})
        </span>
      </summary>
      <div role="region" aria-label={text.copies}>
        <p className="max-w-sm px-1 py-1 text-[var(--theme-text)]">{text.warning}</p>
        <div className="max-h-[30vh] overflow-x-hidden overflow-y-auto p-1">
          {/* 按保存顺序追加，键盘用户可以继续按 Tab 取回下一份副本。 */}
          {copies
            .toSorted((a, b) => a.sequence - b.sequence)
            .map((copy) => {
              const origin = copy.origin.replace(/^\//, "");
              const destination = copy.destination?.replace(/^\//, "");
              const label = [origin, destination].filter(Boolean).join(" → ");
              return (
                <div role="group" key={copy.sequence} aria-label={`${label} #${copy.sequence}`}>
                  <button
                    type="button"
                    className="block min-h-8 w-full cursor-pointer rounded-lg px-2 text-left [overflow-wrap:anywhere] hover:bg-[var(--theme-hover)] active:bg-[var(--theme-control-active)] motion-safe:active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)]"
                    onClick={() =>
                      exportMarkdown(copy.markdown, `${copy.name}-recovery-${copy.sequence}.md`)
                    }
                  >
                    {text.action} · <bdi>{label}</bdi> #{copy.sequence}
                  </button>
                </div>
              );
            })}
        </div>
      </div>
    </details>
  );
}
