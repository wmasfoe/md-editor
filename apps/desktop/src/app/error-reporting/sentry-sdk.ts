/**
 * @file sentry-sdk.ts
 * @description
 * Sentry SDK 的懒加载边界：仅静态具名转发实际使用的 API，
 * 让打包器裁掉未使用的集成，同时保持 @sentry/react 的动态加载时机不变。
 */
export { captureException, init, withScope } from "@sentry/react";
