// @vitest-environment jsdom
/**
 * @file ai-activation-beam.test.tsx
 * @description AI 开启光束组件行为、滤镜生命周期、降级路径与着色器终审微调断言。
 */
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AiActivationBeamOverlay,
  type AiActivationBeamOverlayProps,
  type AiActivationBeamTrigger,
} from "../src/components/ai-beam/AiActivationBeamOverlay";
import {
  clearAllBeamBackdropsForTests,
  releaseBeamBackdrop,
  storeBeamBackdrop,
  takeBeamBackdrop,
} from "../src/components/ai-beam/backdrop-store";
import {
  GLASS_RING_EDGE_GUARD_PX,
  getEdgeGuardMaskDataUrl,
  getGlassRingDisplacementDataUrl,
} from "../src/components/ai-beam/displacement-map";
import {
  GLASS_BEAM_FRAGMENT_SHADER,
  GLASS_BEAM_VERTEX_SHADER,
} from "../src/components/ai-beam/glass-shader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MediaPreferences {
  readonly reducedMotion?: boolean;
  readonly reducedTransparency?: boolean;
}

let root: Root;
let rootContainer: HTMLDivElement;
let targetElement: HTMLDivElement;
let onComplete: ReturnType<typeof vi.fn<(triggerId: string) => void>>;
let getContextSpy: ReturnType<typeof vi.spyOn>;
let nowMs = 1000;
let nextFrameId = 1;
const pendingFrames = new Map<number, FrameRequestCallback>();

/** 安装可控的 rAF 调度器与 performance.now 时钟。 */
function installFrameScheduler(): void {
  nowMs = 1000;
  nextFrameId = 1;
  pendingFrames.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId;
    nextFrameId += 1;
    pendingFrames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    pendingFrames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
}

/** 安装可控的 prefers-reduced-motion / transparency 媒体查询替身。 */
function installMediaPreferences(preferences: MediaPreferences = {}): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      let matches = false;
      if (query.includes("prefers-reduced-motion")) matches = Boolean(preferences.reducedMotion);
      if (query.includes("prefers-reduced-transparency")) {
        matches = Boolean(preferences.reducedTransparency);
      }
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      } as unknown as MediaQueryList;
    }),
  );
}

/** 推进受控帧时钟并可批量触发已调度帧。 */
function stepFrames(durationMs: number, stepMs = 16): void {
  const end = nowMs + durationMs;
  while (nowMs < end) {
    nowMs = Math.min(end, nowMs + stepMs);
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    for (const callback of callbacks) callback(nowMs);
  }
}

function fullTrigger(overrides: Partial<AiActivationBeamTrigger> = {}): AiActivationBeamTrigger {
  return {
    id: "beam-1",
    originX: 120,
    originY: 90,
    intensity: "full",
    ...overrides,
  };
}

function renderOverlay(overrides: Partial<AiActivationBeamOverlayProps> = {}): void {
  const props: AiActivationBeamOverlayProps = {
    trigger: null,
    theme: "light",
    refractionTargetRef: { current: targetElement },
    onComplete,
    ...overrides,
  };
  act(() => {
    root.render(<AiActivationBeamOverlay {...props} />);
  });
}

function beamRoot(): HTMLElement {
  const element = rootContainer.querySelector<HTMLElement>("[data-ai-beam-state]");
  expect(element).not.toBeNull();
  return element!;
}

interface FakeWebGL {
  readonly gl: WebGLRenderingContext;
  readonly uniform1fCalls: Map<string, number[]>;
  readonly uniform1iCalls: Map<string, number[]>;
  readonly uniform2fCalls: Map<string, Array<[number, number]>>;
  readonly drawArrays: ReturnType<typeof vi.fn>;
  readonly createTexture: ReturnType<typeof vi.fn>;
  readonly deleteTexture: ReturnType<typeof vi.fn>;
  readonly bindTexture: ReturnType<typeof vi.fn>;
  readonly texParameteri: ReturnType<typeof vi.fn>;
  readonly texImage2D: ReturnType<typeof vi.fn>;
  readonly texSubImage2D: ReturnType<typeof vi.fn>;
  readonly pixelStorei: ReturnType<typeof vi.fn>;
}

