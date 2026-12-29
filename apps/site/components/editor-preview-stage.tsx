"use client";

import { DocumentTextIcon, FolderIcon } from "@heroicons/react/20/solid";
import { useI18n } from "../lib/i18n/context";

export function EditorPreviewStage() {
  const { t } = useI18n();
  const preview = t.editorPreview;

  return (
    <div
      id="preview-stage"
      className="site-preview overflow-hidden rounded-xl bg-surface text-left"
    >
      {/* macOS 风格红绿灯标题栏 */}
      <div className="flex h-10 shrink-0 items-center justify-between bg-surface-soft px-4">
        <div className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-[#ff5f57] ring-1 ring-black/10" />
          <span className="h-3 w-3 rounded-full bg-[#febc2e] ring-1 ring-black/10" />
          <span className="h-3 w-3 rounded-full bg-[#28c840] ring-1 ring-black/10" />
        </div>

        <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
          <span className="text-ink">Inkpoint</span>
          <span className="text-line-strong">/</span>
          <span>{preview.sampleFile}</span>
        </div>

        <div className="flex items-center text-xs font-medium text-muted">
          <span>WYSIWYG</span>
        </div>
      </div>

      {/* 编辑器双栏布局：微型文件侧栏 + 写作工作面 */}
      <div className="grid grid-cols-1 md:grid-cols-12">
        <div className="hidden bg-surface-soft/65 p-4 md:col-span-3 md:block">
          <p className="mb-2 text-xs font-medium text-muted">{preview.workspace}</p>
          <ul className="space-y-1 text-xs text-ink-soft">
            <li className="flex items-center gap-2 rounded-md px-2 py-1 text-muted">
              <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
              <span>essays</span>
            </li>
            <li className="flex items-center gap-2 rounded-md bg-surface px-2 py-1 font-medium text-ink">
              <DocumentTextIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{preview.sampleFile}</span>
            </li>
            <li className="flex items-center gap-2 rounded-md px-2 py-1 text-muted hover:bg-surface-soft">
              <DocumentTextIcon className="size-4 shrink-0" aria-hidden="true" />
              <span>architecture.mdx</span>
            </li>
            <li className="flex items-center gap-2 rounded-md px-2 py-1 text-muted hover:bg-surface-soft">
              <DocumentTextIcon className="size-4 shrink-0" aria-hidden="true" />
              <span>release-notes.md</span>
            </li>
          </ul>
        </div>

        <div className="min-w-0 overflow-hidden p-4 sm:p-6 md:col-span-9 md:p-8">
          <div className="prose max-w-none text-ink">
            <h2 className="font-sans text-xl font-medium tracking-tight text-ink sm:text-2xl">
              {t.hero.previewHeading}
            </h2>

            <blockquote className="my-3 border-l-2 border-accent/60 pl-3.5 text-sm italic text-muted">
              {preview.quote}
            </blockquote>

            <p className="text-[14px] leading-relaxed text-ink-soft sm:text-[15px]">
              {preview.description}
            </p>

            <div className="my-4 overflow-hidden rounded-xl bg-surface-soft/80 p-3 font-mono text-[12px] leading-relaxed text-ink-soft sm:text-[13px]">
              <div className="flex items-center justify-between pb-2 text-[11px] text-muted">
                <span>article.mdx</span>
                <span className="text-accent">Live Preview</span>
              </div>
              <div className="border-t border-line/60 pt-2 text-ink">
                <span className="text-accent">export const</span> meta = &#123; author:{" "}
                <span className="text-seal">&quot;Inkpoint&quot;</span> &#125;;
                <br />
                <span className="text-muted">&#60;</span>
                <span className="text-blot font-medium">Callout</span>
                <span className="text-muted">&#62;</span>
                {preview.calloutText}
                <span className="text-muted">&#60;/</span>
                <span className="text-blot font-medium">Callout</span>
                <span className="text-muted">&#62;</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
