/**
 * @file webview-snapshot.ts
 * @description macOS 原生 `WKWebView.takeSnapshot` 前端封装、二进制协议校验、
 * 可见敏感区隐私拦截与 A/B 对照开关。
 */

import type { AiActivationBeamBackdrop } from "@md-editor/app-ui/ai-beam";
import { invoke, isTauri } from "@tauri-apps/api/core";

export const WEBVIEW_SNAPSHOT_MAGIC = 0x494b534e;
export const WEBVIEW_SNAPSHOT_HEADER_BYTES = 12;
export const WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH = 2560;
export const WEBVIEW_SNAPSHOT_MAX_TOTAL_PIXELS = 16_000_000;

export type SettingsBeamMode = "gpu-snapshot" | "svg-rgb" | "svg-single";

export type WebviewSnapshotCaptureReason =
  | "ok"
  | "disabled"
  | "unsupported"
  | "sensitive"
  | "timeout"
  | "empty"
  | "invalid"
  | "stale"
  | "error";

export interface CaptureSelfWebviewSnapshotOptions {
  readonly maxPixelWidth?: number;
  readonly maxPixelHeight?: number;
  readonly timeoutMs?: number;
  readonly isStale?: () => boolean;
}

export interface CaptureSelfWebviewSnapshotResult {
  readonly backdrop: AiActivationBeamBackdrop | null;
  readonly reason: WebviewSnapshotCaptureReason;
  readonly durationMs: number;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

export function isGpuBeamSnapshotDisabled(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__);
}

export function readSettingsBeamMode(): SettingsBeamMode {
  if (typeof window === "undefined") return "gpu-snapshot";
  const raw = window.__INKPOINT_SETTINGS_BEAM_MODE__;
  if (raw === "svg-rgb" || raw === "svg-single" || raw === "gpu-snapshot") {
    return raw;
  }
  return "gpu-snapshot";
}

export function isMacosWebviewSnapshotSupported(): boolean {
  if (!isTauri()) return false;
  if (typeof navigator === "undefined") return false;
  const platform = (navigator.platform || "").toLowerCase();
  const userAgent = (navigator.userAgent || "").toLowerCase();
  return platform.includes("mac") || userAgent.includes("mac");
}

function hasPositiveLayoutRect(element: Element): boolean {
  if (typeof element.getBoundingClientRect !== "function") return true;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 判定元素是否在当前视口内真正可见。
 *
 * 折叠态 `CollapsibleReveal`（`grid-template-rows: 0fr` + `inert` + `aria-hidden="true"`）
 * 内部即使存在 `<input type="password">` 或标记节点，也必须返回 `false`，避免误判跳过。
 */
export function isElementEffectivelyVisible(element: Element | null): boolean {
  if (!element) return false;
  if (!hasPositiveLayoutRect(element)) return false;

  let current: Element | null = element;
  while (current) {
    if (
      current.hasAttribute("hidden") ||
      current.hasAttribute("inert") ||
      current.getAttribute("aria-hidden") === "true" ||
      (current as { readonly inert?: boolean }).inert === true
    ) {
      return false;
    }

    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const style = window.getComputedStyle(current);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          style.opacity === "0"
        ) {
          return false;
        }
        if (
          current !== element &&
          (style.overflow === "hidden" ||
            style.overflowY === "hidden" ||
            style.overflowX === "hidden" ||
            style.overflow === "clip") &&
          !hasPositiveLayoutRect(current)
        ) {
          return false;
        }
      } catch {
        // 忽略计算样式访问异常，继续向上校验属性。
      }
    }

    current = current.parentElement;
  }

  return true;
}

/**
 * 检查当前文档是否存在可见的敏感区域或已聚焦且可见的密码输入框。
 */
export function hasSensitiveSnapshotBlocker(
  doc: Document | undefined = globalThis.document,
): boolean {
  if (!doc) return false;

  const active = doc.activeElement;
  if (
    active &&
    active.tagName === "INPUT" &&
    (active as HTMLInputElement).type.toLowerCase() === "password" &&
    isElementEffectivelyVisible(active)
  ) {
    return true;
  }

  const sensitiveNodes = doc.querySelectorAll("[data-sensitive-snapshot-block]");
  for (const node of sensitiveNodes) {
    if (isElementEffectivelyVisible(node)) {
      return true;
    }
  }

  return false;
}

