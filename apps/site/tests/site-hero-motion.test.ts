import { useEffect, type RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePreviewMotion } from "../app/site-hero/use-preview-motion";

vi.mock("react", () => ({
  useEffect: vi.fn(),
  useRef: (current: unknown) => ({ current }),
  useState: <T>(value: T) => [value, vi.fn()],
}));

function motionNode(left: number, top: number, width: number, height: number) {
  return {
    rect: { left, top, width, height, right: left + width, bottom: top + height },
    offsetTop: top - 300,
    offsetHeight: height,
    getBoundingClientRect() {
      return this.rect;
    },
    style: {
      transform: "",
      opacity: "",
      removeProperty(property: "transform" | "opacity") {
        this[property] = "";
      },
    },
  };
}

function MotionFixture({ paper }: { paper: RefObject<HTMLElement> }) {
  usePreviewMotion(paper, "preview");
  return null;
}

async function mountMotion() {
  const theme = { theme: "light" };
  const title = motionNode(220, 350, 220, 30);
  const quote = motionNode(220, 450, 2, 60);
  const mark = motionNode(310, 550, 100, 20);
  type MotionNode = ReturnType<typeof motionNode>;
  const targets: Record<string, MotionNode & { parentElement?: MotionNode }> = {
    "[data-hero-title]": title,
    "[data-hero-quote]": { ...quote, parentElement: quote },
    "[data-hero-mark]": { ...mark, parentElement: mark },
  };
  const cursors = [motionNode(0, 0, 0, 0), motionNode(0, 0, 0, 0), motionNode(0, 0, 0, 0)];
  const paper = Object.assign(new EventTarget(), motionNode(180, 300, 600, 420), {
    dataset: { heroMotion: "" },
    querySelector: (selector: string) => targets[selector],
    querySelectorAll: () => cursors,
    contains: (node: unknown) => node === title,
  });
  const window = Object.assign(new EventTarget(), {
    innerHeight: 720,
    matchMedia: () => Object.assign(new EventTarget(), { matches: true }),
  });
  const hitTest = vi.fn((_x: number, _y: number) => title as unknown);
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: theme },
    fonts: { ready: Promise.resolve() },
    hasFocus: () => true,
    visibilityState: "visible",
    elementFromPoint: hitTest,
  });

  let notifyTheme: (() => void) | undefined;
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        notifyTheme = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  let nextFrameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrameId, callback);
    return nextFrameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);

  MotionFixture({ paper: { current: paper } as unknown as RefObject<HTMLElement> });
  vi.mocked(useEffect).mock.lastCall?.[0]();
  await document.fonts.ready;

  return {
    paper,
    cursors,
    hitTest,
    window,
    writeTheme(value: string) {
      theme.theme = value;
      notifyTheme?.();
    },
    frame(time: number) {
      // Callbacks queued while running a frame belong to the next frame.
      const queued = [...frames];
      for (const [id, callback] of queued) {
        if (frames.delete(id)) callback(time);
      }
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("site hero preview motion", () => {
  it("keeps the original playback through same-theme writes during initialization and motion", async () => {
    const { paper, cursors, writeTheme, frame } = await mountMotion();

    frame(0);
    writeTheme("light");
    expect(paper.dataset.heroMotion).toBe("pending");
    frame(400);
    frame(550);
    expect(paper.dataset.heroMotion).toBe("running");
    expect(Number(cursors[0].style.opacity)).toBeGreaterThan(0);

    writeTheme("light");
    frame(650);
    expect(paper.dataset.heroMotion).toBe("running");
    expect(Number(cursors[0].style.opacity)).toBeGreaterThan(0);

    writeTheme("dark");
    expect(paper.dataset.heroMotion).toBe("complete");
    expect(cursors[0].style.opacity).toBe("");
  });

  it("waits until the real landing points stay in view and clear of the sticky header", async () => {
    const { paper, cursors, hitTest, window, frame } = await mountMotion();

    window.innerHeight = 550;
    frame(0);
    frame(600);
    expect(paper.dataset.heroMotion).toBe("pending");
    expect(hitTest).not.toHaveBeenCalled();

    window.innerHeight = 720;
    hitTest.mockImplementation((x, y) =>
      x === 330 && y === 351 ? null : paper.querySelector("[data-hero-title]"),
    );
    window.dispatchEvent(new Event("scroll"));
    frame(700);
    frame(1200);
    expect(hitTest).toHaveBeenCalledWith(330, 351);
    expect(paper.dataset.heroMotion).toBe("pending");

    hitTest.mockReturnValue(paper.querySelector("[data-hero-title]"));
    window.dispatchEvent(new Event("scroll"));
    frame(1300);
    frame(1500);
    hitTest.mockReturnValue(null);
    frame(1600);
    hitTest.mockReturnValue(paper.querySelector("[data-hero-title]"));
    window.dispatchEvent(new Event("scroll"));
    frame(1800);
    frame(2199);
    expect(paper.dataset.heroMotion).toBe("pending");
    expect(cursors[0].style.transform).toBe("");

    frame(2200);
    frame(2300);
    expect(paper.dataset.heroMotion).toBe("running");
    expect(hitTest).toHaveBeenCalledWith(360, 569);
    expect(Number(cursors[0].style.opacity)).toBeGreaterThan(0);
  });
});
