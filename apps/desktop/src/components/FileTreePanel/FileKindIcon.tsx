export const fileTreeIconClassName = "file-tree-item-icon size-[15px]";

interface FileKindIconProps {
  readonly kind: "markdown" | "asset";
  readonly name?: string;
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

export function FileKindIcon({ kind, name = "" }: FileKindIconProps) {
  const isMdx = kind === "markdown" && name.toLowerCase().endsWith(".mdx");
  const title = isMdx ? "MDX 文件" : kind === "markdown" ? "Markdown 文件" : "图片文件";

  return (
    <span className={fileTreeIconClassName} title={title} aria-label={title}>
      {kind === "asset" ? fileAssetGlyph : treeDocumentGlyph(isMdx)}
    </span>
  );
}