/**
 * 严格解析 `capture_self_webview_snapshot` 返回的紧凑二进制数据包。
 *
 * 拒绝任何 JSON / string / plain object 回退；仅接受真实 `ArrayBuffer` 或视图，
 * 校验小端序 magic `0x494B534E`（"IKSN"）、尺寸上限与精确字节长度 `12 + w * h * 4`。
 */
export function parseWebviewSnapshotPacket(raw: unknown): AiActivationBeamBackdrop | null {
  let bytes: Uint8Array | null = null;
  if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (!bytes || bytes.byteLength < WEBVIEW_SNAPSHOT_HEADER_BYTES) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== WEBVIEW_SNAPSHOT_MAGIC) {
    return null;
  }

  const width = view.getUint32(4, true);
  const height = view.getUint32(8, true);
  if (width === 0 || height === 0) {
    return null;
  }

  const totalPixels = width * height;
  if (!Number.isSafeInteger(totalPixels) || totalPixels > WEBVIEW_SNAPSHOT_MAX_TOTAL_PIXELS) {
    return null;
  }

  const expectedLength = WEBVIEW_SNAPSHOT_HEADER_BYTES + totalPixels * 4;
  if (bytes.byteLength !== expectedLength) {
    return null;
  }

  return {
    width,
    height,
    pixels: bytes.subarray(WEBVIEW_SNAPSHOT_HEADER_BYTES),
    premultiplied: true,
  };
}

function toUint8View(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

/**
 * 异步抓取当前窗口自身的原生像素快照，受超时预算与陈旧校验保护。
 */
export async function captureSelfWebviewSnapshot(
  options: CaptureSelfWebviewSnapshotOptions = {},
): Promise<CaptureSelfWebviewSnapshotResult> {
  const startedAt = nowMs();
  const finish = (
    backdrop: AiActivationBeamBackdrop | null,
    reason: WebviewSnapshotCaptureReason,
  ): CaptureSelfWebviewSnapshotResult => ({
    backdrop,
    reason,
    durationMs: Math.max(0, nowMs() - startedAt),
  });

  if (isGpuBeamSnapshotDisabled()) {
    return finish(null, "disabled");
  }
  if (!isMacosWebviewSnapshotSupported()) {
    return finish(null, "unsupported");
  }
  if (hasSensitiveSnapshotBlocker()) {
    return finish(null, "sensitive");
  }
  if (options.isStale?.()) {
    return finish(null, "stale");
  }

  const maxPixelWidth =
    options.maxPixelWidth !== undefined &&
    Number.isFinite(options.maxPixelWidth) &&
    options.maxPixelWidth > 0
      ? Math.min(WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH, Math.round(options.maxPixelWidth))
      : WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH;
  const maxPixelHeight =
    options.maxPixelHeight !== undefined &&
    Number.isFinite(options.maxPixelHeight) &&
    options.maxPixelHeight > 0
      ? Math.round(options.maxPixelHeight)
      : undefined;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 100;

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await new Promise<
      { readonly timedOut: true } | { readonly timedOut: false; readonly raw: unknown }
    >((resolve, reject) => {
      let settled = false;
      timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ timedOut: true });
      }, timeoutMs);

      void invoke<ArrayBuffer>("capture_self_webview_snapshot", {
        maxPixelWidth,
        maxPixelHeight,
      }).then(
        (raw) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutHandle);
          resolve({ timedOut: false, raw });
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutHandle);
          reject(error);
        },
      );
    });

    if (options.isStale?.()) {
      return finish(null, "stale");
    }
    if (outcome.timedOut) {
      return finish(null, "timeout");
    }

    const rawBytes = toUint8View(outcome.raw);
    if (!rawBytes) {
      return finish(null, "invalid");
    }
    if (rawBytes.byteLength === 0) {
      return finish(null, "empty");
    }

    const backdrop = parseWebviewSnapshotPacket(rawBytes);
    if (!backdrop) {
      return finish(null, "invalid");
    }
    return finish(backdrop, "ok");
  } catch {
    clearTimeout(timeoutHandle);
    return finish(null, options.isStale?.() ? "stale" : "error");
  }
}
