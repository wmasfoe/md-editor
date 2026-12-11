import { useEffect } from "react";

/**
 * 「浮层可用区上缘」的 CSS 变量名。
 *
 * 宿主（桌面壳）把自绘顶栏占用的高度写进这个变量，`document.body` 级浮层
 * （编辑器媒体查看器等，见 `packages/editor/src/media-viewer/styles.ts`）据此避让；
 * Web 版不写，浮层按默认 `0px` 贴视口顶端，行为不变。
 */
export const EDITOR_OVERLAY_TOP_INSET_VAR = "--editor-overlay-top-inset";

/** 自绘顶栏高度（与 `AppTitleBar` 的 `h-11` 工具类保持一致，改动时必须同步）。 */
export const OVERLAY_TITLE_BAR_HEIGHT_PX = 44;

/**
 * 把浮层避让值写到根节点。
 *
 * 必须写 `document.documentElement`：媒体查看器挂在 `document.body` 上，
 * 只有根节点才是它的祖先。写在 React 组件树上（例如 `<main style>`）不生效。
 */
export function useEditorOverlayTopInset(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.style.setProperty(EDITOR_OVERLAY_TOP_INSET_VAR, `${OVERLAY_TITLE_BAR_HEIGHT_PX}px`);
    return () => {
      root.style.removeProperty(EDITOR_OVERLAY_TOP_INSET_VAR);
    };
  }, [enabled]);
}
