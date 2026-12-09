import type { RecentFile } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts } from "../keyboard";

export interface WelcomeStateProps {
  readonly recentFiles: readonly RecentFile[];
  readonly onNewDocument: () => void;
  readonly onOpenDocument: () => void;
  readonly onOpenFolder: () => void;
  readonly onOpenRecent: (path: string) => void;
  /** 欢迎页品牌图；缺省时回退为朱砂墨点徽标 */
  readonly logoSrc?: string;
}

const kbdBadgeClassName =
  "rounded-[5px] bg-[var(--theme-surface)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-[var(--theme-muted)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_1px_rgba(0,0,0,0.04)]";

const primaryActionClassName =
  "inline-flex h-[34px] items-center justify-center rounded-[9px] border-0 bg-[var(--theme-primary-fill)] px-4 text-[13px] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_2px_8px_rgba(155,44,62,0.25)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] motion-reduce:transform-none";

const secondaryActionClassName =
  "inline-flex h-[34px] items-center gap-2 rounded-[9px] border-0 bg-[var(--theme-control-hover)] px-3 text-[13px] font-medium text-[var(--theme-text)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-active)] hover:text-[var(--theme-title)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] motion-reduce:transform-none";

export function WelcomeState({
  recentFiles,
  onNewDocument,
  onOpenDocument,
  onOpenFolder,
  onOpenRecent,
  logoSrc,
}: WelcomeStateProps) {
  const { t } = useTranslation();
  // 每个键独立成 keycap：拼成一个字符串会让 "Ctrl" + "Shift" + "O" 粘成 "CtrlShiftO"
  // （与命令面板、侧栏空态的单键徽章保持一致）。
  const openFileKeys = formatKeymapParts("Mod-o");
  const openFolderKeys = formatKeymapParts("Mod-Shift-o");

  return (
    <div className="flex flex-1 items-center justify-center px-8 pb-8 pt-14">
      <section className="w-full max-w-[490px]" aria-labelledby="welcome-title">
        <div className="mb-4 inline-flex items-center gap-2.5">
          {/* 徽标瓷片：干净纸面微块（`--theme-bg-muted` + 发丝环），不用玻璃令牌与重投影 */}
          <div
            className="grid size-[38px] shrink-0 place-items-center rounded-[11px] bg-[var(--theme-bg-muted)] ring-1 ring-[var(--theme-hairline)]"
            aria-hidden="true"
          >
            {logoSrc ? (
              <img
                src={logoSrc}
                alt=""
                width={24}
                height={24}
                aria-hidden
                className="size-6 rounded-[6px]"
              />
            ) : (
              <span className="block size-3.5 rounded-full bg-[var(--theme-primary)] shadow-[0_2px_8px_rgba(155,44,62,0.32)]" />
            )}
          </div>
          <h1
            id="welcome-title"
            className="m-0 font-[Georgia,'Songti_SC',serif] text-[22px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--theme-title)]"
          >
            <em className="font-medium italic">Ink</em>point
          </h1>
        </div>

        <p className="mb-5.5 mt-0 text-[14px] leading-[1.55] text-[var(--theme-muted)]">
          {t("editor.welcome.tagline")}
        </p>

        <div className="mb-6.5 flex flex-wrap items-center gap-2">
          <button type="button" className={primaryActionClassName} onClick={onNewDocument}>
            {t("editor.welcome.newDoc")}
          </button>
          <button type="button" className={secondaryActionClassName} onClick={onOpenDocument}>
            <span>{t("editor.welcome.openFile")}</span>
            <span className="inline-flex items-center gap-1">
              {openFileKeys.map((key) => (
                <kbd key={key} className={kbdBadgeClassName}>
                  {key}
                </kbd>
              ))}
            </span>
          </button>
          <button type="button" className={secondaryActionClassName} onClick={onOpenFolder}>
            <span>{t("editor.welcome.openFolder")}</span>
            <span className="inline-flex items-center gap-1">
              {openFolderKeys.map((key) => (
                <kbd key={key} className={kbdBadgeClassName}>
                  {key}
                </kbd>
              ))}
            </span>
          </button>
        </div>

        {recentFiles.length > 0 ? (
          <div>
            <h2 className="mb-1 mt-0 px-2.5 text-[11.5px] font-medium text-[var(--theme-control-subtle)]">
              {t("editor.welcome.recentFiles")}
            </h2>
            <ul className="m-0 list-none p-0">
              {recentFiles.slice(0, 5).map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-[9px] border-0 bg-transparent px-2.5 py-2 text-left transition-colors duration-120 hover:bg-[var(--theme-control-hover)]"
                    onClick={() => onOpenRecent(file.path)}
                    title={file.path}
                  >
                    <span className="min-w-0 truncate text-[13px] font-medium text-[var(--theme-title)]">
                      {file.name}
                    </span>
                    <small className="max-w-[55%] shrink-0 truncate font-mono text-xs text-[var(--theme-control-subtle)]">
                      {file.path}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="m-0 px-2.5 text-xs text-[var(--theme-control-subtle)]">
            {t("editor.welcome.localOnlyHint")}
          </p>
        )}
      </section>
    </div>
  );
}
