// @vitest-environment jsdom
/**
 * @file ai-beam-parallel-candidate.test.tsx
 * @description 实验 C 回归：KHR_parallel_shader_compile 按帧完成轮询、即时 CSS 光环无编码反馈、
 * WebGL 首帧无闪烁接管、取消/卸载清理与不生成淡出 SVG 资产、扩展不可用时保留既有同步路径与多实例隔离。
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

const COMPLETION_STATUS_KHR = 0x91b1;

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
  readonly getProgramParameter: ReturnType<typeof vi.fn>;
  readonly getShaderParameter: ReturnType<typeof vi.fn>;
  readonly useProgram: ReturnType<typeof vi.fn>;
  readonly getUniformLocation: ReturnType<typeof vi.fn>;
  readonly getExtension: ReturnType<typeof vi.fn>;
  readonly deleteProgram: ReturnType<typeof vi.fn>;
  readonly deleteShader: ReturnType<typeof vi.fn>;
  setComplete: (complete: boolean) => void;
  setLinkStatus: (linked: boolean) => void;
}

let root: Root;
let rootContainer: HTMLDivElement;
let targetElement: HTMLDivElement;
let nowMs = 1000;
let nextFrameId = 1;
const pendingFrames = new Map<number, FrameRequestCallback>();
let webglContextCalls = 0;
let twoDContexts: Fake2dContext[] = [];
let dataUrlCalls: Array<{ readonly width: number; readonly height: number }> = [];
let imageDecodeCalls = 0;
let getContextSpy: ReturnType<typeof vi.spyOn>;
let currentGl: FakeWebGL | null = null;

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

function createFakeWebGL(options: {
  readonly parallel: boolean;
  readonly complete?: boolean;
}): FakeWebGL {
  let complete = options.complete ?? false;
  let linkStatus = true;
  const extension = options.parallel ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS_KHR } : null;
  const createProgram = vi.fn(() => ({}));
  const linkProgram = vi.fn();
  const drawArrays = vi.fn();
  const getProgramParameter = vi.fn((_program: unknown, pname: number) => {
    if (pname === COMPLETION_STATUS_KHR) return complete;
    if (pname === 35714) return linkStatus;
    return true;
  });
  const getShaderParameter = vi.fn(() => true);
  const useProgram = vi.fn();
  const deleteProgram = vi.fn();
  const deleteShader = vi.fn();
  const getUniformLocation = vi.fn(() => ({ name: "u" }));
  const getExtension = vi.fn((name: string) =>
    name === "KHR_parallel_shader_compile" ? extension : null,
  );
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
    getExtension,
    isContextLost: vi.fn(() => false),
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter,
    deleteShader,
    createProgram,
    attachShader: vi.fn(),
    linkProgram,
    getProgramParameter,
    deleteProgram,
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    useProgram,
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation,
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
  return {
    gl,
    createProgram,
    linkProgram,
    drawArrays,
    getProgramParameter,
    getShaderParameter,
    useProgram,
    getUniformLocation,
    getExtension,
    deleteProgram,
    deleteShader,
    setComplete: (value: boolean) => {
      complete = value;
    },
    setLinkStatus: (value: boolean) => {
      linkStatus = value;
    },
  };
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
  webglContextCalls = 0;
  twoDContexts = [];
  dataUrlCalls = [];
  imageDecodeCalls = 0;
  currentGl = null;
  installFrames();
  installMatchMedia();
  vi.stubGlobal("Image", FakeImage as unknown as typeof Image);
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
  getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string,
  ) {
    if (contextId === "webgl") {
      webglContextCalls += 1;
      const fake = currentGl ?? createFakeWebGL({ parallel: true });
      currentGl = fake;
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

describe("AiActivationBeamOverlay experiment C parallel shader init", () => {
  it("取消淡出不为 SVG / 蒙版新建资产（既有同步路径立即取消场景）", () => {
    const fake = createFakeWebGL({ parallel: false });
    currentGl = fake;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-assets" }),
      cancelToken: 0,
      onComplete,
    });
    const dataUrlsAtTrigger = dataUrlCalls.length;
    const contextsAtTrigger = twoDContexts.length;
    expect(dataUrlsAtTrigger).toBeGreaterThan(0);
    expect(rootContainer.querySelector("filter")).not.toBeNull();

    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-assets" }),
      cancelToken: 1,
      onComplete,
    });
    act(() => stepFrames(200));

    expect(dataUrlCalls.length).toBe(dataUrlsAtTrigger);
    expect(twoDContexts.length).toBe(contextsAtTrigger);
    expect(imageDecodeCalls).toBe(0);
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-cancel-assets");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展可用：CSS 光环即时反馈且完成前无同步查询/绘制/编码，首帧绘制后无闪烁接管并延后挂滤镜", () => {
    const fake = createFakeWebGL({ parallel: true, complete: false });
    currentGl = fake;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });

    renderOverlay({
      trigger: fullTrigger({ id: "beam-parallel", originX: 120, originY: 90 }),
      onComplete,
    });

    const halo = rootContainer.querySelector<HTMLElement>("[data-ai-beam-instant-halo]");
    expect(halo).not.toBeNull();
    expect(halo!.getAttribute("data-ai-beam-halo-theme")).toBe("light");
    expect(halo!.getAttribute("data-ai-beam-halo-intensity")).toBe("full");
    // 位置与 WebGL 主波使用同一原点坐标。
    expect(halo!.style.left).toBe("120px");
    expect(halo!.style.top).toBe("90px");
    expect(halo!.style.background).toContain("var(--theme-primary)");
    expect(halo!.style.boxShadow).toContain("var(--theme-primary)");
    expect(halo!.style.pointerEvents).toBe("none");

    expect(webglContextCalls).toBe(1);
    expect(getContextSpy.mock.calls.filter(([type]) => type === "2d")).toHaveLength(0);
    expect(dataUrlCalls).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(fake.linkProgram).toHaveBeenCalledTimes(1);
    expect(fake.getShaderParameter).not.toHaveBeenCalled();
    expect(fake.getProgramParameter).not.toHaveBeenCalled();
    expect(fake.getUniformLocation).not.toHaveBeenCalled();
    expect(fake.useProgram).not.toHaveBeenCalled();
    expect(fake.drawArrays).not.toHaveBeenCalled();

    // 每帧一次 COMPLETION_STATUS_KHR 查询；未完成不查询 LINK_STATUS、不装配、不绘制。
    act(() => stepFrames(16));
    expect(fake.getProgramParameter).toHaveBeenCalledTimes(1);
    expect(fake.getProgramParameter.mock.calls[0]?.[1]).toBe(COMPLETION_STATUS_KHR);
    expect(fake.getShaderParameter).not.toHaveBeenCalled();
    expect(fake.drawArrays).not.toHaveBeenCalled();
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBe(halo);

    act(() => stepFrames(16));
    expect(fake.getProgramParameter).toHaveBeenCalledTimes(2);
    expect(
      fake.getProgramParameter.mock.calls.every(([, pname]) => pname === COMPLETION_STATUS_KHR),
    ).toBe(true);
    expect(fake.drawArrays).not.toHaveBeenCalled();

    fake.setComplete(true);
    act(() => stepFrames(16));
    expect(fake.getProgramParameter.mock.calls.some(([, pname]) => pname === 35714)).toBe(true);
    expect(fake.getShaderParameter).not.toHaveBeenCalled();
    expect(fake.getUniformLocation).toHaveBeenCalled();
    expect(fake.useProgram).toHaveBeenCalled();
    expect(fake.drawArrays).toHaveBeenCalledTimes(1);
    // 首帧已绘制后光环被移除；滤镜尚未挂载（下一帧才挂载），无空窗闪烁。
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBeNull();
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(dataUrlCalls).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);

    act(() => stepFrames(16));
    expect(rootContainer.querySelector("filter")).not.toBeNull();
    expect(dataUrlCalls.length).toBeGreaterThan(0);
    expect(imageDecodeCalls).toBeGreaterThan(0);

    act(() => stepFrames(3000));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-parallel");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展可用：取消待初始化的 CSS 光环会清理回调/资源并淡出，旧请求不复活且可重新触发", () => {
    const firstGl = createFakeWebGL({ parallel: true, complete: false });
    currentGl = firstGl;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-pending" }),
      cancelToken: 0,
      onComplete,
    });
    const halo = rootContainer.querySelector<HTMLElement>("[data-ai-beam-instant-halo]");
    expect(halo).not.toBeNull();
    expect(firstGl.deleteProgram).not.toHaveBeenCalled();

    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-pending" }),
      cancelToken: 1,
      onComplete,
    });
    // 取消即 dispose 未完成初始化，清理 shader/program；不查询完成状态、不绘制、不生成编码资产。
    expect(firstGl.deleteProgram).toHaveBeenCalledTimes(1);
    expect(firstGl.deleteShader).toHaveBeenCalled();
    expect(firstGl.getProgramParameter).not.toHaveBeenCalled();
    expect(firstGl.drawArrays).not.toHaveBeenCalled();
    expect(getContextSpy.mock.calls.filter(([type]) => type === "2d")).toHaveLength(0);
    expect(dataUrlCalls).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBe(halo);

    act(() => stepFrames(80));
    expect(firstGl.getProgramParameter).not.toHaveBeenCalled();
    expect(firstGl.drawArrays).not.toHaveBeenCalled();
    expect(Number(halo!.style.opacity)).toBeGreaterThan(0);
    expect(Number(halo!.style.opacity)).toBeLessThan(1);

    act(() => stepFrames(120));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-cancel-pending");
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBeNull();
    expect(pendingFrames.size).toBe(0);

    // 旧请求不再轮询/复活；重新触发创建新的独立初始化并可完成。
    act(() => stepFrames(160));
    expect(firstGl.getProgramParameter).not.toHaveBeenCalled();
    expect(firstGl.drawArrays).not.toHaveBeenCalled();

    const secondGl = createFakeWebGL({ parallel: true, complete: true });
    currentGl = secondGl;
    renderOverlay({
      trigger: fullTrigger({ id: "beam-reentry" }),
      cancelToken: 1,
      onComplete,
    });
    expect(webglContextCalls).toBe(2);
    expect(secondGl.createProgram).toHaveBeenCalledTimes(1);
    act(() => stepFrames(16));
    act(() => stepFrames(16));
    expect(secondGl.drawArrays).toHaveBeenCalled();
    act(() => stepFrames(3000));
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(onComplete).toHaveBeenLastCalledWith("beam-reentry");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展可用：链接失败按既有 2D 降级完成且不抛异常", () => {
    const fake = createFakeWebGL({ parallel: true, complete: true });
    fake.setLinkStatus(false);
    currentGl = fake;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    renderOverlay({ trigger: fullTrigger({ id: "beam-link-fail" }), onComplete });
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).not.toBeNull();

    expect(() => {
      act(() => stepFrames(300));
    }).not.toThrow();
    expect(fake.getProgramParameter.mock.calls.some(([, pname]) => pname === 35714)).toBe(true);
    expect(fake.deleteProgram).toHaveBeenCalled();
    expect(fake.drawArrays).not.toHaveBeenCalled();
    const overlayCanvas = rootContainer.querySelector<HTMLCanvasElement>("[data-ai-beam-canvas]");
    expect(overlayCanvas).not.toBeNull();
    const fallbackContext = twoDContexts.find((ctx) => ctx.canvas === overlayCanvas);
    expect(fallbackContext?.stroke).toHaveBeenCalled();
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBeNull();

    expect(() => {
      act(() => stepFrames(3000));
    }).not.toThrow();
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-link-fail");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展不可用：保持既有同步初始化（不延迟轮询、不永久 2D 降级、无即时光环声明）", () => {
    const fake = createFakeWebGL({ parallel: false });
    currentGl = fake;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    expect(getContextSpy).not.toHaveBeenCalled();

    renderOverlay({ trigger: fullTrigger({ id: "beam-sync-fallback" }), onComplete });
    expect(webglContextCalls).toBe(1);
    expect(fake.getExtension).toHaveBeenCalledWith("KHR_parallel_shader_compile");
    expect(fake.getShaderParameter).toHaveBeenCalledTimes(2);
    expect(fake.getProgramParameter).toHaveBeenCalledWith(expect.anything(), 35714);
    expect(
      fake.getProgramParameter.mock.calls.some(([, pname]) => pname === COMPLETION_STATUS_KHR),
    ).toBe(false);
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBeNull();
    expect(rootContainer.querySelector("filter")).not.toBeNull();
    expect(fake.drawArrays).not.toHaveBeenCalled();

    act(() => stepFrames(300));
    expect(fake.drawArrays).toHaveBeenCalled();
    act(() => stepFrames(2600));
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-sync-fallback");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展可用：两个实例上下文/轮询/首帧互相隔离，完成后再次触发复用且无光环", () => {
    const glA = createFakeWebGL({ parallel: true, complete: false });
    const glB = createFakeWebGL({ parallel: true, complete: false });
    const contexts = new Map<HTMLCanvasElement, FakeWebGL>();
    getContextSpy.mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
      if (contextId === "webgl") {
        webglContextCalls += 1;
        let existing = contexts.get(this);
        if (!existing) {
          existing = contexts.size === 0 ? glA : glB;
          contexts.set(this, existing);
        }
        return existing.gl;
      }
      if (contextId === "2d") return createFake2d(this) as unknown as CanvasRenderingContext2D;
      return null;
    } as never);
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
      renderPair(fullTrigger({ id: "a-1" }), null);
      expect(webglContextCalls).toBe(1);
      expect(rootContainer.querySelectorAll("[data-ai-beam-instant-halo]")).toHaveLength(1);
      glA.setComplete(true);
      act(() => stepFrames(16));
      expect(glA.drawArrays).toHaveBeenCalledTimes(1);
      expect(glB.drawArrays).not.toHaveBeenCalled();
      expect(rootContainer.querySelectorAll("[data-ai-beam-instant-halo]")).toHaveLength(0);
      expect(glA.getProgramParameter).toHaveBeenCalledTimes(2);

      renderPair(fullTrigger({ id: "a-1" }), fullTrigger({ id: "b-1" }));
      expect(webglContextCalls).toBe(2);
      expect(rootContainer.querySelectorAll("[data-ai-beam-instant-halo]")).toHaveLength(1);
      expect(glB.getProgramParameter).not.toHaveBeenCalled();
      glB.setComplete(true);
      act(() => stepFrames(16));
      expect(glB.drawArrays).toHaveBeenCalledTimes(1);
      expect(glA.drawArrays.mock.calls.length).toBeGreaterThanOrEqual(1);

      // 各自完成后再次触发 A 复用自身 renderer，不再建 program 也不出现光环。
      act(() => stepFrames(3200));
      const drawsBeforeA2 = glA.drawArrays.mock.calls.length;
      renderPair(fullTrigger({ id: "a-2" }), null);
      expect(webglContextCalls).toBe(2);
      expect(glA.createProgram).toHaveBeenCalledTimes(1);
      expect(rootContainer.querySelectorAll("[data-ai-beam-instant-halo]")).toHaveLength(0);
      act(() => stepFrames(16));
      expect(glA.drawArrays.mock.calls.length).toBeGreaterThan(drawsBeforeA2);
    } finally {
      targetA.remove();
      targetB.remove();
    }
  });

  it("扩展可用：首帧接管后立即取消淡出不生成 SVG / 蒙版 / 解码资产，仅 WebGL 淡出", () => {
    const fake = createFakeWebGL({ parallel: true, complete: true });
    currentGl = fake;
    const onComplete = vi.fn<(triggerId: string) => void>();
    renderOverlay({ onComplete });
    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-after-first" }),
      cancelToken: 0,
      onComplete,
    });
    act(() => stepFrames(16));
    expect(fake.drawArrays).toHaveBeenCalledTimes(1);
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).toBeNull();
    expect(rootContainer.querySelector("filter")).toBeNull();
    expect(dataUrlCalls).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);

    renderOverlay({
      trigger: fullTrigger({ id: "beam-cancel-after-first" }),
      cancelToken: 1,
      onComplete,
    });
    act(() => stepFrames(200));
    expect(dataUrlCalls).toHaveLength(0);
    expect(twoDContexts).toHaveLength(0);
    expect(imageDecodeCalls).toBe(0);
    expect(fake.drawArrays.mock.calls.length).toBeGreaterThan(1);
    expect(beamRoot().getAttribute("data-ai-beam-state")).toBe("idle");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("beam-cancel-after-first");
    expect(pendingFrames.size).toBe(0);
  });

  it("扩展可用：卸载待初始化实例取消帧回调并清理 shader/program，之后不轮询不绘制", () => {
    const fake = createFakeWebGL({ parallel: true, complete: false });
    currentGl = fake;
    renderOverlay({ trigger: fullTrigger({ id: "beam-unmount-pending" }) });
    expect(rootContainer.querySelector("[data-ai-beam-instant-halo]")).not.toBeNull();
    expect(fake.getProgramParameter).not.toHaveBeenCalled();

    act(() => root.unmount());
    expect(fake.deleteProgram).toHaveBeenCalledTimes(1);
    expect(fake.deleteShader).toHaveBeenCalled();
    expect(pendingFrames.size).toBe(0);

    act(() => stepFrames(200));
    expect(fake.getProgramParameter).not.toHaveBeenCalled();
    expect(fake.drawArrays).not.toHaveBeenCalled();
    expect(getContextSpy.mock.calls.filter(([type]) => type === "2d")).toHaveLength(0);
  });

  it("扩展可用：深色/轻量强度光环沿用位置与主题令牌，并使用更小尺寸", () => {
    const fake = createFakeWebGL({ parallel: true, complete: false });
    currentGl = fake;
    renderOverlay({
      trigger: fullTrigger({
        id: "beam-halo-subtle",
        intensity: "subtle",
        originX: 1200,
        originY: -50,
      }),
      theme: "dark",
    });
    const halo = rootContainer.querySelector<HTMLElement>("[data-ai-beam-instant-halo]");
    expect(halo).not.toBeNull();
    expect(halo!.getAttribute("data-ai-beam-halo-theme")).toBe("dark");
    expect(halo!.getAttribute("data-ai-beam-halo-intensity")).toBe("subtle");
    expect(halo!.style.width).toBe("156px");
    expect(halo!.style.height).toBe("156px");
    expect(halo!.style.background).toContain("var(--theme-title)");
    expect(halo!.style.background).toContain("var(--theme-primary)");
    expect(halo!.style.left).not.toBe("1200px");
    expect(halo!.style.top).not.toBe("-50px");
  });
});
