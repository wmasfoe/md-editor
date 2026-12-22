/**
 * @file displacement-map.ts
 * @description 预烘焙凸面玻璃环法线位移图、四边安全保护羽化蒙版与位图预解码预热。
 */

/** 位移图尺寸（与定稿 v7 原型一致）。 */
export const GLASS_RING_DISPLACEMENT_SIZE = 256;
/** 玻璃环峰值归一化半径。 */
export const GLASS_RING_PEAK_NORM = 0.73;
/** 玻璃环位移图边缘归零范围起点。 */
export const GLASS_RING_EDGE_FADE_START = 0.92;
/** 玻璃环位移图边缘归零终点。 */
export const GLASS_RING_EDGE_FADE_END = 0.99;
/** 距容器四边的安全保护羽化宽度（CSS px）。 */
export const GLASS_RING_EDGE_GUARD_PX = 20;

/** 位移图字节裁剪到 [0, 255]。 */
function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

let cachedDisplacementDataUrl: string | null | undefined;

/**
 * 懒加载单例：烘焙 256×256 凸面玻璃环法线位移图 PNG Data URL。
 *
 * - R/G 通道编码径向位移方向与幅度（128 为中性）；
 * - A 通道在玻璃环外缘 `r = 0.92..0.99` 平滑归零，避免贴片接缝；
 * - 非浏览器 / 无 canvas 2D 上下文环境（如 jsdom 单测）优雅返回 `null`。
 */
export function getGlassRingDisplacementDataUrl(): string | null {
  if (cachedDisplacementDataUrl !== undefined) return cachedDisplacementDataUrl;
  if (typeof document === "undefined") {
    cachedDisplacementDataUrl = null;
    return null;
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = GLASS_RING_DISPLACEMENT_SIZE;
    canvas.height = GLASS_RING_DISPLACEMENT_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      cachedDisplacementDataUrl = null;
      return null;
    }

    const image = ctx.createImageData(GLASS_RING_DISPLACEMENT_SIZE, GLASS_RING_DISPLACEMENT_SIZE);
    const data = image?.data;
    if (!data) {
      cachedDisplacementDataUrl = null;
      return null;
    }

    const size = GLASS_RING_DISPLACEMENT_SIZE;
    const half = size / 2;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = (x + 0.5 - half) / half;
        const dy = (y + 0.5 - half) / half;
        const r = Math.hypot(dx, dy);
        const idx = (y * size + x) * 4;
        if (r >= GLASS_RING_EDGE_FADE_END || r < 0.0001) {
          data[idx] = 128;
          data[idx + 1] = 128;
          data[idx + 2] = 128;
          data[idx + 3] = 0;
          continue;
        }

        const u = (r - GLASS_RING_PEAK_NORM) / 0.108;
        const slope = -2.95 * u * Math.exp(-u * u * 1.45);
        const edgeFade =
          r > GLASS_RING_EDGE_FADE_START
            ? Math.max(
                0,
                (GLASS_RING_EDGE_FADE_END - r) /
                  (GLASS_RING_EDGE_FADE_END - GLASS_RING_EDGE_FADE_START),
              )
            : 1;
        const magnitude = Math.min(1, Math.abs(slope));
        const ux = dx / r;
        const uy = dy / r;
        data[idx] = clampByte(128 + ux * slope * 124);
        data[idx + 1] = clampByte(128 + uy * slope * 124);
        data[idx + 2] = 128;
        data[idx + 3] = clampByte(255 * Math.min(1, magnitude * 2.5) * edgeFade);
      }
    }

    ctx.putImageData(image, 0, 0);
    const url = canvas.toDataURL("image/png");
    if (typeof url !== "string" || !url.startsWith("data:image/png")) {
      cachedDisplacementDataUrl = null;
      return null;
    }
    cachedDisplacementDataUrl = url;
    return url;
  } catch {
    cachedDisplacementDataUrl = null;
    return null;
  }
}

const edgeGuardMaskCache = new Map<string, string>();

