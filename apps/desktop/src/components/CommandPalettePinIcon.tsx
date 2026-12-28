export interface CommandPalettePinIconProps {
  /** 是否已置顶：置顶时主路径实心填充并保留针尖描边。 */
  readonly pinned: boolean;
}

/**
 * 命令面板置顶图钉图标（Lucide `pin` 同款路径，ISC License）。
 *
 * Heroicons 24/outline 没有图钉形状，这里沿用本地 SVG 封装，避免为一个图标新增依赖。
 * 两态共用同一路径与角度（不旋转）：
 * - 未置顶：不填充，仅用 `currentColor` 描边；
 * - 已置顶：钉帽/钉身路径 `fill="currentColor"`，针尖路径保持描边。
 * 颜色全部继承按钮 `currentColor`，由宿主按主题 token 提供，不在图标内硬编码。
 */
export function CommandPalettePinIcon({ pinned }: CommandPalettePinIconProps) {
  return (
    <svg
      aria-hidden="true"
      className="size-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* 针尖：两态均只描边，置顶填充不吞掉针尖 */}
      <path d="M12 17v5" />
      {/* 钉帽与钉身 */}
      <path
        d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
        fill={pinned ? "currentColor" : "none"}
      />
    </svg>
  );
}