/** 构造最小 WebGL 上下文替身，验证渲染器调用、纹理生命周期与 uniform 传递。 */
function createFakeWebGL(): FakeWebGL {
  const uniformLocations = new Map<string, { readonly name: string }>();
  const uniform1fCalls = new Map<string, number[]>();
  const uniform1iCalls = new Map<string, number[]>();
  const uniform2fCalls = new Map<string, Array<[number, number]>>();
  const drawArrays = vi.fn();
  const createTexture = vi.fn(() => ({ id: Math.random() }));
  const deleteTexture = vi.fn();
  const bindTexture = vi.fn();
  const texParameteri = vi.fn();
  const texImage2D = vi.fn();
  const texSubImage2D = vi.fn();
  const pixelStorei = vi.fn();
  const gl = {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ARRAY_BUFFER: 34962,
    STATIC_DRAW: 35044,
    FLOAT: 5126,
    TRIANGLE_STRIP: 5,
    TRIANGLES: 4,
    COLOR_BUFFER_BIT: 16384,
    TEXTURE_2D: 3553,
    TEXTURE0: 33984,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    CLAMP_TO_EDGE: 33071,
    LINEAR: 9729,
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    UNPACK_FLIP_Y_WEBGL: 37440,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 37441,
    UNPACK_ALIGNMENT: 3317,
    isContextLost: vi.fn(() => false),
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    useProgram: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    createTexture,
    deleteTexture,
    bindTexture,
    activeTexture: vi.fn(),
    pixelStorei,
    texParameteri,
    texImage2D,
    texSubImage2D,
    getUniformLocation: vi.fn((_program: unknown, name: string) => {
      let location = uniformLocations.get(name);
      if (!location) {
        location = { name };
        uniformLocations.set(name, location);
      }
      return location;
    }),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    uniform1f: vi.fn((location: { readonly name: string } | null, value: number) => {
      if (!location) return;
      const list = uniform1fCalls.get(location.name) ?? [];
      list.push(value);
      uniform1fCalls.set(location.name, list);
    }),
    uniform1i: vi.fn((location: { readonly name: string } | null, value: number) => {
      if (!location) return;
      const list = uniform1iCalls.get(location.name) ?? [];
      list.push(value);
      uniform1iCalls.set(location.name, list);
    }),
    uniform2f: vi.fn((location: { readonly name: string } | null, x: number, y?: number) => {
      if (!location) return;
      const list = uniform2fCalls.get(location.name) ?? [];
      list.push([x, y ?? Number.NaN]);
      uniform2fCalls.set(location.name, list);
    }),
    drawArrays,
  } as unknown as WebGLRenderingContext;
  return {
    gl,
    uniform1fCalls,
    uniform1iCalls,
    uniform2fCalls,
    drawArrays,
    createTexture,
    deleteTexture,
    bindTexture,
    texParameteri,
    texImage2D,
    texSubImage2D,
    pixelStorei,
  };
}

beforeEach(() => {
  installFrameScheduler();
  installMediaPreferences();
  getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(null as never);
  rootContainer = document.createElement("div");
  rootContainer.style.width = "800px";
  rootContainer.style.height = "600px";
  document.body.append(rootContainer);
  targetElement = document.createElement("div");
  document.body.append(targetElement);
  root = createRoot(rootContainer);
  onComplete = vi.fn<(triggerId: string) => void>();
});

