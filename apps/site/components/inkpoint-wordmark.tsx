type InkpointWordmarkProps = {
  size?: "nav" | "hero";
  className?: string;
};

/** Fraunces letters are softened with ink wash. The original ink blot is a separate shape. */
export function InkpointWordmark({ size = "nav", className }: InkpointWordmarkProps) {
  return (
    <span className={["inkpoint-wordmark", className].filter(Boolean).join(" ")} data-size={size}>
      <span className="inkpoint-wordmark-letters" aria-hidden>
        <span className="ink-wash italic">Ink</span>
        <span className="ink-wash">P</span>
        <svg aria-hidden viewBox="0 0 32 36" className="inkpoint-blot">
          <path d="M16.2 2.2c5.6.2 11.4 3.7 12.3 9.6 1.1 6.9-3.4 12.8-9.2 15.5-3.3 1.5-7.8 2.1-11.4.3C3.8 25.4 1.4 19.4 2.7 13.2 4 6.6 10.2 2 16.2 2.2Z" />
        </svg>
        <span className="ink-wash">int</span>
      </span>
      <span className="sr-only">Inkpoint</span>
      {size === "hero" && (
        <span aria-hidden className="inkpoint-seal" lang="zh-CN">
          <span>墨</span>
          <span>点</span>
        </span>
      )}
    </span>
  );
}
