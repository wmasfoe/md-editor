/**
 * @file glass-shader.ts
 * @description AI 开启光束的 WebGL1 光学着色器与渲染器（支持纯 GPU 单 Pass 3 通道 RGB 底图折射）。
 *
 * 移植自定稿 v7 原型并合入 UI Designer 终审 3 条光学微调：
 * 1. 单圈纯厚液态玻璃环（无二次余波 / 无中心内环），极弱水晶边棱色散（0.14 暗 / 0.18 浅）；
 * 2. 宣纸浅色移除前侧暗带、仅保留轻折影 `backTrough` 且 shadowAlpha 降至 0.07（暖灰阴影）；
 * 3. 四周液态彩虹流光：炭焙深色保持防眩光 0.60 / 0.52 并提高朱砂与暖金纯度；宣纸浅色压低 cIris 权重至 0.62。
 * 另支持 `uReducedTransparency`（四周内辉收窄至 25%）、`uCancelFade`（180ms 柔和中止淡出）
 * 以及 `uHasBackdrop` + `uBackdrop`（macOS WKWebView 原生快照单 Pass GPU 3 通道色散折射）。
 */

import { isValidBeamBackdrop, type AiActivationBeamBackdrop } from "./beam-geometry";

/** WebGL1 顶点着色器（全屏三角带）。 */
export const GLASS_BEAM_VERTEX_SHADER = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/** WebGL1 片元着色器（单圈厚液态玻璃环 + 单 Pass RGB 折射 + 四周液态彩虹流光）。 */
export const GLASS_BEAM_FRAGMENT_SHADER = `
precision highp float;
uniform vec2 uRes;
uniform float uDpr;
uniform vec2 uOrigin;
uniform float uTime;
uniform float uMaxR;
uniform float uIsDark;
uniform float uSubtle;
uniform float uRadius;
uniform float uReducedTransparency;
uniform float uCancelFade;
uniform float uHasBackdrop;
uniform float uBackdropPremultiplied;
uniform sampler2D uBackdrop;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float easeOutQuart(float t) {
  float f = 1.0 - clamp(t, 0.0, 1.0);
  return 1.0 - f * f * f * f;
}

float glassSlope(float u) {
  float h = exp(-u * u * 1.45);
  return -2.9 * u * h;
}

float glassHeight(float u) {
  return exp(-u * u * 1.45);
}

vec3 prismSpectrum(float phase, float isDark) {
  // 炭焙深色：提高朱砂与暖金纯度约 14%，去掉灰雾感（防眩光 0.60 / 0.52 保持不变）。
  vec3 cCoral = isDark > 0.5 ? vec3(0.95, 0.43, 0.55) : vec3(0.91, 0.34, 0.47);
  vec3 cGold  = isDark > 0.5 ? vec3(0.96, 0.72, 0.38) : vec3(0.96, 0.64, 0.25);
  vec3 cAqua  = isDark > 0.5 ? vec3(0.38, 0.70, 0.88) : vec3(0.18, 0.65, 0.92);
  vec3 cIris  = isDark > 0.5 ? vec3(0.58, 0.54, 0.84) : vec3(0.49, 0.45, 0.90);

  float w1 = pow(0.5 + 0.5 * cos(phase), 1.25);
  float w2 = pow(0.5 + 0.5 * cos(phase - 1.5708), 1.25);
  float w3 = pow(0.5 + 0.5 * cos(phase - 3.1416), 1.25);
  // 宣纸浅色：cIris 权重从 0.85 压低至 0.62，让朱砂与琥珀暖金占视觉主导。
  float irisWeight = isDark > 0.5 ? 0.85 : 0.62;
  float w4 = pow(0.5 + 0.5 * cos(phase - 4.7124), 1.35) * irisWeight;
  float sum = max(0.001, w1 + w2 + w3 + w4);
  return (cCoral * w1 + cGold * w2 + cAqua * w3 + cIris * w4) / sum;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x / uDpr, uRes.y - gl_FragCoord.y / uDpr);
  vec2 v = p - uOrigin;
  float dist = length(v);

  // 纯净光学水晶色（暗色温润月光银白防刺眼，浅色洁白高透）。
  vec3 cSpec   = uIsDark > 0.5 ? vec3(0.94, 0.93, 0.91) : vec3(1.00, 1.00, 1.00);
  vec3 cGlassTint = uIsDark > 0.5 ? vec3(0.84, 0.88, 0.92) : vec3(0.96, 0.98, 1.00);
  // 浅色阴影微暖为 (0.32, 0.28, 0.24)，避免宣纸纸面上出现灰脏暗带。
  vec3 cShadow = uIsDark > 0.5 ? vec3(0.02, 0.02, 0.025) : vec3(0.32, 0.28, 0.24);
  float amp = mix(1.0, 0.66, uSubtle);

  vec2 centered = p - uRes * 0.5;
  float sd = sdRoundedBox(centered, uRes * 0.5 - vec2(1.0), uRadius);
  float insideMask = smoothstep(1.5, -0.5, sd);
  float edgeDist = max(0.0, -sd);

  float waveDur = mix(1.24, 0.68, uSubtle);
  float waveR = easeOutQuart(clamp(uTime / waveDur, 0.0, 1.0)) * (uMaxR * 1.15);
  vec3 lightCol = vec3(0.0);
  float lightEnergy = 0.0;
  float shadowAccum = 0.0;
  float ringMask = 0.0;
  vec3 refrPremul = vec3(0.0);
  float refrAlpha = 0.0;

  // 玻璃环只在主波窗口内计算；uTime >= waveDur 后完全跳过环的 atan / sin / cos / exp /
  // glassHeight / glassSlope / fresnel / spec / caust* 重运算，仅保留四周流光。
  if (uTime < waveDur) {
    vec2 rDir = dist > 0.001 ? (v / dist) : vec2(1.0, 0.0);
    float ang = atan(v.y, v.x);

    // 极克制的有机液态起伏，保持圆润厚玻璃环形态。
    float f1 = sin(ang * 3.0 - uTime * 1.8 + dist * 0.005);
    float f2 = cos(ang * 5.0 + uTime * 1.2 - dist * 0.004);
    float warpAmt = mix(9.0, 5.0, uSubtle) * smoothstep(20.0, 220.0, dist);
    float dWarp = dist + (f1 * 0.6 + f2 * 0.4) * warpAmt;

    // 1) 极短起手液滴光（0..200ms）。
    float tCore = clamp(uTime / mix(0.22, 0.16, uSubtle), 0.0, 1.0);
    float coreEnv = smoothstep(0.0, 0.14, tCore) * pow(1.0 - tCore, 1.8);
    float coreLens = exp(-(dist * dist) / max(1.0, 2.0 * 30.0 * 30.0));
    float eCore = coreLens * coreEnv * (uIsDark > 0.5 ? 0.22 : 0.42) * amp;

    // 2) 唯一的一道厚液态玻璃环（单圈，无二次余波、无中心内环）。
    float tWave = clamp(uTime / waveDur, 0.0, 1.0);
    float waveEnv = smoothstep(0.0, 0.055, tWave) * pow(1.0 - smoothstep(0.48, 1.0, tWave), 1.22);

    // 稍厚润的凸面玻璃透镜剖面，让镜面弧与内部透明体形成强玻璃体积感。
    float ridgeW = mix(30.0, 17.0, uSubtle) * (0.78 + 0.42 * tWave);
    float u = (dWarp - waveR) / ridgeW;

    float h = glassHeight(u);
    float slope = glassSlope(u);
    vec3 N = normalize(vec3(rDir * (-slope * 1.38), 1.0));

    // 立体厚玻璃四重光学线索（全是纯净透明玻璃，不靠涂彩虹）：
    // (a) 菲涅尔掠射折光：斜坡处清亮透白，弧顶清澈见底。
    float fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 1.35);
    // (b) 外缘锐利玻璃唇亮线 + 内侧柔和二次反射边。
    float outerLip = exp(-pow(u - 0.56, 2.0) / 0.040);
    float innerLip = exp(-pow(u + 0.54, 2.0) / 0.065) * 0.45;
    // (c) 强烈雕塑感双光源弧面镜面高光（清晰立出凸面玻璃弧度）。
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 H1 = normalize(normalize(vec3(-0.56, -0.74, 0.48)) + V);
    vec3 H2 = normalize(normalize(vec3(0.62, 0.54, 0.56)) + V);
    float specArc1 = pow(max(dot(N, H1), 0.0), 26.0);
    float specArc2 = pow(max(dot(N, H2), 0.0), 18.0) * 0.58;
    float spec = (specArc1 * 1.15 + specArc2) * (0.35 + 0.65 * fresnel);

    // (d) 极微弱的水晶边棱色散（彩虹感压到极轻的点缀，仅在陡坡锋缘隐约一闪）。
    float dispOffset = 0.16;
    float fBlue  = abs(glassSlope(u - dispOffset));
    float fGreen = abs(glassSlope(u));
    float fRed   = abs(glassSlope(u + dispOffset));

    vec3 caustBlue  = (uIsDark > 0.5 ? vec3(0.46, 0.78, 0.96) : vec3(0.24, 0.68, 0.95)) * max(0.0, fBlue - fGreen * 0.64);
    vec3 caustGold  = (uIsDark > 0.5 ? vec3(0.90, 0.78, 0.58) : vec3(0.95, 0.74, 0.42)) * (fGreen * 0.14);
    vec3 caustCoral = (uIsDark > 0.5 ? vec3(0.88, 0.52, 0.62) : vec3(0.90, 0.42, 0.52)) * max(0.0, fRed - fGreen * 0.64);
    vec3 subtleDispCol = (caustBlue + caustGold + caustCoral) * 0.92;
    float refractionStrength = clamp(length(subtleDispCol), 0.0, 1.0);

    // (e) 厚玻璃折射暗侧折影：浅色移除 frontCrease 暗带仅留轻折影并把 shadowAlpha 降至 0.07；
    //     暗色保持清晰立体的玻璃暗侧深度。
    float backTrough  = exp(-pow(u + 0.86, 2.0) / 0.22) * waveEnv * amp;
    float frontCrease = uIsDark > 0.5 ? exp(-pow(u - 0.94, 2.0) / 0.15) * waveEnv * amp * 0.55 : 0.0;
    float shadowAlpha = uIsDark > 0.5 ? (backTrough + frontCrease) * 0.25 : backTrough * 0.07;
    shadowAccum = shadowAlpha;

    // === 光学合成 ===
    // 玻璃高光饱满清透，涟漪彩虹大幅压低至轻盈微闪（0.14 暗 / 0.18 浅）。
    float glassWhiteGain = uIsDark > 0.5 ? 0.46 : 0.92;
    float glassRefrGain  = uIsDark > 0.5 ? 0.14 : 0.18;

    float eGlassBody = (fresnel * 0.54 + innerLip * 0.42 + h * 0.12) * waveEnv * glassWhiteGain * amp;
    float eGlassSpec = (outerLip * 0.78 + spec * 1.05) * waveEnv * glassWhiteGain * amp;
    float eGlassRefr = refractionStrength * waveEnv * glassRefrGain * amp;

    lightCol += cSpec * (eCore + eGlassSpec);
    lightCol += cGlassTint * eGlassBody;
    lightCol += (subtleDispCol / max(0.001, refractionStrength)) * eGlassRefr;

    lightEnergy += eCore + eGlassSpec + eGlassBody + eGlassRefr * 0.85;

    // === 单 Pass GPU 3 通道 RGB 底图折射 ===
    if (uHasBackdrop > 0.5 && waveEnv > 0.015) {
      float rectEdgeDist = min(min(p.x, uRes.x - p.x), min(p.y, uRes.y - p.y));
      float edgeGuard = smoothstep(0.0, 20.0, min(edgeDist, rectEdgeDist));
      ringMask = smoothstep(2.15, 0.85, abs(u)) * smoothstep(0.015, 0.14, waveEnv) * edgeGuard;
      if (ringMask > 0.001) {
        float baseScale = (uIsDark > 0.5 ? 24.0 : 30.0) * waveEnv;
        float chromaSpread = (uIsDark > 0.5 ? 1.1 : 1.5) * waveEnv;
        vec2 refrDir = rDir * (slope * 0.486 * edgeGuard);
        vec2 uvR = clamp((p + refrDir * (baseScale + chromaSpread)) / uRes, 0.0, 1.0);
        vec2 uvG = clamp((p + refrDir * baseScale) / uRes, 0.0, 1.0);
        vec2 uvB = clamp((p + refrDir * max(0.0, baseScale - chromaSpread)) / uRes, 0.0, 1.0);

        vec4 sR = texture2D(uBackdrop, uvR);
        vec4 sG = texture2D(uBackdrop, uvG);
        vec4 sB = texture2D(uBackdrop, uvB);

        refrAlpha = clamp(max(sG.a, max(sR.a, sB.a)), 0.0, 1.0);
        refrPremul = uBackdropPremultiplied > 0.5
          ? vec3(sR.r, sG.g, sB.b)
          : vec3(sR.r * sR.a, sG.g * sG.a, sB.b * sB.a);
        refrPremul = min(refrPremul, vec3(refrAlpha));
      }
    }
  }

  // 3) 定稿：末尾窗口四周液态彩虹流动。
  float pAng = atan(centered.y / max(1.0, uRes.y), centered.x / max(1.0, uRes.x));
  float flowSpeed = mix(2.35, 3.0, uSubtle);
  float flowPhase = pAng - uTime * flowSpeed;
  float breath = 1.0
    + 0.32 * sin(flowPhase * 2.0 + uTime * 1.35)
    + 0.16 * cos(flowPhase * 3.0 - uTime * 1.85);

  // 降低透明度：四周内辉 bloomDepth 收窄至 25%，仅保留清晰细边流转以保证文字可读性。
  float bloomDepth = mix(30.0, 17.0, uSubtle) * breath;
  bloomDepth *= mix(1.0, 0.25, clamp(uReducedTransparency, 0.0, 1.0));
  float innerFade  = exp(-edgeDist / max(1.0, bloomDepth * 0.62)) * insideMask;
  float nearGlow   = exp(-(edgeDist * edgeDist) / max(1.0, 2.0 * (bloomDepth * 0.34) * (bloomDepth * 0.34))) * insideMask;
  float crispRim   = exp(-(edgeDist * edgeDist) / max(1.0, 2.0 * mix(2.2, 1.6, uSubtle) * mix(2.2, 1.6, uSubtle))) * insideMask;

  float edgeWaveHit = smoothstep(dist - 90.0, dist + 25.0, waveR);

  float periDur = mix(2.65, 1.08, uSubtle);
  float tPeri = clamp((uTime - 0.12) / periDur, 0.0, 1.0);
  float periIn  = smoothstep(0.0, uIsDark > 0.5 ? 0.24 : 0.15, tPeri);
  float periOut = pow(1.0 - smoothstep(0.55, 1.0, tPeri), 1.5);
  float periEnv = periIn * periOut * edgeWaveHit;

  vec3 periSpec = prismSpectrum(flowPhase + 0.35 * sin(uTime * 1.2 + edgeDist * 0.04), uIsDark);
  float comet1 = pow(0.5 + 0.5 * cos(flowPhase), 5.0);
  float comet2 = pow(0.5 + 0.5 * cos(flowPhase + 3.14159), 6.0) * 0.62;
  float comet  = clamp(comet1 + comet2, 0.0, 1.0);
  vec3 periCol = mix(periSpec, cSpec, comet * (uIsDark > 0.5 ? 0.26 : 0.42) + crispRim * (uIsDark > 0.5 ? 0.14 : 0.24));

  float periThemeGain = uIsDark > 0.5 ? 0.52 : 0.96;
  float periWeight = (crispRim * (0.68 + 0.36 * comet) + nearGlow * (0.46 + 0.22 * comet) + innerFade * (0.22 + 0.12 * comet));
  float ePeri = periWeight * periEnv * periThemeGain * amp;

  lightCol += periCol * ePeri;
  lightEnergy += ePeri * 0.90;

  float maxAlpha = uIsDark > 0.5 ? 0.60 : 0.88;
  float lightAlpha = clamp(lightEnergy * (uIsDark > 0.5 ? 0.80 : 0.76), 0.0, maxAlpha);

  vec3 finalLightCol = lightCol / max(0.0001, lightEnergy);
  vec3 premulShadow = cShadow * shadowAccum;
  vec3 premulLight  = clamp(finalLightCol, 0.0, 1.0) * lightAlpha;

  vec3 outPremul = premulLight + premulShadow * (1.0 - lightAlpha);
  float outAlpha = clamp(lightAlpha + shadowAccum * (1.0 - lightAlpha), 0.0, maxAlpha);

  if (ringMask > 0.001) {
    vec3 glassOverBackdrop = outPremul + refrPremul * (1.0 - outAlpha);
    float glassOverAlpha = clamp(outAlpha + refrAlpha * (1.0 - outAlpha), 0.0, 1.0);
    outPremul = mix(outPremul, glassOverBackdrop, ringMask);
    outAlpha = mix(outAlpha, glassOverAlpha, ringMask);
  }

  // 外部取消打断：180ms 内平滑乘 1→0 淡出后卸载，绝不硬切闪断。
  float fade = clamp(uCancelFade, 0.0, 1.0);
  gl_FragColor = vec4(outPremul * fade, outAlpha * fade);
}
`;