afterEach(() => {
  act(() => root.unmount());
  rootContainer.remove();
  targetElement.remove();
  pendingFrames.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AiActivationBeamOverlay", () => {
  it("StrictMode 双重 effect 挂载后仍会重新启动同一 trigger 并正常完成", () => {
    act(() => {
      root.render(
        <StrictMode>
          <AiActivationBeamOverlay
            trigger={fullTrigger({ id: "beam-strict" })}
            theme="light"
            refractionTargetRef={{ current: targetElement }}
            onComplete={onComplete}
          />
        </StrictMode>,
      );
    });

    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    act(() => stepFrames(600));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    act(() => stepFrames(2600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(targetElement.style.filter).toBe("");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-strict");
  });

  it("idle 时无滤镜零 RAF；触发后进入 running 并挂载带四边 20px 防拉歪蒙版的滤镜，完成后清理回 idle", () => {
    renderOverlay();

    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    expect(pendingFrames.size).toBe(0);
    expect(targetElement.style.filter).toBe("");
    const idleCanvas = rootContainer.querySelector<HTMLCanvasElement>("[data-ai-beam-canvas]");
    expect(idleCanvas).not.toBeNull();
    // idle 常驻隐藏：visibility hidden + opacity 0，但 canvas 保留复用。
    expect(beamRoot().style.visibility).toBe("hidden");
    expect(beamRoot().style.opacity).toBe("0");

    renderOverlay({ trigger: fullTrigger() });

    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(beamRoot().getAttribute("aria-hidden")).toBe("true");
    expect(beamRoot().style.pointerEvents).toBe("none");
    expect(beamRoot().style.visibility).toBe("visible");
    expect(beamRoot().style.opacity).toBe("1");

    const filterElement = rootContainer.querySelector("filter");
    expect(filterElement).not.toBeNull();
    expect(filterElement!.getAttribute("filterUnits")).toBe("objectBoundingBox");
    expect(filterElement!.getAttribute("primitiveUnits")).toBe("userSpaceOnUse");
    expect(filterElement!.getAttribute("data-ai-beam-filter-mode")).toBe("rgb");
    expect(filterElement!.querySelectorAll("feDisplacementMap")).toHaveLength(3);

    // SVG 边缘防拉歪蒙版结构断言：20px 安全羽化蒙版 + ringGuarded 合成链 + 中性底。
    const edgeMask = filterElement!.querySelector('feImage[data-ai-beam-role="edge-guard-mask"]');
    expect(edgeMask).not.toBeNull();
    expect(edgeMask!.getAttribute("data-ai-beam-edge-guard-px")).toBe(
      String(GLASS_RING_EDGE_GUARD_PX),
    );
    expect(edgeMask!.getAttribute("preserveAspectRatio")).toBe("none");
    const maskHref = edgeMask!.getAttribute("href");
    expect(maskHref?.startsWith("data:image/svg+xml")).toBe(true);
    const decodedMask = decodeURIComponent(maskHref!.split(",")[1] ?? "");
    expect(decodedMask).toContain('data-edge-guard-px="20"');
    expect(decodedMask).toContain('stop-opacity="0"');
    expect(decodedMask).toContain('stop-opacity="1"');

    const guardComposite = filterElement!.querySelector('feComposite[in="ring"][in2="edgeMask"]');
    expect(guardComposite).not.toBeNull();
    expect(guardComposite!.getAttribute("operator")).toBe("in");
    expect(guardComposite!.getAttribute("result")).toBe("ringGuarded");

    const neutralFlood = filterElement!.querySelector("feFlood");
    expect(neutralFlood).not.toBeNull();
    expect(neutralFlood!.getAttribute("flood-color")).toBe("rgb(128,128,128)");

    const mapComposite = filterElement!.querySelector(
      'feComposite[in="ringGuarded"][in2="neutral"]',
    );
    expect(mapComposite).not.toBeNull();
    expect(mapComposite!.getAttribute("operator")).toBe("over");
    expect(mapComposite!.getAttribute("result")).toBe("map");

    // 主波经过时：位移图几何更新、目标内容层挂上滤镜、三通道色散 scale 递增。
    act(() => stepFrames(300));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    const ringImage = filterElement!.querySelector(
      'feImage[data-ai-beam-role="ring-displacement"]',
    );
    expect(parseFloat(ringImage!.getAttribute("width") ?? "0")).toBeGreaterThan(10);
    const displacements = [...filterElement!.querySelectorAll("feDisplacementMap")];
    const scales = displacements.map((element) => parseFloat(element.getAttribute("scale") ?? "0"));
    expect(scales.every((scale) => scale > 0)).toBe(true);
    const [redScale, greenScale, blueScale] = scales;
    expect(redScale!).toBeGreaterThanOrEqual(greenScale!);
    expect(greenScale!).toBeGreaterThanOrEqual(blueScale!);

    // 波纹一过（waveDur=1.24s）立即清空 style.filter 并卸载滤镜，但四周流光仍在 running。
    act(() => stepFrames(1000));
    expect(targetElement.style.filter).toBe("");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");

    // 全流程 2.82s 结束后回到 idle、触发 onComplete、画布清空且无残留 RAF。
    act(() => stepFrames(1600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-1");
    expect(targetElement.style.filter).toBe("");
    const canvas = rootContainer.querySelector<HTMLCanvasElement>("[data-ai-beam-canvas]");
    expect(canvas).toBe(idleCanvas);
    expect(beamRoot().style.visibility).toBe("hidden");
    expect(beamRoot().style.opacity).toBe("0");
    expect(pendingFrames.size).toBe(0);
  });

  it("cancelToken 递增立即卸除文字折射滤镜，180ms 内柔和中止后再回 idle", () => {
    renderOverlay({ trigger: fullTrigger(), cancelToken: 0 });
    act(() => stepFrames(250));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    expect(rootContainer.querySelector("filter")).not.toBeNull();

    renderOverlay({ trigger: fullTrigger(), cancelToken: 1 });
    expect(targetElement.style.filter).toBe("");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");

    // 180ms 淡出期间不硬切；未到 180ms 仍为 running。
    act(() => stepFrames(96));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(onComplete).not.toHaveBeenCalled();

    act(() => stepFrames(112));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-1");
    expect(pendingFrames.size).toBe(0);
  });

  it("prefers-reduced-motion: reduce 走静默降级：不挂载 SVG 滤镜、不创建 WebGL/2D 画布，仅主题色细边柔光淡入淡出", () => {
    installMediaPreferences({ reducedMotion: true });
    renderOverlay({ trigger: fullTrigger() });

    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    expect(getContextSpy).not.toHaveBeenCalled();
    const fallback = rootContainer.querySelector<HTMLDivElement>(
      '[data-ai-beam-fallback="reduced-motion"]',
    );
    expect(fallback).not.toBeNull();
    expect(fallback!.style.boxShadow).toContain("var(--theme-primary)");
    expect(fallback!.style.boxShadow).toContain("var(--theme-primary-soft)");
    expect(fallback!.style.opacity).toBe("0");

    // 220ms 淡入后进入 380ms 停留期。
    act(() => stepFrames(400));
    expect(fallback!.style.opacity).toBe("1");
    expect(rootContainer.querySelector("filter")).toBeNull();

    // 总时长 900ms 结束后回 idle 并回调。
    act(() => stepFrames(520));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-1");
    expect(rootContainer.querySelector('[data-ai-beam-fallback="reduced-motion"]')).toBeNull();
    expect(getContextSpy).not.toHaveBeenCalled();
    expect(pendingFrames.size).toBe(0);
  });

  it("refractionMode: single 只渲染单通道位移滤镜，off 不挂载任何 SVG 滤镜", () => {
    renderOverlay({ trigger: fullTrigger(), refractionMode: "single" });
    const filterElement = rootContainer.querySelector("filter");
    expect(filterElement).not.toBeNull();
    expect(filterElement!.getAttribute("data-ai-beam-filter-mode")).toBe("single");
    expect(filterElement!.querySelectorAll("feDisplacementMap")).toHaveLength(1);
    expect(filterElement!.querySelectorAll("feColorMatrix")).toHaveLength(0);
    act(() => stepFrames(300));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    const singleScale = parseFloat(
      filterElement!.querySelector("feDisplacementMap")!.getAttribute("scale") ?? "0",
    );
    expect(singleScale).toBeGreaterThan(0);
    act(() => stepFrames(2600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(targetElement.style.filter).toBe("");

    renderOverlay({ trigger: null, refractionMode: "off" });
    renderOverlay({ trigger: fullTrigger({ id: "beam-off" }), refractionMode: "off" });
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    act(() => stepFrames(500));
    expect(targetElement.style.filter).toBe("");
    act(() => stepFrames(2500));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenLastCalledWith("beam-off");
  });

  it("WebGL 上下文不可用或抛错时优雅降级并在定时结束后完成，绝不抛异常", () => {
    getContextSpy.mockImplementation(() => {
      throw new Error("WebGL unavailable");
    });
    renderOverlay({ trigger: fullTrigger() });
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(() => {
      act(() => stepFrames(3000));
    }).not.toThrow();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledWith("beam-1");
    expect(targetElement.style.filter).toBe("");
    expect(pendingFrames.size).toBe(0);
  });

  it("trigger.id 变化时替换旧实例不叠加多层 RAF，且延迟阶段不提前挂折射滤镜", () => {
    renderOverlay({ trigger: fullTrigger({ id: "beam-first", delayMs: 400 }) });
    expect(pendingFrames.size).toBe(1);
    act(() => stepFrames(200));
    expect(targetElement.style.filter).toBe("");
    expect(pendingFrames.size).toBe(1);

    renderOverlay({ trigger: fullTrigger({ id: "beam-second" }) });
    expect(pendingFrames.size).toBe(1);
    expect(rootContainer.querySelectorAll("filter")).toHaveLength(1);
    act(() => stepFrames(300));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    act(() => stepFrames(2600));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-second");
  });

  it("subtle 强度仅做卡片内轻量呼应：不挂载 SVG 滤镜且 1.24s 后完成", () => {
    renderOverlay({ trigger: fullTrigger({ id: "beam-subtle", intensity: "subtle" }) });
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(targetElement.style.filter).toBe("");
    act(() => stepFrames(700));
    expect(targetElement.style.filter).toBe("");
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    act(() => stepFrames(600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledWith("beam-subtle");
    expect(pendingFrames.size).toBe(0);
  });

  it("WebGL 可用时写入主题 / 降低透明度 / 取消淡出 uniform 并绘制", () => {
    installMediaPreferences({ reducedTransparency: true });
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);

    renderOverlay({
      trigger: fullTrigger({ id: "beam-webgl" }),
      theme: "dark",
      cancelToken: 0,
    });
    act(() => stepFrames(250));
    expect(fake.drawArrays).toHaveBeenCalled();
    const lastUniform1f = (name: string) => fake.uniform1fCalls.get(name)?.at(-1);
    expect(lastUniform1f("uIsDark")).toBe(1);
    expect(lastUniform1f("uSubtle")).toBe(0);
    expect(lastUniform1f("uReducedTransparency")).toBe(1);
    expect(lastUniform1f("uCancelFade")).toBe(1);
    expect(fake.uniform2fCalls.get("uOrigin")?.at(-1)).toEqual([120, 90]);

    renderOverlay({
      trigger: fullTrigger({ id: "beam-webgl" }),
      theme: "dark",
      cancelToken: 1,
    });
    act(() => stepFrames(80));
    const fadeDuringCancel = lastUniform1f("uCancelFade");
    expect(fadeDuringCancel).toBeDefined();
    expect(fadeDuringCancel!).toBeGreaterThan(0);
    expect(fadeDuringCancel!).toBeLessThan(1);

    act(() => stepFrames(160));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledWith("beam-webgl");
  });

  it("常驻复用已编译 WebGL renderer，webglcontextlost 失效缓存并在 restored 后下一帧自动重建", () => {
    const fake = createFakeWebGL();
    const createProgram = fake.gl.createProgram as unknown as ReturnType<typeof vi.fn>;
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const webglContextCalls = () =>
      getContextSpy.mock.calls.filter((args: unknown[]) => args[0] === "webgl").length;

    renderOverlay();
    renderOverlay({ trigger: fullTrigger({ id: "beam-reuse-1" }) });
    act(() => stepFrames(300));
    expect(webglContextCalls()).toBe(1);
    expect(createProgram).toHaveBeenCalledTimes(1);
    const canvas = rootContainer.querySelector<HTMLCanvasElement>("[data-ai-beam-canvas]");
    expect(canvas).not.toBeNull();

    act(() => stepFrames(2700));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(canvas?.width).toBeGreaterThan(0);
    expect(canvas?.height).toBeGreaterThan(0);

    // 第二次触发复用同一个常驻 canvas 与已编译 renderer，不再重复创建 program。
    renderOverlay({ trigger: fullTrigger({ id: "beam-reuse-2" }) });
    act(() => stepFrames(300));
    expect(createProgram).toHaveBeenCalledTimes(1);
    expect(webglContextCalls()).toBe(1);

    const lostEvent = new Event("webglcontextlost", { cancelable: true });
    canvas!.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    canvas!.dispatchEvent(new Event("webglcontextrestored"));
    act(() => stepFrames(32));
    expect(createProgram).toHaveBeenCalledTimes(2);
    expect(webglContextCalls()).toBe(2);
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");

    act(() => stepFrames(2700));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
  });

  it("主波 1.24s 结束后切换为 4 条边带 / 8 三角形（TRIANGLES 24 顶点）遥测流光", () => {
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);

    renderOverlay({ trigger: fullTrigger({ id: "beam-tail" }) });
    act(() => stepFrames(300));
    expect(
      fake.drawArrays.mock.calls.some(
        (call) => call[0] === fake.gl.TRIANGLE_STRIP && call[2] === 4,
      ),
    ).toBe(true);
    expect(
      fake.drawArrays.mock.calls.some((call) => call[0] === fake.gl.TRIANGLES && call[2] === 24),
    ).toBe(false);

    act(() => stepFrames(1100));
    const tailCall = fake.drawArrays.mock.calls.find(
      (call) => call[0] === fake.gl.TRIANGLES && call[2] === 24,
    );
    expect(tailCall).toBeDefined();
    const lastDraw = fake.drawArrays.mock.calls.at(-1);
    expect(lastDraw?.[0]).toBe(fake.gl.TRIANGLES);
    expect(lastDraw?.[2]).toBe(24);
    // 尾段条带几何：24 顶点 × 2 float = 48 float 上传到边带 VBO。
    const borderUpload = (
      fake.gl.bufferData as unknown as ReturnType<typeof vi.fn>
    ).mock.calls.find(
      (call: unknown[]) => call[1] instanceof Float32Array && call[1].length === 48,
    );
    expect(borderUpload).toBeDefined();

    act(() => stepFrames(1600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
  });

  it("ResizeObserver 缓存尺寸，逐帧渲染彻底不再调用 canvas.getBoundingClientRect", () => {
    let observerCallback: ResizeObserverCallback | null = null;
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallback = callback;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver as unknown as typeof ResizeObserver);
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const rectSpy = vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800,
      height: 600,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    renderOverlay();
    expect(observerCallback).not.toBeNull();
    const rectCallsAfterMount = rectSpy.mock.calls.length;
    expect(rectCallsAfterMount).toBeGreaterThan(0);

    renderOverlay({ trigger: fullTrigger({ id: "beam-resize" }) });
    act(() => stepFrames(500));
    expect(rectSpy.mock.calls.length).toBe(rectCallsAfterMount);
    expect(fake.uniform2fCalls.get("uRes")?.at(-1)).toEqual([800, 600]);

    act(() => {
      observerCallback?.(
        [
          {
            contentRect: { width: 1024, height: 768 },
          } as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
    });
    act(() => stepFrames(32));
    expect(fake.uniform2fCalls.get("uRes")?.at(-1)).toEqual([1024, 768]);
    expect(rectSpy.mock.calls.length).toBe(rectCallsAfterMount);
    act(() => stepFrames(1000));
    expect(rectSpy.mock.calls.length).toBe(rectCallsAfterMount);
    act(() => stepFrames(1500));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
  });

  it("DEV 下带 debugLabel 的单次光晕结束后输出一行 ai-beam-perf 遥测", () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);

    renderOverlay({
      trigger: fullTrigger({ id: "beam-perf", delayMs: 60, receiveLagMs: 42 }),
      debugLabel: "main",
    });
    act(() => stepFrames(3000));

    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy.mock.calls[0]?.[0]).toBe("[ai-beam-perf]");
    const report = infoSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(report).toMatchObject({
      label: "main",
      delayMs: 60,
      receiveLagMs: 42,
      refractionBackend: "svg-rgb",
    });
    expect(report.totalFrames).toBeGreaterThan(0);
    expect(report.waveFrames).toBeGreaterThan(0);
    expect(report.waveP95Ms).toBeGreaterThan(0);
    expect(report.waveMaxMs).toBeGreaterThan(0);
    expect(report.tailP95Ms).toBeGreaterThan(0);
  });

  it("传入有效 backdrop 时上传 WebGL 纹理走纯 GPU 折射，不挂载 SVG filter 并在 1.24s 后释放纹理", () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const onBackdropUpload = vi.fn();
    const onFirstFrame = vi.fn();
    const onPerfReport = vi.fn();
    const pixels = new Uint8Array(4 * 4 * 4).fill(255);
    const backdropToken = storeBeamBackdrop(
      { width: 4, height: 4, pixels, premultiplied: true },
      "main",
    )!;

    const trigger = fullTrigger({
      id: "beam-gpu-1",
      backdropToken,
    });
    expect("backdrop" in trigger).toBe(false);

    renderOverlay({
      trigger,
      debugLabel: "main",
      onBackdropUpload,
      onFirstFrame,
      onPerfReport,
    });

    // takeBeamBackdrop 在上传时已消费并删除 store 条目，防止 JS 侧常驻大缓冲。
    expect(takeBeamBackdrop(backdropToken)).toBeNull();

    // 关闭 MSAA 与 depth/stencil 以避免 Retina 2x 全屏 2D quad 无用带宽开销。
    expect(getContextSpy).toHaveBeenCalledWith("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });

    // 上传纹理且不翻转 Y、不重复预乘、使用 4 字节对齐与 CLAMP_TO_EDGE + LINEAR。
    expect(fake.createTexture).toHaveBeenCalledTimes(1);
    expect(fake.pixelStorei).toHaveBeenCalledWith(fake.gl.UNPACK_FLIP_Y_WEBGL, 0);
    expect(fake.pixelStorei).toHaveBeenCalledWith(fake.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    expect(fake.pixelStorei).toHaveBeenCalledWith(fake.gl.UNPACK_ALIGNMENT, 4);
    expect(fake.texParameteri).toHaveBeenCalledWith(
      fake.gl.TEXTURE_2D,
      fake.gl.TEXTURE_WRAP_S,
      fake.gl.CLAMP_TO_EDGE,
    );
    expect(fake.texParameteri).toHaveBeenCalledWith(
      fake.gl.TEXTURE_2D,
      fake.gl.TEXTURE_MIN_FILTER,
      fake.gl.LINEAR,
    );
    expect(fake.texImage2D).toHaveBeenCalledWith(
      fake.gl.TEXTURE_2D,
      0,
      fake.gl.RGBA,
      4,
      4,
      0,
      fake.gl.RGBA,
      fake.gl.UNSIGNED_BYTE,
      null,
    );
    expect(fake.texSubImage2D).toHaveBeenCalledWith(
      fake.gl.TEXTURE_2D,
      0,
      0,
      0,
      4,
      4,
      fake.gl.RGBA,
      fake.gl.UNSIGNED_BYTE,
      pixels,
    );
    expect(onBackdropUpload).toHaveBeenCalledTimes(1);
    expect(onBackdropUpload).toHaveBeenCalledWith(
      expect.objectContaining({ triggerId: "beam-gpu-1", width: 4, height: 4 }),
    );
    expect(onFirstFrame).not.toHaveBeenCalled();

    // 同 trigger.id 的 React 重渲染绝不能重复上传纹理。
    renderOverlay({
      trigger: fullTrigger({
        id: "beam-gpu-1",
        backdropToken,
      }),
      theme: "dark",
      debugLabel: "main",
      onBackdropUpload,
      onFirstFrame,
      onPerfReport,
    });
    expect(fake.texSubImage2D).toHaveBeenCalledTimes(1);
    expect(onBackdropUpload).toHaveBeenCalledTimes(1);

    // 绝不挂载 SVG 滤镜或写入 style.filter。
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    expect(targetElement.style.filter).toBe("");

    // 首帧之后才触发 onFirstFrame，并携带 drawMs；主波期内（0..500ms）uHasBackdrop = 1。
    act(() => stepFrames(500));
    expect(onFirstFrame).toHaveBeenCalledTimes(1);
    expect(onFirstFrame).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerId: "beam-gpu-1",
        refractionBackend: "gpu-backdrop",
      }),
    );
    expect(typeof onFirstFrame.mock.calls[0]?.[0]?.drawMs).toBe("number");
    expect(fake.uniform1fCalls.get("uHasBackdrop")?.includes(1)).toBe(true);
    expect(targetElement.style.filter).toBe("");
    expect(fake.deleteTexture).not.toHaveBeenCalled();

    // 越过 1.24s 波尾：立刻 deleteTexture 释放显存并切回 uHasBackdrop = 0。
    act(() => stepFrames(850));
    expect(fake.deleteTexture).toHaveBeenCalledTimes(1);
    expect(fake.uniform1fCalls.get("uHasBackdrop")?.at(-1)).toBe(0);

    act(() => stepFrames(1700));
    expect(infoSpy.mock.calls[0]?.[1]).toMatchObject({
      label: "main",
      refractionBackend: "gpu-backdrop",
    });
    expect(onPerfReport).toHaveBeenCalledTimes(1);
    expect(typeof onPerfReport.mock.calls[0]?.[0]?.nextRafMs).toBe("number");
    clearAllBeamBackdropsForTests();
  });

  it("大于 256KB 的底图按 <= 256KB 行条带分块调用 texSubImage2D 上传并支持 context lost 回调", () => {
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const onContextLost = vi.fn();

    // 512 x 256 RGBA = 524,288 bytes (512KB) -> 必须拆成两片 512 x 128 (256KB)。
    const width = 512;
    const height = 256;
    const pixels = new Uint8Array(width * height * 4);
    const backdropToken = storeBeamBackdrop({ width, height, pixels, premultiplied: true }, "main");
    renderOverlay({
      trigger: fullTrigger({
        id: "beam-chunked-upload",
        backdropToken,
      }),
      onContextLost,
    });

    expect(fake.texImage2D).toHaveBeenCalledTimes(1);
    expect(fake.texSubImage2D).toHaveBeenCalledTimes(2);
    for (const call of fake.texSubImage2D.mock.calls) {
      const chunkBytes = (call[8] as Uint8Array).byteLength;
      expect(chunkBytes).toBeLessThanOrEqual(256 * 1024);
    }
    expect(fake.texSubImage2D.mock.calls[0]?.[3]).toBe(0);
    expect(fake.texSubImage2D.mock.calls[0]?.[5]).toBe(128);
    expect(fake.texSubImage2D.mock.calls[1]?.[3]).toBe(128);
    expect(fake.texSubImage2D.mock.calls[1]?.[5]).toBe(128);

    const canvas = rootContainer.querySelector("canvas")!;
    act(() => {
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    expect(onContextLost).toHaveBeenCalledWith({ triggerId: "beam-chunked-upload" });
  });

  it("GPU backdrop 在 cancelToken 中断或卸载时立即释放显存纹理，store 支持同槽替换与手动释放", () => {
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const pixels = new Uint8Array(2 * 2 * 4).fill(200);
    const staleToken = storeBeamBackdrop({ width: 2, height: 2, pixels }, "main")!;
    const activeToken = storeBeamBackdrop({ width: 2, height: 2, pixels }, "main")!;
    // 同槽新写入必须自动清掉旧槽，防止泄漏。
    expect(takeBeamBackdrop(staleToken)).toBeNull();

    renderOverlay({
      trigger: fullTrigger({
        id: "beam-gpu-cancel",
        backdropToken: activeToken,
      }),
      cancelToken: 0,
    });
    act(() => stepFrames(120));
    expect(fake.deleteTexture).not.toHaveBeenCalled();

    // 取消中断时立刻释放纹理。
    renderOverlay({
      trigger: fullTrigger({
        id: "beam-gpu-cancel",
        backdropToken: activeToken,
      }),
      cancelToken: 1,
    });
    expect(fake.deleteTexture).toHaveBeenCalledTimes(1);

    // 新触发进行中卸载时同样立刻释放纹理。
    fake.deleteTexture.mockClear();
    const unmountToken = storeBeamBackdrop({ width: 2, height: 2, pixels }, "main")!;
    renderOverlay({
      trigger: fullTrigger({
        id: "beam-gpu-unmount",
        backdropToken: unmountToken,
      }),
      cancelToken: 1,
    });
    act(() => stepFrames(64));
    expect(fake.deleteTexture).not.toHaveBeenCalled();
    act(() => {
      root.unmount();
    });
    expect(fake.deleteTexture).toHaveBeenCalledTimes(1);

    // releaseBeamBackdrop 清理未消费槽位。
    const manualToken = storeBeamBackdrop({ width: 2, height: 2, pixels }, "settings")!;
    releaseBeamBackdrop(manualToken);
    expect(takeBeamBackdrop(manualToken)).toBeNull();
  });

  it("StrictMode 双重挂载携带 backdropToken 时二次 setup 仍走 gpu-backdrop，结束后释放缓存", () => {
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const onBackdropUpload = vi.fn();
    const onFirstFrame = vi.fn();
    const onPerfReport = vi.fn();
    const pixels = new Uint8Array(2 * 2 * 4).fill(180);
    const token = storeBeamBackdrop({ width: 2, height: 2, pixels, premultiplied: true }, "main")!;

    act(() => {
      root.render(
        <StrictMode>
          <AiActivationBeamOverlay
            trigger={fullTrigger({ id: "beam-gpu-strict", backdropToken: token })}
            theme="light"
            debugLabel="main"
            refractionTargetRef={{ current: targetElement }}
            onBackdropUpload={onBackdropUpload}
            onFirstFrame={onFirstFrame}
            onPerfReport={onPerfReport}
            onComplete={onComplete}
          />
        </StrictMode>,
      );
    });

    // StrictMode setup -> cleanup -> setup：cleanup 释放首张纹理，二次 setup 复用缓存再次上传且走 GPU。
    expect(takeBeamBackdrop(token)).toBeNull();
    expect(fake.deleteTexture).toHaveBeenCalledTimes(1);
    expect(onBackdropUpload).toHaveBeenCalledTimes(2);
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    expect(targetElement.style.filter).toBe("");

    act(() => stepFrames(500));
    expect(onFirstFrame).toHaveBeenCalledTimes(1);
    expect(onFirstFrame).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerId: "beam-gpu-strict",
        refractionBackend: "gpu-backdrop",
      }),
    );

    // 越过 1.24s 波尾释放显存纹理，全部结束后完成回调触发且 backend 为 gpu-backdrop。
    act(() => stepFrames(900));
    expect(fake.deleteTexture).toHaveBeenCalledTimes(2);
    act(() => stepFrames(1700));
    expect(onPerfReport).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerId: "beam-gpu-strict",
        refractionBackend: "gpu-backdrop",
      }),
    );
    expect(onComplete).toHaveBeenCalledWith("beam-gpu-strict");
    clearAllBeamBackdropsForTests();
  });

  it("refractionMode 为 off 且携带 backdropToken 时禁用 GPU 折射并立即释放 token", () => {
    const fake = createFakeWebGL();
    getContextSpy.mockImplementation(((contextId: string) =>
      contextId === "webgl" ? fake.gl : null) as never);
    const onBackdropUpload = vi.fn();
    const onFirstFrame = vi.fn();
    const onPerfReport = vi.fn();
    const pixels = new Uint8Array(2 * 2 * 4).fill(210);
    const token = storeBeamBackdrop({ width: 2, height: 2, pixels, premultiplied: true }, "main")!;

    renderOverlay({
      trigger: fullTrigger({ id: "beam-gpu-off", backdropToken: token }),
      refractionMode: "off",
      debugLabel: "main",
      onBackdropUpload,
      onFirstFrame,
      onPerfReport,
    });

    // token 已被立刻释放且未上传纹理。
    expect(takeBeamBackdrop(token)).toBeNull();
    expect(onBackdropUpload).not.toHaveBeenCalled();
    expect(fake.texSubImage2D).not.toHaveBeenCalled();
    expect(rootContainer.querySelector("[data-ai-beam-filter]")).toBeNull();
    expect(targetElement.style.filter).toBe("");

    act(() => stepFrames(500));
    expect(onFirstFrame).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerId: "beam-gpu-off",
        refractionBackend: "none",
      }),
    );
    expect(fake.uniform1fCalls.get("uHasBackdrop")?.every((val) => val === 0)).toBe(true);

    act(() => stepFrames(2600));
    expect(onPerfReport).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerId: "beam-gpu-off",
        refractionBackend: "none",
      }),
    );
  });

  it("着色的 GPU 单 Pass 3 通道折射包含方向保护、20px 边缘保护与预乘合成", () => {
    const source = GLASS_BEAM_FRAGMENT_SHADER;
    expect(source).toContain("uniform float uHasBackdrop;");
    expect(source).toContain("uniform float uBackdropPremultiplied;");
    expect(source).toContain("uniform sampler2D uBackdrop;");
    expect(source).toContain(
      "float edgeGuard = smoothstep(0.0, 20.0, min(edgeDist, rectEdgeDist));",
    );
    expect(source).toContain(
      "ringMask = smoothstep(2.15, 0.85, abs(u)) * smoothstep(0.015, 0.14, waveEnv) * edgeGuard;",
    );
    expect(source).toContain(
      "vec2 uvR = clamp((p + refrDir * (baseScale + chromaSpread)) / uRes, 0.0, 1.0);",
    );
    expect(source).toContain("vec2 uvG = clamp((p + refrDir * baseScale) / uRes, 0.0, 1.0);");
    expect(source).toContain(
      "vec2 uvB = clamp((p + refrDir * max(0.0, baseScale - chromaSpread)) / uRes, 0.0, 1.0);",
    );
    expect(source).toContain("vec3 glassOverBackdrop = outPremul + refrPremul * (1.0 - outAlpha);");
  });
});

