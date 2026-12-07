/**
 * @file GraphTitleBarActions.tsx
 * @description 图谱界面右上角的唯一动作：「返回正文」。
 *
 * 图谱占据主编辑区时，文档相关的标题栏微件（字数、大纲、导出）都不再适用：
 * 保留它们只会让人以为仍在编辑文档。这里只留退出路径，位置与设计草图的
 * 「← 返回正文」一致，且常驻可见（不是悬停才出现）。
 */

import { ArrowLeftIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";

export function GraphTitleBarActions({ onBack }: { readonly onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="flex h-7 items-center gap-1.5 rounded-lg border border-transparent bg-transparent px-2 text-[12px] leading-none text-[var(--theme-control-text)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-3.5 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
      onClick={onBack}
    >
      <ArrowLeftIcon aria-hidden="true" />
      {t("graph.backToDocument")}
    </button>
  );
}