/** full（0→1）完整动效时长（ms，含四周流光收尾）。 */
export const GLASS_BEAM_FULL_DURATION_MS = 2820;
/** subtle（1→2）卡片内轻量呼应时长（ms）。 */
export const GLASS_BEAM_SUBTLE_DURATION_MS = 1240;
/** full 玻璃环主波时长（秒，与着色器内 `waveDur` 对齐）。 */
export const GLASS_BEAM_FULL_WAVE_DURATION_SEC = 1.24;
/** subtle 玻璃环主波时长（秒）。 */
export const GLASS_BEAM_SUBTLE_WAVE_DURATION_SEC = 0.68;
/** 取消打断柔和淡出时长（ms）。 */
export const GLASS_BEAM_CANCEL_FADE_MS = 180;
/** 降级动效：淡入时长（ms）。 */
export const GLASS_BEAM_REDUCED_FADE_IN_MS = 220;
/** 降级动效：停留时长（ms）。 */
export const GLASS_BEAM_REDUCED_HOLD_MS = 380;
/** 降级动效：淡出时长（ms）。 */
export const GLASS_BEAM_REDUCED_FADE_OUT_MS = 300;
/** 降级动效总时长（ms）。 */
export const GLASS_BEAM_REDUCED_MOTION_TOTAL_MS =
  GLASS_BEAM_REDUCED_FADE_IN_MS + GLASS_BEAM_REDUCED_HOLD_MS + GLASS_BEAM_REDUCED_FADE_OUT_MS;

