/**
 * @file LocalAiRuntimeNotices.tsx
 * @description
 * 本地推理运行时相关的老用户迁移提示（AI 设置页与写作偏好设置页）。
 * 与运行时专用 i18n 文案一起按需加载，不进入首屏启动包。
 */
import { ExclamationCircleIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  settingsCardClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import { registerLocalAiRuntimeTranslations } from "../../app/ai/local-ai-runtime-i18n";

registerLocalAiRuntimeTranslations();

type RuntimeTranslate = (key: string) => string;

function useRuntimeTranslate(): RuntimeTranslate {
  registerLocalAiRuntimeTranslations();
  const { t } = useTranslation();
  return t as unknown as RuntimeTranslate;
}

function scrollToRuntimeCard(): void {
  const card = document.getElementById("local-ai-runtime-card");
  if (card && typeof card.scrollIntoView === "function") {
    card.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

/** AI 设置页：已下载过本地模型但运行时不可用时，提示运行时拆分并提供「查看运行时」入口。 */
export function LocalAiRuntimeSplitNotice() {
  const translate = useRuntimeTranslate();
  return (
    <div
      className={`${settingsCardClassName} flex flex-wrap items-center justify-between gap-3 px-3.5 py-3`}
      role="status"
      data-local-ai-runtime-notice
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <ExclamationCircleIcon
          className="mt-0.5 size-4 shrink-0 text-[var(--theme-primary)]"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="m-0 text-[12px] leading-[1.5] text-[var(--theme-text)]">
            {translate("settings.ai.localRuntime.splitNotice")}
          </p>
        </div>
      </div>
      <button type="button" className={settingsSmallButtonClassName} onClick={scrollToRuntimeCard}>
        {translate("settings.ai.localRuntime.scrollToRuntimeAction")}
      </button>
    </div>
  );
}

/** 写作偏好设置页：启用风格学习且模型可用但运行时未安装时提示。 */
export function LocalAiRuntimeStyleLearningNotice() {
  const translate = useRuntimeTranslate();
  return (
    <div className={`${settingsCardClassName} ${settingsRowClassName}`} role="status">
      <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
        {translate("settings.ai.localRuntime.splitNotice")}
      </p>
    </div>
  );
}