/** 构造传统 SVG 渐变蒙版（无 Canvas 2D 的 jsdom 单测环境兜底）。 */
function buildSvgEdgeGuardMaskDataUrl(w: number, h: number, f: number, cacheKey: string): string {
  const innerWidth = Math.max(0, w - f * 2);
  const innerHeight = Math.max(0, h - f * 2);
  const fText = Number(f.toFixed(3));
  const innerWText = Number(innerWidth.toFixed(3));
  const innerHText = Number(innerHeight.toFixed(3));
  const wText = Number(w.toFixed(3));
  const hText = Number(h.toFixed(3));

  let shapes: string;
  if (f <= 0) {
    shapes = `<rect x="0" y="0" width="${wText}" height="${hText}" fill="#ffffff"/>`;
  } else {
    const rightStart = w - f;
    const bottomStart = h - f;
    shapes = [
      `<defs>`,
      `<linearGradient id="top" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${fText}"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#ffffff" stop-opacity="1"/></linearGradient>`,
      `<linearGradient id="bottom" gradientUnits="userSpaceOnUse" x1="0" y1="${hText}" x2="0" y2="${Number(bottomStart.toFixed(3))}"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#ffffff" stop-opacity="1"/></linearGradient>`,
      `<linearGradient id="left" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${fText}" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#ffffff" stop-opacity="1"/></linearGradient>`,
      `<linearGradient id="right" gradientUnits="userSpaceOnUse" x1="${wText}" y1="0" x2="${Number(rightStart.toFixed(3))}" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#ffffff" stop-opacity="1"/></linearGradient>`,
      `<radialGradient id="cornerTL" gradientUnits="userSpaceOnUse" cx="${fText}" cy="${fText}" r="${fText}"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`,
      `<radialGradient id="cornerTR" gradientUnits="userSpaceOnUse" cx="${Number(rightStart.toFixed(3))}" cy="${fText}" r="${fText}"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`,
      `<radialGradient id="cornerBL" gradientUnits="userSpaceOnUse" cx="${fText}" cy="${Number(bottomStart.toFixed(3))}" r="${fText}"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`,
      `<radialGradient id="cornerBR" gradientUnits="userSpaceOnUse" cx="${Number(rightStart.toFixed(3))}" cy="${Number(bottomStart.toFixed(3))}" r="${fText}"><stop offset="0" stop-color="#ffffff" stop-opacity="1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`,
      `</defs>`,
      innerWidth > 0 && innerHeight > 0
        ? `<rect x="${fText}" y="${fText}" width="${innerWText}" height="${innerHText}" fill="#ffffff"/>`
        : "",
      innerWidth > 0
        ? `<rect x="${fText}" y="0" width="${innerWText}" height="${fText}" fill="url(#top)"/>`
        : "",
      innerWidth > 0
        ? `<rect x="${fText}" y="${Number(bottomStart.toFixed(3))}" width="${innerWText}" height="${fText}" fill="url(#bottom)"/>`
        : "",
      innerHeight > 0
        ? `<rect x="0" y="${fText}" width="${fText}" height="${innerHText}" fill="url(#left)"/>`
        : "",
      innerHeight > 0
        ? `<rect x="${Number(rightStart.toFixed(3))}" y="${fText}" width="${fText}" height="${innerHText}" fill="url(#right)"/>`
        : "",
      `<rect x="0" y="0" width="${fText}" height="${fText}" fill="url(#cornerTL)"/>`,
      `<rect x="${Number(rightStart.toFixed(3))}" y="0" width="${fText}" height="${fText}" fill="url(#cornerTR)"/>`,
      `<rect x="0" y="${Number(bottomStart.toFixed(3))}" width="${fText}" height="${fText}" fill="url(#cornerBL)"/>`,
      `<rect x="${Number(rightStart.toFixed(3))}" y="${Number(bottomStart.toFixed(3))}" width="${fText}" height="${fText}" fill="url(#cornerBR)"/>`,
    ].join("");
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wText}" height="${hText}" viewBox="0 0 ${wText} ${hText}" data-edge-guard-px="${fText}" preserveAspectRatio="none">${shapes}</svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  if (edgeGuardMaskCache.size > 48) edgeGuardMaskCache.clear();
  edgeGuardMaskCache.set(cacheKey, url);
  return url;
}

/**
 * 用 Canvas 2D 原生渐变绘制烘焙四边 featherPx 线性羽化 + 四角径向羽化的轻量位图 PNG。
 *
 * 仅用中心 fillRect + 四边线性渐变条带 + 四角径向渐变方块（共 9 个原生绘制调用，
 * 无逐像素 JS 循环）：四边 0..featherPx 线性升至不透明，四角沿以 (f, f) 为圆心的
 * 半径 f 径向羽化；最后清除最外 1px 框确保 feDisplacementMap 在窗口边界永远为 0/中性位移。
 */