/** 尾段四周流光条带覆盖的最大 bloomDepth（约 160px = 45 × 3.5）。 */
export const GLASS_BEAM_TAIL_BORDER_MAX_BLOOM_DEPTH = 45;
/** 尾段条带相对 bloomDepth 的宽度系数。 */
export const GLASS_BEAM_TAIL_BORDER_DEPTH_FACTOR = 3.5;
/** 尾段四周流光条带宽度上限（CSS px）。 */
export const GLASS_BEAM_TAIL_BORDER_MAX_PX =
  GLASS_BEAM_TAIL_BORDER_MAX_BLOOM_DEPTH * GLASS_BEAM_TAIL_BORDER_DEPTH_FACTOR;
/** 单次 WebGL texSubImage2D 上传上限（256 KB），避免打满 WebKit GPUProcess IPC 流缓冲。 */
export const GLASS_BEAM_BACKDROP_UPLOAD_CHUNK_BYTES = 256 * 1024;

/** WebGL 每帧渲染状态。 */
export interface GlassBeamRenderState {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly originX: number;
  readonly originY: number;
  readonly timeSec: number;
  readonly maxR: number;
  readonly isDark: boolean;
  readonly subtle: boolean;
  readonly cornerRadius: number;
  readonly reducedTransparency: boolean;
  readonly cancelFade: number;
}

