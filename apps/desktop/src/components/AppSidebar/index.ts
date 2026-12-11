export { AppSidebar, type AppSidebarProps } from "./AppSidebar";
export {
  SidebarResizer,
  type SidebarResizerProps,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_COLLAPSE_THRESHOLD,
  clampSidebarWidth,
  clampSidebarPreviewWidth,
  isSidebarCollapsePreview,
} from "./SidebarResizer";
export { CollapsedSidebarReveal, type CollapsedSidebarRevealProps } from "./CollapsedSidebarReveal";
export {
  SidebarCollapseAnnouncer,
  type SidebarCollapseAnnouncerProps,
} from "./SidebarCollapseAnnouncer";
export { countMatchedFiles, normalizeSearchQuery } from "./file-search";