function buildBitmapEdgeGuardMaskDataUrl(
  w: number,
  h: number,
  f: number,
  cacheKey: string,
): string | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const opaque = "rgba(255,255,255,1)";
    const transparent = "rgba(255,255,255,0)";
    const fillLinear = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      rectX: number,
      rectY: number,
      rectW: number,
      rectH: number,
    ): void => {
      if (rectW <= 0 || rectH <= 0) return;
      const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
      gradient.addColorStop(0, transparent);
      gradient.addColorStop(1, opaque);
      ctx.fillStyle = gradient;
      ctx.fillRect(rectX, rectY, rectW, rectH);
    };

    ctx.fillStyle = opaque;
    if (f <= 0) {
      ctx.fillRect(0, 0, w, h);
    } else {
      const innerW = Math.max(0, w - f * 2);
      const innerH = Math.max(0, h - f * 2);
      const rightStart = w - f;
      const bottomStart = h - f;

      // 中心满强度内区。
      if (innerW > 0 && innerH > 0) ctx.fillRect(f, f, innerW, innerH);
      // 四边线性羽化：外缘透明 → 距边 featherPx 处不透明。
      fillLinear(0, 0, 0, f, f, 0, innerW, f);
      fillLinear(0, h, 0, bottomStart, f, bottomStart, innerW, f);
      fillLinear(0, 0, f, 0, 0, f, f, innerH);
      fillLinear(w, 0, rightStart, 0, rightStart, f, f, innerH);
      // 四角径向羽化：以相邻内缩角点为圆心，半径 f 内不透明 → 外缘透明。
      const fillCorner = (cx: number, cy: number, x: number, y: number): void => {
        const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, f);
        gradient.addColorStop(0, opaque);
        gradient.addColorStop(1, transparent);
        ctx.fillStyle = gradient;
        ctx.fillRect(x, y, f, f);
      };
      fillCorner(f, f, 0, 0);
      fillCorner(rightStart, f, rightStart, 0);
      fillCorner(f, bottomStart, 0, bottomStart);
      fillCorner(rightStart, bottomStart, rightStart, bottomStart);
      // 最外 1px 强制透明，保持窗口边界 α=0 的安全保护契约。
      ctx.clearRect(0, 0, w, 1);
      ctx.clearRect(0, h - 1, w, 1);
      ctx.clearRect(0, 0, 1, h);
      ctx.clearRect(w - 1, 0, 1, h);
    }

    const url = canvas.toDataURL("image/png");
    if (typeof url !== "string" || !url.startsWith("data:image/png")) return null;
    if (edgeGuardMaskCache.size > 48) edgeGuardMaskCache.clear();
    edgeGuardMaskCache.set(cacheKey, url);
    return url;
  } catch {
    return null;
  }
}

/**
 * 生成四边 20px 安全保护羽化蒙版。
 *
 * 浏览器运行时优先输出 Canvas 2D 烘焙的位图 PNG（替代嵌套 8 个渐变的 SVG Data URL）；
 * 无 Canvas 2D 的 jsdom 环境自动回退 SVG 蒙版。SVG 滤镜通过 `<feComposite operator="in">`
 * 将蒙版 alpha 乘到玻璃环位移图 alpha 上，再叠到 `rgb(128,128,128)` 中性底，
 * 确保窗口四边外轮廓永远不被 `feDisplacementMap` 拉歪。
 */
export function getEdgeGuardMaskDataUrl(
  width: number,
  height: number,
  featherPx: number = GLASS_RING_EDGE_GUARD_PX,
): string {
  const safeWidth = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const safeHeight = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const requestedFeather = Number.isFinite(featherPx)
    ? Math.max(0, featherPx)
    : GLASS_RING_EDGE_GUARD_PX;
  const feather = Math.min(requestedFeather, safeWidth / 2, safeHeight / 2);
  const cacheKey = `${safeWidth}x${safeHeight}:${feather}`;
  const cached = edgeGuardMaskCache.get(cacheKey);
  if (cached) return cached;

  const bitmap = buildBitmapEdgeGuardMaskDataUrl(safeWidth, safeHeight, feather, cacheKey);
  if (bitmap) return bitmap;
  return buildSvgEdgeGuardMaskDataUrl(safeWidth, safeHeight, feather, cacheKey);
}

const readyRefractionAssetKeys = new Set<string>();
const pendingRefractionPrefetches = new Map<string, Promise<boolean>>();
const MAX_DECODED_ASSET_KEYS = 16;
/** 单张预解码图片最多阻塞滤镜挂载的时长；超时仍按可播放放行，绝不因解码挂起永久跳过滤镜。 */
export const REFRACTION_ASSET_DECODE_TIMEOUT_MS = 80;

