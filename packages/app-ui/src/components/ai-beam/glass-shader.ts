/**
 * @file glass-shader.ts
 * @description AI 开启光束的 WebGL1 光学着色器与渲染器。
 *
 * 移植自定稿 v7 原型并合入 UI Designer 终审 3 条光学微调：
 * 1. 单圈纯厚液态玻璃环（无二次余波 / 无中心内环），极弱水晶边棱色散（0.14 暗 / 0.18 浅）；
 * 2. 宣纸浅色移除前侧暗带、仅保留轻折影 `backTrough` 且 shadowAlpha 降至 0.07（暖灰阴影）；
 * 3. 四周液态彩虹流光：炭焙深色保持防眩光 0.60 / 0.52 并提高朱砂与暖金纯度；宣纸浅色压低 cIris 权重至 0.62。
 * 另支持 `uReducedTransparency`（四周内辉收窄至 25%）与 `uCancelFade`（180ms 柔和中止淡出）。
 */

/** WebGL1 顶点着色器（全屏三角带）。 */
export const GLASS_BEAM_VERTEX_SHADER = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/** WebGL1 片元着色器（单圈厚液态玻璃环 + 四周液态彩虹流光）。 */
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
  vec2 rDir = dist > 0.001 ? (v / dist) : vec2(1.0, 0.0);
  float ang = atan(v.y, v.x);

  // 极克制的有机液态起伏，保持圆润厚玻璃环形态。
  float f1 = sin(ang * 3.0 - uTime * 1.8 + dist * 0.005);
  float f2 = cos(ang * 5.0 + uTime * 1.2 - dist * 0.004);
  float warpAmt = mix(9.0, 5.0, uSubtle) * smoothstep(20.0, 220.0, dist);
  float dWarp = dist + (f1 * 0.6 + f2 * 0.4) * warpAmt;

  // 纯净光学水晶色（暗色温润月光银白防刺眼，浅色洁白高透）。
  vec3 cSpec   = uIsDark > 0.5 ? vec3(0.94, 0.93, 0.91) : vec3(1.00, 1.00, 1.00);
  vec3 cGlassTint = uIsDark > 0.5 ? vec3(0.84, 0.88, 0.92) : vec3(0.96, 0.98, 1.00);
  // 浅色阴影微暖为 (0.32, 0.28, 0.24)，避免宣纸纸面上出现灰脏暗带。
  vec3 cShadow = uIsDark > 0.5 ? vec3(0.02, 0.02, 0.025) : vec3(0.32, 0.28, 0.24);
  float amp = mix(1.0, 0.66, uSubtle);

  // 1) 极短起手液滴光（0..200ms）。
  float tCore = clamp(uTime / mix(0.22, 0.16, uSubtle), 0.0, 1.0);
  float coreEnv = smoothstep(0.0, 0.14, tCore) * pow(1.0 - tCore, 1.8);
  float coreLens = exp(-(dist * dist) / max(1.0, 2.0 * 30.0 * 30.0));
  float eCore = coreLens * coreEnv * (uIsDark > 0.5 ? 0.22 : 0.42) * amp;

  // 2) 唯一的一道厚液态玻璃环（单圈，无二次余波、无中心内环）。
  float waveDur = mix(1.24, 0.68, uSubtle);
  float tWave = clamp(uTime / waveDur, 0.0, 1.0);
  float waveR = easeOutQuart(tWave) * (uMaxR * 1.15);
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

  // 3) 定稿：末尾窗口四周液态彩虹流动。
  vec2 centered = p - uRes * 0.5;
  float sd = sdRoundedBox(centered, uRes * 0.5 - vec2(1.0), uRadius);
  float insideMask = smoothstep(1.5, -0.5, sd);
  float edgeDist = max(0.0, -sd);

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

  // === 光学合成 ===
  // 玻璃高光饱满清透，涟漪彩虹大幅压低至轻盈微闪（0.14 暗 / 0.18 浅）。
  float glassWhiteGain = uIsDark > 0.5 ? 0.46 : 0.92;
  float glassRefrGain  = uIsDark > 0.5 ? 0.14 : 0.18;

  float eGlassBody = (fresnel * 0.54 + innerLip * 0.42 + h * 0.12) * waveEnv * glassWhiteGain * amp;
  float eGlassSpec = (outerLip * 0.78 + spec * 1.05) * waveEnv * glassWhiteGain * amp;
  float eGlassRefr = refractionStrength * waveEnv * glassRefrGain * amp;

  float periThemeGain = uIsDark > 0.5 ? 0.52 : 0.96;
  float periWeight = (crispRim * (0.68 + 0.36 * comet) + nearGlow * (0.46 + 0.22 * comet) + innerFade * (0.22 + 0.12 * comet));
  float ePeri = periWeight * periEnv * periThemeGain * amp;

  vec3 lightCol = vec3(0.0);
  lightCol += cSpec * (eCore + eGlassSpec);
  lightCol += cGlassTint * eGlassBody;
  lightCol += (subtleDispCol / max(0.001, refractionStrength)) * eGlassRefr;
  lightCol += periCol * ePeri;

  float lightEnergy = eCore + eGlassSpec + eGlassBody + eGlassRefr * 0.85 + ePeri * 0.90;
  vec3 finalLightCol = lightCol / max(0.0001, lightEnergy);

  float maxAlpha = uIsDark > 0.5 ? 0.60 : 0.88;
  float lightAlpha = clamp(lightEnergy * (uIsDark > 0.5 ? 0.80 : 0.76), 0.0, maxAlpha);

  vec3 premulShadow = cShadow * shadowAlpha;
  vec3 premulLight  = clamp(finalLightCol, 0.0, 1.0) * lightAlpha;

  vec3 outPremul = premulLight + premulShadow * (1.0 - lightAlpha);
  float outAlpha = clamp(lightAlpha + shadowAlpha * (1.0 - lightAlpha), 0.0, maxAlpha);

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

