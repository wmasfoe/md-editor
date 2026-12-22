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

interface FakeGradient {
  readonly kind: "linear" | "radial";
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

interface FakeFillRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fillStyle: string | FakeGradient;
}

interface Fake2dContext {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly lastImageData: FakeImageData | null;
  readonly gradients: FakeGradient[];
  readonly fillRects: FakeFillRect[];
  readonly clearRects: Array<readonly [number, number, number, number]>;
  fillStyle: string | FakeGradient;
  readonly createImageData: (width: number, height: number) => FakeImageData;
  readonly putImageData: (image: FakeImageData, x: number, y: number) => void;
  readonly createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => FakeGradient;
  readonly createRadialGradient: (
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ) => FakeGradient;
  readonly fillRect: (x: number, y: number, width: number, height: number) => void;
  readonly clearRect: (x: number, y: number, width: number, height: number) => void;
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
      const gradients: FakeGradient[] = [];
      const fillRects: FakeFillRect[] = [];
      const clearRects: Array<readonly [number, number, number, number]> = [];
      const makeGradient = (kind: "linear" | "radial", args: readonly number[]): FakeGradient => {
        const gradient: FakeGradient = {
          kind,
          args,
          stops: [],
          addColorStop(offset: number, color: string) {
            gradient.stops.push({ offset, color });
          },
        };
        gradients.push(gradient);
        return gradient;
      };
      const created = {
        canvasWidth: this.width,
        canvasHeight: this.height,
        get lastImageData() {
          return lastImageData;
        },
        gradients,
        fillRects,
        clearRects,
        fillStyle: "" as string | FakeGradient,
        createImageData: (width: number, height: number): FakeImageData => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        }),
        putImageData: (image: FakeImageData) => {
          lastImageData = image;
        },
        createLinearGradient: (x0: number, y0: number, x1: number, y1: number) =>
          makeGradient("linear", [x0, y0, x1, y1]),
        createRadialGradient: (
          x0: number,
          y0: number,
          r0: number,
          x1: number,
          y1: number,
          r1: number,
        ) => makeGradient("radial", [x0, y0, r0, x1, y1, r1]),
        fillRect: (x: number, y: number, width: number, height: number) => {
          fillRects.push({ x, y, width, height, fillStyle: created.fillStyle });
        },
        clearRect: (x: number, y: number, width: number, height: number) => {
          clearRects.push([x, y, width, height]);
        },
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
  it("浏览器 Canvas2D 用原生渐变绘制 PNG 蒙版，不跑逐像素循环且保留四边/四角羽化与零边缘", () => {
    const url = getEdgeGuardMaskDataUrl(420, 320);
    expect(url.startsWith("data:image/png")).toBe(true);
    const maskContext = state.contexts.find(
      (ctx) => ctx.canvasWidth === 420 && ctx.canvasHeight === 320,
    );
    expect(maskContext).toBeDefined();
    const ctx = maskContext!;
    // 只走原生绘制：不再创建/回写全窗口 ImageData。
    expect(ctx.lastImageData).toBeNull();
    expect(ctx.gradients).toHaveLength(8);

    const linear = ctx.gradients.filter((gradient) => gradient.kind === "linear");
    const radial = ctx.gradients.filter((gradient) => gradient.kind === "radial");
    expect(linear.map((gradient) => gradient.args)).toEqual([
      [0, 0, 0, 20],
      [0, 320, 0, 300],
      [0, 0, 20, 0],
      [420, 0, 400, 0],
    ]);
    for (const gradient of linear) {
      expect(gradient.stops).toEqual([
        { offset: 0, color: "rgba(255,255,255,0)" },
        { offset: 1, color: "rgba(255,255,255,1)" },
      ]);
    }
    expect(radial.map((gradient) => gradient.args)).toEqual([
      [20, 20, 0, 20, 20, 20],
      [400, 20, 0, 400, 20, 20],
      [20, 300, 0, 20, 300, 20],
      [400, 300, 0, 400, 300, 20],
    ]);
    for (const gradient of radial) {
      expect(gradient.stops).toEqual([
        { offset: 0, color: "rgba(255,255,255,1)" },
        { offset: 1, color: "rgba(255,255,255,0)" },
      ]);
    }

    // 中心 + 四边条带 + 四角方块，共 9 次 fillRect。
    expect(ctx.fillRects.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([
      [20, 20, 380, 280],
      [20, 0, 380, 20],
      [20, 300, 380, 20],
      [0, 20, 20, 280],
      [400, 20, 20, 280],
      [0, 0, 20, 20],
      [400, 0, 20, 20],
      [0, 300, 20, 20],
      [400, 300, 20, 20],
    ]);
    expect(ctx.fillRects[0]?.fillStyle).toBe("rgba(255,255,255,1)");
    expect(ctx.fillRects[1]?.fillStyle).toBe(linear[0]);
    expect(ctx.fillRects[5]?.fillStyle).toBe(radial[0]);

    // 最外 1px 清除为透明，维持窗口四边 α=0 的安全保护。
    expect(ctx.clearRects).toEqual([
      [0, 0, 420, 1],
      [0, 319, 420, 1],
      [0, 0, 1, 320],
      [419, 0, 1, 320],
    ]);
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