/** 玻璃光束 WebGL 渲染器（常驻复用，不得在 idle 时销毁 context / buffer）。 */
export interface GlassBeamRenderer {
  render(state: GlassBeamRenderState): void;
  setBackdrop(backdrop: AiActivationBeamBackdrop | null): void;
  clearBackdrop(): void;
  clear(): void;
  /** 释放 program / buffer 等底层资源；用于取消或彻底销毁未交接的 renderer。 */
  dispose?(): void;
}

interface TailBorderGeometry {
  readonly width: number;
  readonly height: number;
  readonly border: number;
  readonly vertices: Float32Array;
}

/** 构造上下左右四条边带（每边 2 个三角形，共 8 个三角形 / 24 个顶点）的裁剪空间坐标。 */
function buildTailBorderGeometry(width: number, height: number): TailBorderGeometry {
  const border = Math.min(GLASS_BEAM_TAIL_BORDER_MAX_PX, width * 0.5, height * 0.5);
  const toClipX = (x: number): number => (x / width) * 2 - 1;
  const toClipY = (y: number): number => 1 - (y / height) * 2;
  const vertices = new Float32Array(4 * 6 * 2);
  let offset = 0;
  const pushRect = (left: number, top: number, right: number, bottom: number): void => {
    const x0 = toClipX(left);
    const x1 = toClipX(right);
    const y0 = toClipY(top);
    const y1 = toClipY(bottom);
    vertices.set([x0, y0, x1, y0, x0, y1, x1, y0, x1, y1, x0, y1], offset);
    offset += 12;
  };
  // 顶 / 底 / 左 / 右四条矩形带；重叠角由同一着色器重复覆盖，输出一致且不开启混合。
  pushRect(0, 0, width, border);
  pushRect(0, height - border, width, height);
  pushRect(0, 0, border, height);
  pushRect(width - border, 0, width, height);
  return { width, height, border, vertices };
}

