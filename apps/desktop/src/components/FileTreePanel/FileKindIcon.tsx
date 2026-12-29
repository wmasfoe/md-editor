import { DocumentTextIcon } from "@heroicons/react/24/outline";
import { cx } from "../../lib/cx";

export interface FileKindIconProps {
  readonly kind: "markdown" | "asset";
  readonly name?: string;
  readonly isActive?: boolean;
}

/** MDX 与其他文档共用行颜色，同时保留折角内的代码标记。 */
export function FileKindIcon({ kind, name = "", isActive = false }: FileKindIconProps) {
  const isMdx = kind === "markdown" && name.toLowerCase().endsWith(".mdx");
  const title = isMdx ? "MDX 文件" : kind === "markdown" ? "Markdown 文件" : "图片文件";
  const className = cx(
    "file-tree-icon flex size-[15px] flex-none items-center justify-center",
    isActive && "text-[var(--sidebar-accent-ink,var(--theme-primary))]",
  );

  if (kind === "markdown") {
    return (
      <span className={className} title={title} aria-label={title}>
        {isMdx ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 2.25A1.25 1.25 0 0 1 4.75 1h5l3.75 3.75v8.5A1.25 1.25 0 0 1 12.25 14.5h-7.5A1.25 1.25 0 0 1 3.5 13.25v-11Z" />
            <path d="M9.75 1v3a.75.75 0 0 0 .75.75h3M6 7.5L4.8 8.7 6 9.9M10 7.5l1.2 1.2-1.2 1.2" />
          </svg>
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
