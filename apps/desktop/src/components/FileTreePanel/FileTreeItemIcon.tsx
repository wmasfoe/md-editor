import { DocumentIcon, DocumentTextIcon } from "@heroicons/react/24/outline";
import { cx } from "../../lib/cx";

export interface FileTreeItemIconProps {
  readonly kind: "markdown" | "asset";
  readonly name?: string;
  readonly isActive?: boolean;
}

/** MDX 与其他文档共用行颜色，同时保留折角内的代码标记。 */
export function FileTreeItemIcon({ kind, name = "", isActive = false }: FileTreeItemIconProps) {
  const isMdx = kind === "markdown" && name.toLowerCase().endsWith(".mdx");
  const title = isMdx ? "MDX 文件" : kind === "markdown" ? "Markdown 文件" : "图片文件";
  const className = cx(
    "file-tree-item-icon flex size-[15px] flex-none items-center justify-center",
    isActive && "text-[var(--file-tree-accent-ink,var(--theme-primary))]",
  );

  if (kind === "markdown") {
    return (
      <span className={cx(className, isMdx && "relative")} title={title} aria-label={title}>
        {isMdx ? (
          <>
            <DocumentIcon aria-hidden="true" />
            {/* 与文档轮廓共用 24 单位坐标系，给两侧括号留出独立的像素间距。 */}
            <svg viewBox="0 0 24 24" className="absolute inset-0" aria-hidden="true">
              <path d="m10.25 13-3 3 3 3m3.5-6 3 3-3 3" />
            </svg>
          </>
        ) : (
          <DocumentTextIcon aria-hidden="true" />
        )}
      </span>
    );
  }

  return (
    <span className={className} title={title} aria-label={title}>
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
        <rect
          x="2.5"
          y="2.5"
          width="11"
          height="11"
          rx="2"
          className="fill-[var(--theme-surface)] stroke-current stroke-[1.2]"
        />
        <circle cx="5.5" cy="5.5" r="1" className="fill-current" />
        <path
          d="M3.5 12l3.2-3.2 2.3 2.3 2-2 2.5 2.9"
          className="stroke-current stroke-[1.2] stroke-linecap-round stroke-linejoin-round"
        />
      </svg>
    </span>
  );
}