const rendererByCanvas = new WeakMap<HTMLCanvasElement, GlassBeamRenderer | null>();

const GLASS_BEAM_CONTEXT_ATTRIBUTES = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
} as const;

/** KHR_parallel_shader_compile 的 COMPLETION_STATUS_KHR 枚举；扩展对象通常暴露该字段。 */
const PARALLEL_SHADER_COMPILE_STATUS_FALLBACK = 0x91b1;

/** 初始化状态：pending 时不得同步查询链接/编译状态或绘制。 */
export type GlassBeamRendererInitStatus = "pending" | "ready" | "failed";

/** 一次 WebGL renderer 启动：无扩展走同步路径，有扩展走按帧非阻塞轮询路径。 */
export interface GlassBeamRendererStart {
  /** "sync" = 无 KHR_parallel_shader_compile，沿用既有同步编译/链接查询；"parallel" = 扩展可用。 */
  readonly mode: "sync" | "parallel";
  readonly status: GlassBeamRendererInitStatus;
  readonly renderer: GlassBeamRenderer | null;
  /** 每帧最多调用一次；parallel 路径仅轮询 COMPLETION_STATUS_KHR，完成后才查询 LINK_STATUS 并装配资源。 */
  poll(): GlassBeamRendererInitStatus;
  /** 取消 / 卸载时清理尚未交接的 program、shader 与 buffer；不触碰已交接的 renderer。 */
  dispose(): void;
}

interface ParallelCompileExtension {
  readonly completionStatus: number;
}

function acquireGlassBeamContext(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", GLASS_BEAM_CONTEXT_ATTRIBUTES) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  return gl;
}

function getParallelCompileExtension(
  context: WebGLRenderingContext,
): ParallelCompileExtension | null {
  if (typeof context.getExtension !== "function") return null;
  try {
    const extension = context.getExtension("KHR_parallel_shader_compile") as {
      readonly COMPLETION_STATUS_KHR?: unknown;
    } | null;
    if (!extension) return null;
    const completionStatus =
      typeof extension.COMPLETION_STATUS_KHR === "number"
        ? extension.COMPLETION_STATUS_KHR
        : PARALLEL_SHADER_COMPILE_STATUS_FALLBACK;
    return { completionStatus };
  } catch {
    return null;
  }
}

function createShaderResource(
  context: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = context.createShader(type);
  if (!shader) return null;
  context.shaderSource(shader, source);
  context.compileShader(shader);
  return shader;
}

function compileShaderSync(
  context: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = createShaderResource(context, type, source);
  if (!shader) return null;
  if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
    context.deleteShader(shader);
    return null;
  }
  return shader;
}

function createGlassBeamRendererFromContext(
  context: WebGLRenderingContext,
  canvas: HTMLCanvasElement,
): GlassBeamRenderer | null {
  const vertexShader = compileShaderSync(context, context.VERTEX_SHADER, GLASS_BEAM_VERTEX_SHADER);
  const fragmentShader = compileShaderSync(
    context,
    context.FRAGMENT_SHADER,
    GLASS_BEAM_FRAGMENT_SHADER,
  );
  if (!vertexShader || !fragmentShader) {
    if (vertexShader) context.deleteShader(vertexShader);
    if (fragmentShader) context.deleteShader(fragmentShader);
    return null;
  }

  const program = context.createProgram();
  if (!program) {
    context.deleteShader(vertexShader);
    context.deleteShader(fragmentShader);
    return null;
  }
  context.attachShader(program, vertexShader);
  context.attachShader(program, fragmentShader);
  context.linkProgram(program);
  context.deleteShader(vertexShader);
  context.deleteShader(fragmentShader);
  if (!context.getProgramParameter(program, context.LINK_STATUS)) {
    context.deleteProgram(program);
    return null;
  }
  return assembleGlassBeamRenderer(context, canvas, program);
}

function createSyncGlassBeamStart(renderer: GlassBeamRenderer | null): GlassBeamRendererStart {
  const status: GlassBeamRendererInitStatus = renderer ? "ready" : "failed";
  return {
    mode: "sync",
    status,
    renderer,
    poll: () => status,
    dispose: () => {},
  };
}

