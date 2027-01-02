// @vitest-environment jsdom
/**
 * @file ai-beam-idle-defer.test.tsx
 * @description 光束空闲挂载不初始化 WebGL/折射资源；首次真实触发按需初始化并复用，覆盖快速取消重入、WebGL 降级与多实例隔离。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AiActivationBeamOverlay,
  type AiActivationBeamOverlayProps,
  type AiActivationBeamTrigger,
} from "../src/components/ai-beam/AiActivationBeamOverlay";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeGradient {
  addColorStop: ReturnType<typeof vi.fn>;
}

interface Fake2dContext {
  readonly canvas: HTMLCanvasElement;
  fillStyle: string | FakeGradient;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  readonly createImageData: ReturnType<typeof vi.fn>;
  readonly putImageData: ReturnType<typeof vi.fn>;
  readonly createLinearGradient: ReturnType<typeof vi.fn>;
  readonly createRadialGradient: ReturnType<typeof vi.fn>;
  readonly fillRect: ReturnType<typeof vi.fn>;
  readonly clearRect: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly scale: ReturnType<typeof vi.fn>;
  readonly beginPath: ReturnType<typeof vi.fn>;
  readonly moveTo: ReturnType<typeof vi.fn>;
  readonly lineTo: ReturnType<typeof vi.fn>;
  readonly arcTo: ReturnType<typeof vi.fn>;
  readonly closePath: ReturnType<typeof vi.fn>;
  readonly stroke: ReturnType<typeof vi.fn>;
}

interface FakeWebGL {
  readonly gl: WebGLRenderingContext;
  readonly createProgram: ReturnType<typeof vi.fn>;
  readonly linkProgram: ReturnType<typeof vi.fn>;
  readonly drawArrays: ReturnType<typeof vi.fn>;
}

let root: Root;
let rootContainer: HTMLDivElement;
let targetElement: HTMLDivElement;
let nowMs = 1000;
let nextFrameId = 1;
const pendingFrames = new Map<number, FrameRequestCallback>();
let webglContexts: FakeWebGL[] = [];
let webglContextCalls = 0;
let twoDContexts: Fake2dContext[] = [];
let dataUrlCalls: Array<{ readonly width: number; readonly height: number }> = [];
let imageDecodeCalls = 0;
let getContextSpy: ReturnType<typeof vi.spyOn>;

function installMatchMedia(): void {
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

function installFrames(): void {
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

function stepFrames(durationMs: number, stepMs = 16): void {
  const end = nowMs + durationMs;
  while (nowMs < end) {
    nowMs = Math.min(end, nowMs + stepMs);
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    for (const callback of callbacks) callback(nowMs);
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createFakeWebGL(): FakeWebGL {
  const uniformLocation = { name: "u" };
  const createProgram = vi.fn(() => ({}));
  const linkProgram = vi.fn();
  const drawArrays = vi.fn();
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
    TEXTURE_WRAP_S: 33071,
    TEXTURE_WRAP_T: 33071,
    TEXTURE_MIN_FILTER: 9729,
    TEXTURE_MAG_FILTER: 9729,
    CLAMP_TO_EDGE: 10242,
    LINEAR: 10243,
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
    createProgram,
    attachShader: vi.fn(),
    linkProgram,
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
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    drawArrays,
    createTexture: vi.fn(() => ({})),
    deleteTexture: vi.fn(),
    bindTexture: vi.fn(),
    activeTexture: vi.fn(),
    pixelStorei: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    texSubImage2D: vi.fn(),
  } as unknown as WebGLRenderingContext;
  return { gl, createProgram, linkProgram, drawArrays };
}

function createFakeGradient(): FakeGradient {
  return { addColorStop: vi.fn() };
}

function createFake2d(canvas: HTMLCanvasElement): Fake2dContext {
  const ctx: Fake2dContext = {
    canvas,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    createImageData: vi.fn((width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height,
    })),
    putImageData: vi.fn(),
    createLinearGradient: vi.fn(createFakeGradient),
    createRadialGradient: vi.fn(createFakeGradient),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
  };
  twoDContexts.push(ctx);
  return ctx;
}

class FakeImage {
  src = "";
  decode(): Promise<void> {
    imageDecodeCalls += 1;
    return Promise.resolve();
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

beforeEach(() => {
  webglContexts = [];
  webglContextCalls = 0;
  twoDContexts = [];
  dataUrlCalls = [];
  imageDecodeCalls = 0;
  installFrames();
  installMatchMedia();
  vi.stubGlobal("Image", FakeImage as unknown as typeof Image);
  // Force scheduleIdleTask's 250 ms fallback path; the old idle prewarm timer must not initialize.
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("cancelIdleCallback", undefined);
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
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    dataUrlCalls.push({ width: this.width, height: this.height });
    return `data:image/png;base64,${this.width}x${this.height}`;
  });
  const byCanvas = new WeakMap<HTMLCanvasElement, FakeWebGL>();
  getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string,
  ) {
    if (contextId === "webgl") {
      webglContextCalls += 1;
      const existing = byCanvas.get(this);
      if (existing) return existing.gl;
      const fake = createFakeWebGL();
      byCanvas.set(this, fake);
      webglContexts.push(fake);
      return fake.gl;
    }
    if (contextId === "2d") {
      return createFake2d(this) as unknown as CanvasRenderingContext2D;
    }
    return null;
  } as never);
  rootContainer = document.createElement("div");
  rootContainer.style.width = "640px";
  rootContainer.style.height = "480px";
  document.body.append(rootContainer);
  targetElement = document.createElement("div");
  document.body.append(targetElement);
  root = createRoot(rootContainer);
});

afterEach(() => {
  act(() => root.unmount());
  rootContainer.remove();
  targetElement.remove();
  pendingFrames.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AiActivationBeamOverlay deferred idle initialization", () => {
  it("空闲挂载经过旧 250 ms 定时窗口后不创建 WebGL renderer，也不编码位移图或蒙版", async () => {
    vi.useFakeTimers();
    renderOverlay();

    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(getContextSpy).not.toHaveBeenCalled();
    expect(webglContextCalls).toBe(0);
    expect(webglContexts).toHaveLength(0);
    expect(twoDContexts).toHaveLength(0);
    expect(dataUrlCalls).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);
    expect(pendingFrames.size).toBe(0);
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
  });

  it("首次真实触发按需初始化一次并成功播放，再次触发复用且不重复建 program/解码", async () => {
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    expect(webglContextCalls).toBe(0);
    expect(dataUrlCalls).toHaveLength(0);

    renderOverlay({ trigger: fullTrigger({ id: "beam-first" }), onComplete });
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(webglContextCalls).toBe(1);
    expect(webglContexts).toHaveLength(1);
    expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
    expect(webglContexts[0]?.linkProgram).toHaveBeenCalledTimes(1);

    act(() => stepFrames(300));
    expect(webglContexts[0]?.drawArrays).toHaveBeenCalled();
    expect(imageDecodeCalls).toBe(2);
    await flushMicrotasks();
    act(() => stepFrames(32));
    expect(targetElement.style.filter).toMatch(/^url\(["']?#ai-beam-refraction-/u);

    act(() => stepFrames(2600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-first");
    expect(pendingFrames.size).toBe(0);

    const dataUrlsAfterFirst = dataUrlCalls.length;
    renderOverlay({ trigger: fullTrigger({ id: "beam-second" }), onComplete });
    expect(webglContextCalls).toBe(1);
    expect(webglContexts).toHaveLength(1);
    expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
    expect(webglContexts[0]?.linkProgram).toHaveBeenCalledTimes(1);
    expect(imageDecodeCalls).toBe(2);
    expect(dataUrlCalls.length).toBe(dataUrlsAfterFirst);
    const drawCallsBeforeSecond = webglContexts[0]?.drawArrays.mock.calls.length ?? 0;
    act(() => stepFrames(300));
    expect(webglContexts[0]?.drawArrays.mock.calls.length ?? 0).toBeGreaterThan(
      drawCallsBeforeSecond,
    );
    act(() => stepFrames(2600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(onComplete).toHaveBeenLastCalledWith("beam-second");
    expect(pendingFrames.size).toBe(0);
  });

  it("快速取消后立即重入新触发仍复用同一 renderer，只完成新触发且不叠加 RAF", () => {
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    renderOverlay({ trigger: fullTrigger({ id: "beam-cancel" }), cancelToken: 0, onComplete });
    expect(webglContextCalls).toBe(1);
    expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
    act(() => stepFrames(16));

    renderOverlay({ trigger: fullTrigger({ id: "beam-cancel" }), cancelToken: 1, onComplete });
    act(() => stepFrames(64));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");

    renderOverlay({ trigger: fullTrigger({ id: "beam-reentry" }), cancelToken: 1, onComplete });
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(webglContextCalls).toBe(1);
    expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
    expect(webglContexts[0]?.linkProgram).toHaveBeenCalledTimes(1);
    expect(pendingFrames.size).toBe(1);

    act(() => stepFrames(300));
    expect(webglContexts[0]?.drawArrays).toHaveBeenCalled();
    act(() => stepFrames(3000));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-reentry");
    expect(pendingFrames.size).toBe(0);
  });

  it("两个常驻实例保持隔离：各自触发才创建自己的 WebGL 上下文并独立复用", () => {
    const targetA = document.createElement("div");
    const targetB = document.createElement("div");
    document.body.append(targetA, targetB);
    const onCompleteA = vi.fn<(triggerId: string) => void>();
    const onCompleteB = vi.fn<(triggerId: string) => void>();
    const renderPair = (
      triggerA: AiActivationBeamTrigger | null,
      triggerB: AiActivationBeamTrigger | null,
    ): void => {
      act(() => {
        root.render(
          <>
            <AiActivationBeamOverlay
              trigger={triggerA}
              theme="light"
              refractionTargetRef={{ current: targetA }}
              onComplete={onCompleteA}
            />
            <AiActivationBeamOverlay
              trigger={triggerB}
              theme="light"
              refractionTargetRef={{ current: targetB }}
              onComplete={onCompleteB}
            />
          </>,
        );
      });
    };

    try {
      renderPair(null, null);
      expect(getContextSpy).not.toHaveBeenCalled();
      expect(webglContextCalls).toBe(0);

      renderPair(fullTrigger({ id: "beam-a-1" }), null);
      expect(webglContextCalls).toBe(1);
      expect(webglContexts).toHaveLength(1);
      act(() => stepFrames(300));
      expect(webglContexts[0]?.drawArrays).toHaveBeenCalled();

      renderPair(fullTrigger({ id: "beam-a-1" }), fullTrigger({ id: "beam-b-1" }));
      expect(webglContextCalls).toBe(2);
      expect(webglContexts).toHaveLength(2);
      expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
      expect(webglContexts[1]?.createProgram).toHaveBeenCalledTimes(1);

      renderPair(fullTrigger({ id: "beam-a-2" }), fullTrigger({ id: "beam-b-1" }));
      expect(webglContextCalls).toBe(2);
      expect(webglContexts).toHaveLength(2);
      expect(webglContexts[0]?.createProgram).toHaveBeenCalledTimes(1);
      expect(webglContexts[1]?.createProgram).toHaveBeenCalledTimes(1);
      act(() => stepFrames(3200));
      expect(webglContexts[0]?.drawArrays).toHaveBeenCalled();
      expect(webglContexts[1]?.drawArrays).toHaveBeenCalled();
    } finally {
      targetA.remove();
      targetB.remove();
    }
  });

  it("WebGL 不可用时首次触发走既有 2D 降级并正常完成，空闲挂载仍不触碰上下文", () => {
    getContextSpy.mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
      if (contextId === "webgl") throw new Error("WebGL unavailable");
      if (contextId === "2d") return createFake2d(this) as unknown as CanvasRenderingContext2D;
      return null;
    } as never);
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    expect(getContextSpy).not.toHaveBeenCalled();

    renderOverlay({ trigger: fullTrigger({ id: "beam-fallback" }), onComplete });
    expect(webglContextCalls).toBe(0);
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("running");
    expect(() => {
      act(() => stepFrames(300));
    }).not.toThrow();
    const overlayCanvas = rootContainer.querySelector<HTMLCanvasElement>("[data-ai-beam-canvas]");
    expect(overlayCanvas).not.toBeNull();
    const fallbackContext = twoDContexts.find((ctx) => ctx.canvas === overlayCanvas);
    expect(fallbackContext?.stroke).toHaveBeenCalled();

    expect(() => {
      act(() => stepFrames(3000));
    }).not.toThrow();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-fallback");
    expect(targetElement.style.filter).toBe("");
    expect(pendingFrames.size).toBe(0);
  });
});