describe("ai-beam 着色器与位移图资源", () => {
  it("着色器合入 UI Designer 终审 3 条光学微调与取消淡出 / 降低透明度 uniform", () => {
    expect(GLASS_BEAM_VERTEX_SHADER).toContain("attribute vec2 aPos");
    const source = GLASS_BEAM_FRAGMENT_SHADER;

    // 单圈纯厚玻璃环：极弱水晶色散。
    expect(source).toContain("float glassRefrGain  = uIsDark > 0.5 ? 0.14 : 0.18;");

    // 宣纸浅色：移除前侧暗带、仅保留 backTrough 且 shadowAlpha 0.07，暖灰阴影。
    expect(source).toContain("vec3(0.32, 0.28, 0.24)");
    expect(source).toContain(
      "float frontCrease = uIsDark > 0.5 ? exp(-pow(u - 0.94, 2.0) / 0.15) * waveEnv * amp * 0.55 : 0.0;",
    );
    expect(source).toContain(
      "float shadowAlpha = uIsDark > 0.5 ? (backTrough + frontCrease) * 0.25 : backTrough * 0.07;",
    );

    // 炭焙深色：防眩光上限与四周流光增益不变，朱砂 / 暖金纯度提高。
    expect(source).toContain("float maxAlpha = uIsDark > 0.5 ? 0.60 : 0.88;");
    expect(source).toContain("float periThemeGain = uIsDark > 0.5 ? 0.52 : 0.96;");
    expect(source).toContain("vec3(0.95, 0.43, 0.55)");
    expect(source).toContain("vec3(0.96, 0.72, 0.38)");

    // 宣纸浅色：cIris 权重 0.85 → 0.62。
    expect(source).toContain("float irisWeight = isDark > 0.5 ? 0.85 : 0.62;");

    // 降低透明度：bloomDepth 收窄至 25%。
    expect(source).toContain("uniform float uReducedTransparency;");
    expect(source).toContain(
      "bloomDepth *= mix(1.0, 0.25, clamp(uReducedTransparency, 0.0, 1.0));",
    );

    // 取消打断淡出。
    expect(source).toContain("uniform float uCancelFade;");
    expect(source).toContain("gl_FragColor = vec4(outPremul * fade, outAlpha * fade);");

    // 主波结束后早退，跳过玻璃环重运算。
    expect(source).toContain("if (uTime < waveDur)");
    expect(source).toContain("完全跳过环的");
  });

  it("无 canvas 上下文时位移图懒加载优雅返回 null，四边保护蒙版输出 20px 羽化 SVG", () => {
    expect(getGlassRingDisplacementDataUrl()).toBeNull();

    const url = getEdgeGuardMaskDataUrl(400, 300);
    expect(url.startsWith("data:image/svg+xml")).toBe(true);
    const svg = decodeURIComponent(url.split(",")[1] ?? "");
    expect(svg).toContain('data-edge-guard-px="20"');
    expect(svg).toContain('width="400"');
    expect(svg).toContain('height="300"');
    // 四边渐变从容器边界 0 过渡到 20px 全强度。
    expect(svg).toContain('x2="0" y2="20"');
    expect(svg).toContain('x2="20" y2="0"');
    expect(svg).toContain('stop-opacity="0"');
    expect(svg).toContain('stop-opacity="1"');

    // 尺寸小于 2×20px 时自动收窄羽化宽度避免几何反转。
    const tinySvg = decodeURIComponent(getEdgeGuardMaskDataUrl(10, 10).split(",")[1] ?? "");
    expect(tinySvg).toContain('data-edge-guard-px="5"');
  });
});