function createParallelGlassBeamStart(
  canvas: HTMLCanvasElement,
  context: WebGLRenderingContext,
  extension: ParallelCompileExtension,
): GlassBeamRendererStart {
  let vertexShader: WebGLShader | null = null;
  let fragmentShader: WebGLShader | null = null;
  let program: WebGLProgram | null = null;
  let renderer: GlassBeamRenderer | null = null;
  let status: GlassBeamRendererInitStatus = "pending";
  let disposed = false;
  let shadersDeleted = false;

  const cleanupResources = (): void => {
    try {
      if (!shadersDeleted) {
        if (vertexShader) context.deleteShader(vertexShader);
        if (fragmentShader) context.deleteShader(fragmentShader);
        shadersDeleted = true;
      }
      if (program && typeof context.deleteProgram === "function") {
        context.deleteProgram(program);
        program = null;
      }
    } catch {
      // 上下文可能已丢失，清理错误静默忽略。
    }
  };

  const failCached = (): GlassBeamRendererInitStatus => {
    status = "failed";
    renderer = null;
    cleanupResources();
    rendererByCanvas.set(canvas, null);
    return status;
  };

  try {
    vertexShader = createShaderResource(context, context.VERTEX_SHADER, GLASS_BEAM_VERTEX_SHADER);
    fragmentShader = createShaderResource(
      context,
      context.FRAGMENT_SHADER,
      GLASS_BEAM_FRAGMENT_SHADER,
    );
    if (!vertexShader || !fragmentShader) {
      failCached();
      return createSyncGlassBeamStart(null);
    }
    program = context.createProgram();
    if (!program) {
      failCached();
      return createSyncGlassBeamStart(null);
    }
    context.attachShader(program, vertexShader);
    context.attachShader(program, fragmentShader);
    context.linkProgram(program);
  } catch {
    failCached();
    return createSyncGlassBeamStart(null);
  }

  return {
    mode: "parallel",
    get status() {
      return status;
    },
    get renderer() {
      return renderer;
    },
    poll(): GlassBeamRendererInitStatus {
      if (status !== "pending" || disposed) return status;
      const activeProgram = program;
      if (!activeProgram) return failCached();
      let complete = false;
      try {
        complete = Boolean(context.getProgramParameter(activeProgram, extension.completionStatus));
      } catch {
        return failCached();
      }
      if (!complete) return "pending";
      let linked = false;
      try {
        linked = Boolean(context.getProgramParameter(activeProgram, context.LINK_STATUS));
      } catch {
        linked = false;
      }
      if (!linked) return failCached();
      try {
        if (!shadersDeleted) {
          if (vertexShader) context.deleteShader(vertexShader);
          if (fragmentShader) context.deleteShader(fragmentShader);
          shadersDeleted = true;
        }
      } catch {
        // 着色器删除失败不阻断后续装配；上下文丢失会在后续检查中降级。
      }
      let built: GlassBeamRenderer | null = null;
      try {
        built = assembleGlassBeamRenderer(context, canvas, activeProgram);
      } catch {
        built = null;
      }
      if (!built) {
        return failCached();
      }
      renderer = built;
      status = "ready";
      program = null; // 所有权已交给 renderer 闭包，不再由初始化器删除
      rendererByCanvas.set(canvas, built);
      return status;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (status === "ready" && renderer) {
        renderer.dispose?.();
        rendererByCanvas.delete(canvas);
        renderer = null;
        status = "failed";
      } else {
        cleanupResources();
        if (status === "pending") status = "failed";
      }
    },
  };
}

/**
 * 按 canvas 缓存同步 WebGL 渲染器；无 WebGL 环境或编译失败时返回 `null`（不抛异常）。
 *
 * 该入口保持既有同步行为，供不关心并行编译的调用方与兼容测试使用。
 */
export function getGlassBeamRenderer(canvas: HTMLCanvasElement): GlassBeamRenderer | null {
  if (rendererByCanvas.has(canvas)) return rendererByCanvas.get(canvas) ?? null;
  let renderer: GlassBeamRenderer | null = null;
  try {
    renderer = createGlassBeamRenderer(canvas);
  } catch {
    renderer = null;
  }
  rendererByCanvas.set(canvas, renderer);
  return renderer;
}

/**
 * 使 canvas 关联的缓存渲染器失效（webglcontextlost 后调用）。
 *
 * 下一次 `getGlassBeamRenderer` / `startGlassBeamRenderer` 或下一次渲染会重新创建并编译 renderer。
 */
export function invalidateGlassBeamRenderer(canvas: HTMLCanvasElement): void {
  rendererByCanvas.delete(canvas);
}

/**
 * 启动真实激活所需的 WebGL renderer：
 * - 扩展 `KHR_parallel_shader_compile` 可用：只提交 compile/link，返回 pending；调用方每帧调用 `poll()`，
 *   完成前不查询 LINK_STATUS/COMPILE_STATUS、不装配资源、不绘制；完成的那一帧才同步校验并装配。
 * - 扩展不可用：保持既有同步创建路径（会同步查询 COMPILE_STATUS/LINK_STATUS）并返回 ready/failed；
 *   不在此处用延迟查询或永久 2D 降级伪装非阻塞。
 */
export function startGlassBeamRenderer(canvas: HTMLCanvasElement): GlassBeamRendererStart {
  if (rendererByCanvas.has(canvas)) {
    return createSyncGlassBeamStart(rendererByCanvas.get(canvas) ?? null);
  }
  const context = acquireGlassBeamContext(canvas);
  if (!context) {
    rendererByCanvas.set(canvas, null);
    return createSyncGlassBeamStart(null);
  }
  const extension = getParallelCompileExtension(context);
  if (!extension) {
    let renderer: GlassBeamRenderer | null = null;
    try {
      renderer = createGlassBeamRendererFromContext(context, canvas);
    } catch {
      renderer = null;
    }
    rendererByCanvas.set(canvas, renderer);
    return createSyncGlassBeamStart(renderer);
  }
  return createParallelGlassBeamStart(canvas, context, extension);
}

