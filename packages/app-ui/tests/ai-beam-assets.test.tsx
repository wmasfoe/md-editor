// @vitest-environment jsdom
/**
 * @file ai-beam-assets.test.tsx
 * @description 位图四边蒙版、PNG 预解码状态、webgl/viewport 透传与首次挂载折射滤镜的防黑屏时序。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiActivationBeamOverlay } from "../src/components/ai-beam/AiActivationBeamOverlay";
import {
  getEdgeGuardMaskDataUrl,
  isBeamRefractionAssetsReady,
  prewarmBeamRefractionAssets,
} from "../src/components/ai-beam/displacement-map";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

interface Fake2dContext {
  readonly lastImageData: FakeImageData | null;
  readonly createImageData: (width: number, height: number) => FakeImageData;
  readonly putImageData: (image: FakeImageData, x: number, y: number) => void;
  readonly clearRect: ReturnType<typeof vi.fn>;
}

const state = vi.hoisted(() => ({
  pendingDecodes: [] as Array<{
    readonly src: string;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }>,
  contexts: [] as Fake2dContext[],
  nowMs: 1000,
  nextFrameId: 1,
  pendingFrames: new Map<number, FrameRequestCallback>(),
}));

class FakeImage {
  src = "";
  decode(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      state.pendingDecodes.push({ src: this.src, resolve, reject });
    });
  }
}

let root: Root;
let container: HTMLDivElement;
let target: HTMLDivElement;
let getContextSpy: ReturnType<typeof vi.spyOn>;
let fakeDrawArrays: ReturnType<typeof vi.fn>;

function installFrames(): void {
  state.nowMs = 1000;
  state.nextFrameId = 1;
  state.pendingFrames.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = state.nextFrameId;
    state.nextFrameId += 1;
    state.pendingFrames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    state.pendingFrames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => state.nowMs);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function advanceFrames(durationMs: number, stepMs = 16): void {
  const end = state.nowMs + durationMs;
  while (state.nowMs < end) {
    state.nowMs = Math.min(end, state.nowMs + stepMs);
    const callbacks = [...state.pendingFrames.values()];
    state.pendingFrames.clear();
    for (const callback of callbacks) callback(state.nowMs);
  }
}

function createFakeWebGL(): WebGLRenderingContext {
  fakeDrawArrays = vi.fn();
  const uniformLocation = { name: "u" };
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
    getUniformLocation: vi.fn(() => uniformLocation),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    drawArrays: fakeDrawArrays,
  } as unknown as WebGLRenderingContext;
  return gl;
}

beforeEach(() => {
  state.pendingDecodes = [];
  state.contexts = [];
  vi.stubGlobal("Image", FakeImage as unknown as typeof Image);
  installFrames();
  const fakeGl = createFakeWebGL();
  const contextsByCanvas = new WeakMap<HTMLCanvasElement, Fake2dContext>();
  getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string,
  ) {
    if (contextId === "webgl") return fakeGl;
    let context = contextsByCanvas.get(this);
    if (!context) {
      let lastImageData: FakeImageData | null = null;
      const created = {
        get lastImageData() {
          return lastImageData;
        },
        createImageData: (width: number, height: number): FakeImageData => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        }),
        putImageData: (image: FakeImageData) => {
          lastImageData = image;
        },
        clearRect: vi.fn(),
      };
      context = created as Fake2dContext;
      contextsByCanvas.set(this, context);
      state.contexts.push(context);
    }
    return context;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return `data:image/png;base64,${this.width}x${this.height}`;
  });
  container = document.createElement("div");
  container.style.width = "640px";
  container.style.height = "480px";
  document.body.append(container);
  target = document.createElement("div");
  document.body.append(target);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  target.remove();
  state.pendingFrames.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("beam displacement bitmap assets", () => {
  it("浏览器 Canvas2D 烘焙 PNG 四边线性羽化 + 四角径向羽化蒙版，四边 alpha 为 0", () => {
    const url = getEdgeGuardMaskDataUrl(420, 320);
    expect(url.startsWith("data:image/png")).toBe(true);
    const maskContext = state.contexts.find((ctx) => ctx.lastImageData?.width === 420);
    expect(maskContext).toBeDefined();
    const image = maskContext!.lastImageData!;
    const alphaAt = (x: number, y: number) => image.data[(y * 420 + x) * 4 + 3];

    // 四边最外圈 alpha 恒为 0，RGB 白色。
    for (const [x, y] of [
      [0, 0],
      [419, 0],
      [0, 319],
      [419, 319],
      [0, 160],
      [419, 160],
      [210, 0],
      [210, 319],
    ] as const) {
      expect(alphaAt(x, y)).toBe(0);
      expect(image.data[(y * 420 + x) * 4]).toBe(255);
    }
    // 内部保持满强度。
    expect(alphaAt(210, 160)).toBe(255);
    // 左边线性羽化：0 → 1 递增，且约 50% 位于 10px 处。
    const alpha5 = alphaAt(5, 160);
    const alpha10 = alphaAt(10, 160);
    const alpha15 = alphaAt(15, 160);
    expect(alpha5).toBeGreaterThan(0);
    expect(alpha10).toBeGreaterThan(alpha5);
    expect(alpha15).toBeGreaterThan(alpha10);
    expect(alpha15).toBeLessThan(255);
    expect(Math.abs(alpha10 - 134)).toBeLessThanOrEqual(8);
    // 四角径向羽化：贴角更弱，向内恢复。
    const cornerNear = alphaAt(8, 8);
    const cornerInner = alphaAt(16, 16);
    expect(cornerNear).toBeGreaterThan(0);
    expect(cornerInner).toBeGreaterThan(cornerNear);
  });

  it("无 Canvas2D 上下文时回退 SVG 渐变蒙版（保留 20px 羽化与几何收窄）", () => {
    getContextSpy.mockReturnValueOnce(null as never);
    const fallback = getEdgeGuardMaskDataUrl(440, 280);
    expect(fallback.startsWith("data:image/svg+xml")).toBe(true);
    expect(decodeURIComponent(fallback.split(",")[1] ?? "")).toContain('data-edge-guard-px="20"');
    getContextSpy.mockReturnValueOnce(null as never);
    const tiny = getEdgeGuardMaskDataUrl(10, 10);
    expect(decodeURIComponent(tiny.split(",")[1] ?? "")).toContain('data-edge-guard-px="5"');
  });

  it("prewarmBeamRefractionAssets 用 new Image() + decode() 预解码两个 PNG 并缓存就绪状态", async () => {
    expect(isBeamRefractionAssetsReady(520, 360)).toBe(false);
    const prewarm = prewarmBeamRefractionAssets(520, 360);
    expect(state.pendingDecodes).toHaveLength(2);
    expect(state.pendingDecodes.every((entry) => entry.src.startsWith("data:image/png"))).toBe(
      true,
    );
    expect(isBeamRefractionAssetsReady(520, 360)).toBe(false);

    for (const entry of state.pendingDecodes.splice(0)) entry.resolve();
    await prewarm;
    expect(isBeamRefractionAssetsReady(520, 360)).toBe(true);
    // 小数尺寸按 Math.round 归一化后命中同一就绪键。
    expect(isBeamRefractionAssetsReady(520.4, 359.6)).toBe(true);

    // 已缓存：再次预热不重复创建 Image / decode。
    await prewarmBeamRefractionAssets(520, 360);
    expect(state.pendingDecodes).toHaveLength(0);
  });

  it("decode 失败或挂起超过 80ms 时安全放行并把滤镜资源标记为就绪", async () => {
    const rejected = prewarmBeamRefractionAssets(610, 410);
    expect(state.pendingDecodes).toHaveLength(2);
    expect(isBeamRefractionAssetsReady(610, 410)).toBe(false);
    for (const entry of state.pendingDecodes.splice(0)) entry.reject(new Error("decode failed"));
    await expect(rejected).resolves.toBe(true);
    expect(isBeamRefractionAssetsReady(610, 410)).toBe(true);

    vi.useFakeTimers();
    try {
      const hung = prewarmBeamRefractionAssets(612, 412);
      expect(state.pendingDecodes).toHaveLength(2);
      expect(isBeamRefractionAssetsReady(612, 412)).toBe(false);
      await vi.advanceTimersByTimeAsync(80);
      await expect(hung).resolves.toBe(true);
      expect(isBeamRefractionAssetsReady(612, 412)).toBe(true);
      for (const entry of state.pendingDecodes.splice(0)) entry.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("位移图与蒙版预解码完成前只播 WebGL 玻璃环，完成后的下一帧才挂 refractionTargetRef filter", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 640,
      height: 480,
      left: 0,
      top: 0,
      right: 640,
      bottom: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const prewarm = prewarmBeamRefractionAssets(640, 480);
    expect(state.pendingDecodes).toHaveLength(2);

    act(() => {
      root.render(
        <AiActivationBeamOverlay
          trigger={{
            id: "beam-decode-gate",
            originX: 120,
            originY: 90,
            intensity: "full",
          }}
          theme="light"
          refractionTargetRef={{ current: target }}
        />,
      );
    });
    const overlay = container.querySelector<HTMLElement>("[data-ai-beam-state]")!;
    expect(overlay.getAttribute("data-ai-beam-state")).toBe("running");

    // 预解码未完成：GPU 玻璃环照常绘制，但目标内容层绝不能先挂 SVG filter（防首帧黑屏）。
    act(() => advanceFrames(300));
    expect(fakeDrawArrays).toHaveBeenCalled();
    expect(target.style.filter).toBe("");
    const filter = container.querySelector("filter");
    expect(filter).not.toBeNull();
    const ringImage = filter!.querySelector('feImage[data-ai-beam-role="ring-displacement"]');
    expect(ringImage?.getAttribute("href")).toMatch(/^data:image\/png/);

    // 解码完成后下一帧挂上滤镜并产生三通道色散位移。
    for (const entry of state.pendingDecodes.splice(0)) entry.resolve();
    await prewarm;
    act(() => advanceFrames(32));
    expect(target.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);
    const displacementScales = [...filter!.querySelectorAll("feDisplacementMap")].map((element) =>
      parseFloat(element.getAttribute("scale") ?? "0"),
    );
    expect(displacementScales.every((scale) => scale > 0)).toBe(true);

    act(() => advanceFrames(2700));
    expect(target.style.filter).toBe("");
    expect(overlay.getAttribute("data-ai-beam-state")).toBe("idle");
    expect(state.pendingFrames.size).toBe(0);
  });
});