function normalizeRefractionAssetSize(
  width: number,
  height: number,
): {
  readonly width: number;
  readonly height: number;
} {
  return {
    width: Math.max(1, Math.round(Number.isFinite(width) ? width : 1)),
    height: Math.max(1, Math.round(Number.isFinite(height) ? height : 1)),
  };
}

function refractionAssetKey(width: number, height: number): string {
  const size = normalizeRefractionAssetSize(width, height);
  return `${size.width}x${size.height}`;
}

const retainedDecodedImages = new Map<string, HTMLImageElement[]>();

function markRefractionAssetsReady(key: string): void {
  if (readyRefractionAssetKeys.has(key)) return;
  if (readyRefractionAssetKeys.size >= MAX_DECODED_ASSET_KEYS) {
    const oldest = readyRefractionAssetKeys.values().next().value;
    if (oldest) readyRefractionAssetKeys.delete(oldest);
  }
  readyRefractionAssetKeys.add(key);
}

/** 当前尺寸的位移图与羽化蒙版是否已被预解码（可安全挂载 SVG filter）。 */
export function isBeamRefractionAssetsReady(width: number, height: number): boolean {
  return readyRefractionAssetKeys.has(refractionAssetKey(width, height));
}

/**
 * 异步预热位移图 PNG 与四边蒙版 PNG：生成并调用 `new Image()` + `img.decode()` 预解码。
 *
 * 仅在支持 `HTMLImageElement.decode()` 的浏览器运行时实际等待解码；无 decode 的 jsdom /
 * 旧环境立即标记就绪，确保单测与优雅降级不受阻塞。完成后缓存就绪状态供渲染期同步查询。
 */
export function prewarmBeamRefractionAssets(width: number, height: number): Promise<boolean> {
  const key = refractionAssetKey(width, height);
  if (readyRefractionAssetKeys.has(key)) return Promise.resolve(true);
  const pending = pendingRefractionPrefetches.get(key);
  if (pending) return pending;

  const task = (async (): Promise<boolean> => {
    const normalized = normalizeRefractionAssetSize(width, height);
    const ringUrl = getGlassRingDisplacementDataUrl();
    const maskUrl = getEdgeGuardMaskDataUrl(normalized.width, normalized.height);
    const urls = [ringUrl, maskUrl].filter((url): url is string => Boolean(url));
    if (typeof Image !== "function" || urls.length === 0) {
      markRefractionAssetsReady(key);
      return true;
    }

    // 兼容浏览器 HTMLImageElement 与单测替身（decode 可能在原型或实例上）；未实现 decode 的
    // jsdom 环境不设置 src，避免触发未实现的图片加载，直接视为可继续播放。
    const decoders: Array<{
      readonly image: HTMLImageElement;
      readonly src: string;
      readonly decode: () => Promise<void>;
    }> = [];
    for (const src of urls) {
      try {
        const image = new Image();
        if (typeof image.decode === "function") {
          decoders.push({ image, src, decode: image.decode.bind(image) });
        }
      } catch {
        // 无法构造 Image 时退化为直接就绪。
      }
    }
    if (decoders.length === 0) {
      markRefractionAssetsReady(key);
      return true;
    }
    await Promise.all(
      decoders.map(async ({ image, src, decode }) => {
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timeoutId !== undefined) clearTimeout(timeoutId);
        };
        let decodePromise: Promise<void>;
        try {
          image.src = src;
          decodePromise = Promise.resolve(decode());
        } catch {
          decodePromise = Promise.resolve();
        }
        const waitForDecode = decodePromise.then(finish, finish);
        const waitForTimeout = new Promise<void>((resolve) => {
          timeoutId = setTimeout(() => {
            finish();
            resolve();
          }, REFRACTION_ASSET_DECODE_TIMEOUT_MS);
        });
        await Promise.race([waitForDecode, waitForTimeout]);
        // decode 已被超时放行时也要清掉计时器与未决 promise 的闭包引用。
        finish();
      }),
    );
    // 只保留最近一次预解码的 Image 引用，避免解码结果在首帧挂载前被提前回收。
    retainedDecodedImages.clear();
    retainedDecodedImages.set(
      key,
      decoders.map(({ image }) => image),
    );
    markRefractionAssetsReady(key);
    return true;
  })()
    .catch(() => {
      // 极端异常同样视为可继续播放，避免光束永久卡在等待态。
      markRefractionAssetsReady(key);
      return true;
    })
    .finally(() => {
      if (pendingRefractionPrefetches.get(key) === task) {
        pendingRefractionPrefetches.delete(key);
      }
    });
  pendingRefractionPrefetches.set(key, task);
  return task;
}