/** 在 program 已确认链接成功后装配 buffer / attrib / uniform 与渲染闭包。 */
function assembleGlassBeamRenderer(
  context: WebGLRenderingContext,
  canvas: HTMLCanvasElement,
  program: WebGLProgram,
): GlassBeamRenderer | null {
  const quadBuffer = context.createBuffer();
  if (!quadBuffer) {
    context.deleteProgram(program);
    return null;
  }
  const borderBuffer = context.createBuffer();
  if (!borderBuffer) {
    context.deleteBuffer(quadBuffer);
    context.deleteProgram(program);
    return null;
  }
  const fullQuadVertices = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
  context.bindBuffer(context.ARRAY_BUFFER, quadBuffer);
  context.bufferData(context.ARRAY_BUFFER, fullQuadVertices, context.STATIC_DRAW);

  const positionLocation = context.getAttribLocation(program, "aPos");
  if (positionLocation < 0) {
    context.deleteBuffer(borderBuffer);
    context.deleteBuffer(quadBuffer);
    context.deleteProgram(program);
    return null;
  }
  context.enableVertexAttribArray(positionLocation);
  context.vertexAttribPointer(positionLocation, 2, context.FLOAT, false, 0, 0);

  const uniforms = {
    uRes: context.getUniformLocation(program, "uRes"),
    uDpr: context.getUniformLocation(program, "uDpr"),
    uOrigin: context.getUniformLocation(program, "uOrigin"),
    uTime: context.getUniformLocation(program, "uTime"),
    uMaxR: context.getUniformLocation(program, "uMaxR"),
    uIsDark: context.getUniformLocation(program, "uIsDark"),
    uSubtle: context.getUniformLocation(program, "uSubtle"),
    uRadius: context.getUniformLocation(program, "uRadius"),
    uReducedTransparency: context.getUniformLocation(program, "uReducedTransparency"),
    uCancelFade: context.getUniformLocation(program, "uCancelFade"),
    uHasBackdrop: context.getUniformLocation(program, "uHasBackdrop"),
    uBackdropPremultiplied: context.getUniformLocation(program, "uBackdropPremultiplied"),
    uBackdrop: context.getUniformLocation(program, "uBackdrop"),
  };

  const setUniform1f = (location: WebGLUniformLocation | null, value: number) => {
    if (location !== null) context.uniform1f(location, value);
  };
  const setUniform1i = (location: WebGLUniformLocation | null, value: number) => {
    if (location !== null && typeof context.uniform1i === "function") {
      context.uniform1i(location, value);
    }
  };
  const setUniform2f = (location: WebGLUniformLocation | null, x: number, y: number) => {
    if (location !== null) context.uniform2f(location, x, y);
  };

  let tailBorderGeometry: TailBorderGeometry | null = null;
  let backdropTexture: WebGLTexture | null = null;
  let hasBackdrop = false;
  let backdropPremultiplied = true;

  const setActiveBuffer = (buffer: WebGLBuffer): void => {
    context.bindBuffer(context.ARRAY_BUFFER, buffer);
    context.enableVertexAttribArray(positionLocation);
    context.vertexAttribPointer(positionLocation, 2, context.FLOAT, false, 0, 0);
  };
  const isContextLost = (): boolean => {
    try {
      return typeof context.isContextLost === "function" && context.isContextLost();
    } catch {
      return true;
    }
  };

  const clearBackdrop = (): void => {
    hasBackdrop = false;
    if (backdropTexture !== null) {
      if (!isContextLost()) {
        if (typeof context.activeTexture === "function") {
          context.activeTexture(context.TEXTURE0);
        }
        if (typeof context.bindTexture === "function") {
          context.bindTexture(context.TEXTURE_2D, null);
        }
        if (typeof context.deleteTexture === "function") {
          context.deleteTexture(backdropTexture);
        }
      }
      backdropTexture = null;
    }
  };

  const setBackdrop = (backdrop: AiActivationBeamBackdrop | null): void => {
    if (isContextLost() || !isValidBeamBackdrop(backdrop)) {
      clearBackdrop();
      return;
    }
    if (
      typeof context.createTexture !== "function" ||
      typeof context.bindTexture !== "function" ||
      typeof context.texParameteri !== "function" ||
      typeof context.texImage2D !== "function"
    ) {
      clearBackdrop();
      return;
    }

    if (!backdropTexture) {
      backdropTexture = context.createTexture();
      if (!backdropTexture) {
        clearBackdrop();
        return;
      }
    }

    if (typeof context.activeTexture === "function") {
      context.activeTexture(context.TEXTURE0);
    }
    context.bindTexture(context.TEXTURE_2D, backdropTexture);
    if (typeof context.pixelStorei === "function") {
      context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, 0);
      context.pixelStorei(context.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      context.pixelStorei(context.UNPACK_ALIGNMENT, 4);
    }
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR);
    // 先分配空显存纹理（0 字节 IPC），再按 <= 256KB 行条带分块上传，防止打死共享内存流缓冲区。
    context.texImage2D(
      context.TEXTURE_2D,
      0,
      context.RGBA,
      backdrop.width,
      backdrop.height,
      0,
      context.RGBA,
      context.UNSIGNED_BYTE,
      null,
    );
    const rowBytes = backdrop.width * 4;
    const rowsPerChunk = Math.max(1, Math.floor(GLASS_BEAM_BACKDROP_UPLOAD_CHUNK_BYTES / rowBytes));
    if (typeof context.texSubImage2D === "function") {
      for (let y = 0; y < backdrop.height; y += rowsPerChunk) {
        const chunkHeight = Math.min(rowsPerChunk, backdrop.height - y);
        const startByte = y * rowBytes;
        const endByte = (y + chunkHeight) * rowBytes;
        context.texSubImage2D(
          context.TEXTURE_2D,
          0,
          0,
          y,
          backdrop.width,
          chunkHeight,
          context.RGBA,
          context.UNSIGNED_BYTE,
          backdrop.pixels.subarray(startByte, endByte),
        );
      }
    } else {
      context.texImage2D(
        context.TEXTURE_2D,
        0,
        context.RGBA,
        backdrop.width,
        backdrop.height,
        0,
        context.RGBA,
        context.UNSIGNED_BYTE,
        backdrop.pixels,
      );
    }
    hasBackdrop = true;
    backdropPremultiplied = backdrop.premultiplied !== false;
  };

  return {
    setBackdrop,
    clearBackdrop,
    render(state: GlassBeamRenderState): void {
      if (isContextLost()) return;
      const width = Math.max(1, state.width);
      const height = Math.max(1, state.height);
      const pixelWidth = Math.max(1, Math.round(width * state.dpr));
      const pixelHeight = Math.max(1, Math.round(height * state.dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }

      context.viewport(0, 0, canvas.width, canvas.height);
      context.clearColor(0, 0, 0, 0);
      context.clear(context.COLOR_BUFFER_BIT);
      context.useProgram(program);
      setUniform2f(uniforms.uRes, width, height);
      setUniform1f(uniforms.uDpr, state.dpr);
      setUniform2f(uniforms.uOrigin, state.originX, state.originY);
      setUniform1f(uniforms.uTime, state.timeSec);
      setUniform1f(uniforms.uMaxR, state.maxR);
      setUniform1f(uniforms.uIsDark, state.isDark ? 1 : 0);
      setUniform1f(uniforms.uSubtle, state.subtle ? 1 : 0);
      setUniform1f(uniforms.uRadius, state.cornerRadius);
      setUniform1f(uniforms.uReducedTransparency, state.reducedTransparency ? 1 : 0);
      setUniform1f(uniforms.uCancelFade, state.cancelFade);

      const waveDurSec = state.subtle
        ? GLASS_BEAM_SUBTLE_WAVE_DURATION_SEC
        : GLASS_BEAM_FULL_WAVE_DURATION_SEC;
      if (state.timeSec >= waveDurSec) {
        setUniform1f(uniforms.uHasBackdrop, 0);
        setUniform1f(uniforms.uBackdropPremultiplied, 1);
        // 尾段只有四周流光有效：跳过窗口中部大片空白像素的 fragment shader。
        if (
          !tailBorderGeometry ||
          tailBorderGeometry.width !== width ||
          tailBorderGeometry.height !== height
        ) {
          tailBorderGeometry = buildTailBorderGeometry(width, height);
          context.bindBuffer(context.ARRAY_BUFFER, borderBuffer);
          context.bufferData(
            context.ARRAY_BUFFER,
            tailBorderGeometry.vertices,
            context.STATIC_DRAW,
          );
        }
        setActiveBuffer(borderBuffer);
        context.drawArrays(context.TRIANGLES, 0, 24);
        return;
      }

      if (hasBackdrop && backdropTexture !== null) {
        if (typeof context.activeTexture === "function") {
          context.activeTexture(context.TEXTURE0);
        }
        if (typeof context.bindTexture === "function") {
          context.bindTexture(context.TEXTURE_2D, backdropTexture);
        }
        setUniform1i(uniforms.uBackdrop, 0);
        setUniform1f(uniforms.uHasBackdrop, 1);
        setUniform1f(uniforms.uBackdropPremultiplied, backdropPremultiplied ? 1 : 0);
      } else {
        setUniform1f(uniforms.uHasBackdrop, 0);
        setUniform1f(uniforms.uBackdropPremultiplied, 1);
      }

      setActiveBuffer(quadBuffer);
      context.drawArrays(context.TRIANGLE_STRIP, 0, 4);
    },
    clear(): void {
      clearBackdrop();
      if (isContextLost()) return;
      context.viewport(0, 0, Math.max(0, canvas.width), Math.max(0, canvas.height));
      context.clearColor(0, 0, 0, 0);
      context.clear(context.COLOR_BUFFER_BIT);
    },

    dispose(): void {
      clearBackdrop();
      if (isContextLost()) return;
      try {
        if (typeof context.deleteBuffer === "function") {
          context.deleteBuffer(quadBuffer);
          context.deleteBuffer(borderBuffer);
        }
        if (typeof context.deleteProgram === "function") context.deleteProgram(program);
      } catch {
        // 上下文失效或环境不支持清理时静默忽略。
      }
    },
  };
}

/** 创建 WebGL 渲染器；任何上下文 / 编译 / 链接失败均返回 `null`。 */
export function createGlassBeamRenderer(canvas: HTMLCanvasElement): GlassBeamRenderer | null {
  const context = acquireGlassBeamContext(canvas);
  if (!context) return null;
  return createGlassBeamRendererFromContext(context, canvas);
}
