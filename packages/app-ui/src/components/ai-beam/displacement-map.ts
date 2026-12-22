/**
 * @file displacement-map.ts
 * @description 预烘焙凸面玻璃环法线位移图与 SVG 滤镜四边安全保护羽化蒙版。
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

/**
 * 生成四边 20px 安全保护羽化蒙版（SVG Data URL）。
 *
 * 蒙版 alpha 在容器四边精确为 0，距边 0..featherPx 平滑升至 1，内部保持 1；
 * SVG 滤镜通过 `<feComposite operator="in">` 将其乘到玻璃环位移图 alpha 上，
 * 再叠到 `rgb(128,128,128)` 中性底，确保窗口四边外轮廓永远不被 `feDisplacementMap` 拉歪。
 *
 * 使用九宫格构造保证四条边界均严格归零且过渡连续：中心矩形 + 四边线性渐变条 + 四角径向渐变。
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

  const w = safeWidth;
  const h = safeHeight;
  const f = feather;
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