/** 玻璃光束 WebGL 渲染器。 */
export interface GlassBeamRenderer {
  render(state: GlassBeamRenderState): void;
}

const rendererByCanvas = new WeakMap<HTMLCanvasElement, GlassBeamRenderer | null>();

/**
 * 按 canvas 缓存 WebGL 渲染器；无 WebGL 环境或编译失败时返回 `null`（不抛异常）。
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

/** 创建 WebGL 渲染器；任何上下文 / 编译 / 链接失败均返回 `null`。 */
export function createGlassBeamRenderer(canvas: HTMLCanvasElement): GlassBeamRenderer | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
    }) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;

  const compileShader = (type: number, source: string): WebGLShader | null => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const vertexShader = compileShader(gl.VERTEX_SHADER, GLASS_BEAM_VERTEX_SHADER);
  const fragmentShader = compileShader(gl.FRAGMENT_SHADER, GLASS_BEAM_FRAGMENT_SHADER);
  if (!vertexShader || !fragmentShader) {
    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const positionLocation = gl.getAttribLocation(program, "aPos");
  if (positionLocation < 0) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    return null;
  }
  gl.enableVertexAttribArray(positionLocation);
  gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

  const uniforms = {
    uRes: gl.getUniformLocation(program, "uRes"),
    uDpr: gl.getUniformLocation(program, "uDpr"),
    uOrigin: gl.getUniformLocation(program, "uOrigin"),
    uTime: gl.getUniformLocation(program, "uTime"),
    uMaxR: gl.getUniformLocation(program, "uMaxR"),
    uIsDark: gl.getUniformLocation(program, "uIsDark"),
    uSubtle: gl.getUniformLocation(program, "uSubtle"),
    uRadius: gl.getUniformLocation(program, "uRadius"),
    uReducedTransparency: gl.getUniformLocation(program, "uReducedTransparency"),
    uCancelFade: gl.getUniformLocation(program, "uCancelFade"),
  };

  const setUniform1f = (location: WebGLUniformLocation | null, value: number) => {
    if (location !== null) gl.uniform1f(location, value);
  };
  const setUniform2f = (location: WebGLUniformLocation | null, x: number, y: number) => {
    if (location !== null) gl.uniform2f(location, x, y);
  };

  return {
    render(state: GlassBeamRenderState): void {
      const width = Math.max(1, state.width);
      const height = Math.max(1, state.height);
      const pixelWidth = Math.max(1, Math.round(width * state.dpr));
      const pixelHeight = Math.max(1, Math.round(height * state.dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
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
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}
