import { cx } from "../../lib/cx";

export const fileTreeIconClassName = "file-tree-item-icon size-[15px]";

export interface FileKindIconProps {
  readonly kind: "markdown" | "asset";
  readonly name?: string;
  readonly isActive?: boolean;
  readonly variant?: "tree" | "result";
}

const fileAssetGlyph = (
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
);

// Heroicons 24/outline 的折角轮廓由 MD 与 MDX 共用。
const documentOutline = (
  <path d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
);

/** 树行直接继承文字颜色，MDX 代码标记与文档轮廓共用坐标系。 */
function treeDocumentGlyph(isMdx: boolean) {
  return (
    <>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {documentOutline}
        {!isMdx && <path d="M8.25 15h7.5m-7.5 3H12" />}
      </svg>
      {isMdx && (
        <svg viewBox="0 0 24 24" className="absolute inset-0" aria-hidden="true">
          <path d="m10.25 13-3 3 3 3m3.5-6 3 3-3 3" />
        </svg>
      )}
    </>
  );
}

/**
 * 苹果 macOS 风格文件类型图标：
 * 1. Markdown (.md)：折角纸张与细密横线（Paper Document with Folded Dog-ear）；
 * 2. MDX (.mdx)：带有代码微标记与主题高亮；
 * 3. Asset (.png/.jpg)：微型相框与景物（Media Asset）；
 * 4. 活动打开状态（isActive）：跟随主题主色高亮。
 */
export function FileKindIcon({
  kind,
  name = "",
  isActive = false,
  variant = "result",
}: FileKindIconProps) {
  const isMdx = kind === "markdown" && name.toLowerCase().endsWith(".mdx");
  const title = isMdx ? "MDX 文件" : kind === "markdown" ? "Markdown 文件" : "图片文件";
  const inTree = variant === "tree";
  const highlighted = isMdx || isActive;
  const documentStroke = isMdx
    ? "stroke-[var(--theme-primary)] stroke-[1.25]"
    : "stroke-current stroke-[1.2]";

  return (
    <span
      className={
        inTree
          ? fileTreeIconClassName
          : cx(
              "file-tree-icon inline-flex h-4 w-4 flex-none items-center justify-center",
              !isMdx && "transition-colors",
              highlighted ? "text-[var(--theme-primary)]" : "text-[var(--theme-control-subtle)]",
              kind === "markdown" && !highlighted && "group-hover:text-[var(--theme-control-text)]",
            )
      }
      title={title}
      aria-label={title}
    >
      {kind === "asset" ? (
        fileAssetGlyph
      ) : inTree ? (
        treeDocumentGlyph(isMdx)
      ) : (
        <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
          <path
            d="M3.5 2.25A1.25 1.25 0 0 1 4.75 1h5l3.75 3.75v8.5A1.25 1.25 0 0 1 12.25 14.5h-7.5A1.25 1.25 0 0 1 3.5 13.25v-11Z"
            className={cx("fill-[var(--theme-surface)]", documentStroke)}
          />
          <path
            d="M9.75 1v3a.75.75 0 0 0 .75.75h3"
            className={cx(
              documentStroke,
              highlighted
                ? "fill-[var(--theme-primary-soft)]"
                : "fill-[var(--theme-control-hover)]",
            )}
          />
          {isMdx ? (
            <path
              d="M6 7.5L4.8 8.7 6 9.9M10 7.5l1.2 1.2-1.2 1.2"
              className="stroke-[var(--theme-primary)] stroke-[1.3] stroke-linecap-round stroke-linejoin-round"
            />
          ) : (
            <path
              d="M6 7.5h4M6 10h2.8"
              className="stroke-current stroke-[1.2] stroke-linecap-round"
            />
          )}
        </svg>
      )}
    </span>
  );
}
