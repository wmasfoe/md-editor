/**
 * @file workspace-search-bundle.ts
 * @description
 * 聚合工作区全文搜索的面板、导航宿主与引擎创建入口到单一懒加载模块，
 * 避免 Rollup 把互相关联的搜索按需模块拆成多个零散 chunk 增加额外开销。
 */
export { createDesktopWorkspaceSearch } from "./desktop-workspace-search";
export { WorkspaceSearchNavigationHost } from "../controller/WorkspaceSearchNavigationHost";
export { WorkspaceSearchPanel } from "../../components/WorkspaceSearch/WorkspaceSearchPanel";
