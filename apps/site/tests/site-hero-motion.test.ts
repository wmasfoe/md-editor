// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { mountDrawing } from "../app/site-draw/engine";

const disposers: (() => void)[] = [];

function fixture({ hidden = false, enabled = true } = {}) {
  document.body.innerHTML = `
    <main>
      <section data-draw-scene="hero">
        <span data-hero-draw="wordmark" data-draw-wordmark>Inkpoint</span>
        <a href="#download" data-hero-draw="button">Download</a>
        <figure data-hero-draw="window"></figure>
        <button data-draw-replay hidden>Replay</button>
      </section>
    </main>
    <svg aria-hidden="true"></svg>`;
  let visibility = hidden ? "hidden" : "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility as DocumentVisibilityState,
  );
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1280);
  vi.stubGlobal("innerHeight", 720);
  const media = Object.assign(new EventTarget(), { matches: enabled });
  vi.stubGlobal("matchMedia", () => media);
  const frames = new Map<number, FrameRequestCallback>();
  let count = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++count, callback);
    return count;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const main = document.querySelector("main")!;
  const hero = document.querySelector("section")!;
  const layer = document.querySelector("svg")!;
  const preview = document.querySelector("figure")!;
  const button = document.querySelector("button")!;
  let logoTop = 90;
  vi.spyOn(hero, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, logoTop - 45, 1280, 800),
  );
  vi.spyOn(preview, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 530, 1120, 460));
  vi.spyOn(hero.querySelector("span")!, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(500, logoTop, 240, 80),
  );
  vi.spyOn(hero.querySelector("a")!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(490, 330, 135, 44),
  );
  disposers.push(mountDrawing(main, layer));
  return {
    hero,
    layer,
    preview,
    button,
    main,
    media,
    frames,
    frame(time: number) {
      const queued = [...frames];
      for (const [id, callback] of queued) if (frames.delete(id)) callback(time);
    },
    show() {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    moveHero(value: number) {
      logoTop = value;
      window.dispatchEvent(new Event("resize"));
    },
  };
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("home drawing lifecycle", () => {
  it("starts while visible without focus or a fully exposed editor, and restores the DOM on interaction", () => {
    const { hero, layer, preview, frames, frame } = fixture();
    frame(10);
    expect(hero.dataset.drawState).toBe("running");
    expect(layer.querySelectorAll("[data-draw-cursor]").length).toBeGreaterThanOrEqual(6);
    expect(preview.style.getPropertyValue("--draw-opacity")).toBe("0.31");
    preview.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(hero.dataset.drawState).toBe("complete");
    expect(layer.childElementCount).toBe(0);
    expect(preview.style.getPropertyValue("--draw-opacity")).toBe("");
    frame(20);
    expect(frames.size).toBe(0);
  });

  it("keeps a background-first visit pending and supports explicit replay after leaving view", () => {
    const { hero, layer, button, frame, show, moveHero } = fixture({ hidden: true });
    frame(100);
    expect(layer.childElementCount).toBe(0);
    show();
    frame(110);
    expect(hero.dataset.drawState).toBe("running");
    moveHero(-900);
    frame(150);
    expect(hero.dataset.drawState).toBe("complete");
    expect(layer.childElementCount).toBe(0);
    moveHero(90);
    button.focus();
    button.click();
    frame(200);
    expect(hero.dataset.drawState).toBe("running");
    expect(document.activeElement).toBe(button);
    frame(2630);
    expect(hero.dataset.drawState).toBe("complete");
    expect(layer.childElementCount).toBe(0);
  });

  it("settles a running scene if the media query changes before its next frame", () => {
    const { hero, media, layer, preview, frame } = fixture();
    frame(10);
    media.matches = false;
    frame(20);
    expect(hero.dataset.drawState).toBe("complete");
    expect(layer.childElementCount).toBe(0);
    expect(preview.hasAttribute("data-drawing")).toBe(false);
  });

  it("leaves the static page and a hidden replay control for unsupported motion settings", () => {
    const { hero, preview, layer, button, frame } = fixture({ enabled: false });
    frame(100);
    expect(button.hidden).toBe(true);
    expect(hero.dataset.drawState).toBeUndefined();
    expect(preview.hasAttribute("data-drawing")).toBe(false);
    expect(layer.childElementCount).toBe(0);
  });

  it("waits for a lazy later scene to settle, accepts repeated markers and skips CM-owned markers", async () => {
    const { main, layer, hero, moveHero, frame } = fixture();
    moveHero(-900);
    frame(10);
    const scene = document.createElement("section");
    scene.dataset.drawScene = "details";
    scene.innerHTML =
      '<div data-draw="frame"></div><div data-draw="frame"></div><div class="cm-editor"><div data-draw="frame"></div></div>';
    for (const node of [scene, ...scene.querySelectorAll("[data-draw]")]) {
      vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 160, 400, 240));
    }
    main.append(scene);
    await Promise.resolve();
    frame(100);
    frame(304);
    expect(scene.dataset.drawState).toBeUndefined();
    frame(305);
    expect(scene.dataset.drawState).toBe("running");
    expect(layer.querySelectorAll("[data-draw-selection]")).toHaveLength(2);
    expect(scene.querySelector(".cm-editor [data-draw]")!.hasAttribute("data-drawing")).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(layer.childElementCount).toBe(0);
    expect(scene.dataset.drawState).toBe("complete");
    expect(hero.dataset.drawState).toBeUndefined();
  });
});

describe("MDX drawing projection", () => {
  it("draws the outer frame before late mounting, then annotates the formatted editor from the overlay", async () => {
    const { main, layer, moveHero, frame } = fixture();
    moveHero(-900);
    const scene = document.createElement("section");
    scene.dataset.drawScene = "mdx";
    scene.innerHTML = '<div data-draw="frame" data-draw-mdx-stage="true"></div>';
    const stage = scene.firstElementChild!;
    for (const node of [scene, stage]) {
      vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 110, 400, 350));
    }
    main.append(scene);
    await Promise.resolve();
    frame(100);
    frame(360);
    expect(layer.querySelectorAll("[data-draw-selection]")).toHaveLength(1);
    expect(layer.querySelector("[data-draw-type-cover]")).toBeNull();
    frame(1450);
    expect(scene.dataset.drawState).toBe("complete");

    stage.innerHTML =
      '<div class="cm-editor cm-md-editor--wysiwyg"><div class="cm-scroller"><div class="cm-line cm-md-heading">Title</div><div class="cm-line">Paragraph</div><div class="cm-md-mdx-widget--callout">Callout</div></div></div>';
    const scroller = stage.querySelector(".cm-scroller")!;
    const paragraph = scroller.children[1];
    const callout = scroller.children[2];
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 125, 400, 310));
    vi.spyOn(paragraph, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 170, 320, 25));
    vi.spyOn(callout, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 215, 320, 95));
    vi.stubGlobal("Range", document.createRange().constructor);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    disposers.push(() => Reflect.deleteProperty(Range.prototype, "getClientRects"));
    await Promise.resolve();
    frame(1540);
    frame(1710);
    expect(layer.querySelector("[data-draw-type-cover]")).not.toBeNull();
    expect(layer.querySelectorAll("[data-draw-selection]")).toHaveLength(1);
    expect(stage.querySelector("[data-drawing]")).toBeNull();
    paragraph.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(layer.childElementCount).toBe(0);
    expect(paragraph.textContent).toBe("Paragraph");
  });
});
