/**
 * 折叠侧栏左缘展开箭头 + 顶栏收起按钮（原 chevron）+ 收起后的提示停留（不播飞行）。
 *
 * 覆盖 spec §12 的可自动化部分：
 * 1. 箭头几何：1280×720 / 760×520 × 宣纸 / 炭焙，x=0.5、32×60、箭头盒 32×40、
 *    中心 y = 40 + (视口高−40)/2；触发区 32 × min(240, 正文区 50%)；窄窗静止 0.32、宽窗静止隐藏；
 * 2. 像素采样：窄窗静止态的实际渲染色 = `--theme-muted` 以 32% 合成在画布上；hover 后 = `--theme-title`；
 * 3. 时序：进入 120ms 前不出现；离开 240ms 后才消失；点击展开；聚焦与键盘触发；
 * 4. 顶行四颗按钮同基线（中心差 ≤0.5px）、28×28 槽位未被裁；
 * 5. 收起只播「提示停留」：不创建 ghost、没有飞行层，0/150/300/1000ms 恒为提示相位，
 *    首次 2400ms / 之后 900ms 后淡回静止；
 * 6. reduced-motion 不产生位移。
 *
 * 原生窗口层（WKWebView 的交通灯、`prefers-reduced-motion` 的系统开关）不在浏览器 e2e 覆盖范围。
 */
import { expect, test, type Page } from "@playwright/test";
import { MAIN_EDITOR_TITLE_BAR_HEIGHT_PX } from "../src/app/window-chrome-metrics";
import { REVEAL_HIT_INSET_Y } from "../src/components/AppSidebar/sidebar-reveal-geometry";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";

const SCREENSHOT_DIR = resolve(
  process.env.MD_SIDEBAR_REVEAL_SCREENSHOT_DIR ?? "test-results/sidebar-reveal",
);

const HANDLE = '[data-testid="sidebar-reveal-handle"]';
const FOCUS_RING = '[data-testid="sidebar-reveal-focus-ring"]';
const TRIGGER = '[data-testid="sidebar-reveal-trigger"]';
/** 飞行层已下线：这个选择器只用来断言「永远不存在」 */
const GHOST = '[data-testid="sidebar-flight-ghost"]';
const COLLAPSE_BUTTON = "[data-sidebar-collapse-button]";
const TITLE_BAR_HEIGHT = MAIN_EDITOR_TITLE_BAR_HEIGHT_PX;

/** 视觉盒 / 箭头盒（2× 定稿档），与 `sidebar-reveal-geometry.ts` 的常量一致 */
const HANDLE_WIDTH = 32;
const HANDLE_HEIGHT = 60;
const ARROW_WIDTH = 32;
const ARROW_HEIGHT = 40;

/**
 * 读取页面上单个像素的实际渲染色。
 *
 * Playwright 没有取色 API，而这里只需要判断一个合成比例，不值得为一次断言引入图像依赖：
 * Chromium 截出的 `1×1` PNG 只有一条扫描线且只有一行，任何 PNG 滤波类型在
 * 「首行 + 单像素」下都退化为原值 —— inflate 后跳过行首 filter 字节，读 bpp 字节即可。
 */
async function samplePixel(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const buffer = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
  });
  return decodeSinglePixelPng(buffer);
}

function decodeSinglePixelPng(buffer: Buffer): [number, number, number] {
  let offset = 8; // 跳过 PNG 签名
  let bitDepth = 8;
  let colorType = 6;
  const idat: Buffer[] = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bitDepth !== 8 || channels === 0) {
    throw new Error(`不支持的截图 PNG 格式：bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  return [raw[1]!, raw[2]!, raw[3]!];
}

/**
 * 两个像素 RGB 的曼哈顿距离；取与背景偏离最大的候选点（覆盖度最高、不受抗锯齿影响）。
 */
function colorDeviation(pixel: readonly number[], background: readonly number[]) {
  return pixel.reduce((sum, value, index) => sum + Math.abs(value - (background[index] ?? 0)), 0);
}

function expectColorClose(
  actual: readonly number[],
  expected: readonly number[],
  tolerance = 2,
  label = "",
) {
  for (let index = 0; index < 3; index += 1) {
    expect(
      Math.abs((actual[index] ?? 0) - (expected[index] ?? 0)),
      `${label} ch${index}`,
    ).toBeLessThanOrEqual(tolerance);
  }
}

interface OpenOptions {
  readonly width: number;
  readonly height: number;
  readonly theme: "light" | "dark";
  /** 首次使用提示是否已出现过（false 时停留 2400ms） */
  readonly hintSeen?: boolean;
  readonly reducedMotion?: boolean;
}

async function openApp(page: Page, options: OpenOptions): Promise<void> {
  await page.addInitScript(
    ({ theme, hintSeen }) => {
      localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode: theme } }));
      if (hintSeen) {
        localStorage.setItem("sidebarRevealHintSeen", "1");
      } else {
        localStorage.removeItem("sidebarRevealHintSeen");
      }
    },
    { theme: options.theme, hintSeen: options.hintSeen ?? true },
  );
  if (options.reducedMotion) {
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  await page.setViewportSize({ width: options.width, height: options.height });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#welcome-title")).toBeVisible();
}

async function collapseSidebarViaButton(page: Page): Promise<void> {
  await page.locator(COLLAPSE_BUTTON).click();
}

/**
 * 等到「折叠态 + 停留窗口已结束」的静止把手。
 *
 * 窄窗（760–959px）启动时侧栏本来就是折叠的，没有可点的收起按钮，因此只在按钮存在时才收起。
 */
async function settleCollapsedHandle(page: Page): Promise<void> {
  if ((await page.locator(COLLAPSE_BUTTON).count()) > 0) {
    await collapseSidebarViaButton(page);
    await expect(page.locator(GHOST)).toHaveCount(0, { timeout: 2000 });
  }
  await expect(page.locator(HANDLE)).toHaveCount(1);
  await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
    timeout: 5000,
  });
}

/** 主区内容列外层（FLIP 落点，见 `sidebar-panel-motion`） */
const FLIP_CONTENT = "[data-sidebar-flip-content]";

/** 合成一次 pointermove（window 级追踪只读坐标，不需要真实指针） */
async function dispatchPointer(page: Page, x: number, y: number): Promise<void> {
  await page.evaluate(
    ({ clientX, clientY }) => {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY, bubbles: true }));
    },
    { clientX: x, clientY: y },
  );
}

const isIdentityTransform = (value: string): boolean =>
  value === "none" || value === "matrix(1, 0, 0, 1, 0, 0)";

/** 正文区垂直中线（热区中点）；热区 = `32 × min(240, 正文区 50%)`，垂直居中 */
function hotZoneY(viewportHeight: number, ratio = 0.5): number {
  const body = viewportHeight - TITLE_BAR_HEIGHT;
  const height = Math.min(240, body / 2);
  return TITLE_BAR_HEIGHT + body / 2 - height / 2 + height * ratio;
}

/**
 * 把真实指针移到感应热区上。
 *
 * 热区本身是 `pointer-events: none` 的纯几何区域（接收事件会把正文最左侧的点击 / 选词吞掉），
 * 所以不能再用 `locator(TRIGGER).hover()` —— 显现判定走 window 级 `pointermove` 坐标 +
 * 热区矩形命中，这里直接给真实指针坐标即可。
 */
async function hoverHotZone(page: Page, viewportHeight = 720, ratio = 0.5): Promise<void> {
  await page.mouse.move(16, hotZoneY(viewportHeight, ratio));
}

const handleBox = (page: Page) =>
  page.locator(HANDLE).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      centerY: rect.y + rect.height / 2,
      opacity: Number(getComputedStyle(element).opacity),
      phase: element.getAttribute("data-reveal-phase"),
    };
  });

test.describe("箭头几何：视口 × 主题", () => {
  for (const viewport of [
    { label: "1280×720", width: 1280, height: 720 },
    { label: "760×520", width: 760, height: 520 },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      test(`${viewport.label} ${theme}：x=0.5、32×60、箭头盒 32×40、正文区垂直居中`, async ({
        page,
      }) => {
        await openApp(page, { width: viewport.width, height: viewport.height, theme });
        await settleCollapsedHandle(page);

        // 折叠容器与主顶栏共用 window-chrome-metrics 高度：从主顶栏下缘开始。
        const chromePosition = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>(
            "section[aria-label] > div[data-tauri-drag-region]",
          )!;
          const reveal = document.querySelector<HTMLElement>(
            '[data-testid="collapsed-sidebar-reveal"]',
          )!;
          const barRect = bar.getBoundingClientRect();
          const revealRect = reveal.getBoundingClientRect();
          return {
            barHeight: barRect.height,
            barBottom: barRect.bottom,
            revealTop: revealRect.top,
          };
        });
        expect(chromePosition).toEqual({
          barHeight: TITLE_BAR_HEIGHT,
          barBottom: TITLE_BAR_HEIGHT,
          revealTop: TITLE_BAR_HEIGHT,
        });

        // 静止态：宽窗完全隐藏（opacity 0），窄窗常驻 0.32 且必须完整贴边（不被自己推出窗口）
        const isNarrow = viewport.width < 960;
        const resting = await handleBox(page);
        expect(resting.phase).toBe("hidden");
        expect(resting.opacity).toBeCloseTo(isNarrow ? 0.32 : 0, 2);
        if (isNarrow) {
          expect(resting.x).toBe(0.5);
          expect(resting.width).toBe(HANDLE_WIDTH);
          expect(resting.height).toBe(HANDLE_HEIGHT);
        }

        // 显现态：贴窗口左缘内缩 0.5、32×60、正文区（顶栏 40px 以下）垂直中点
        await hoverHotZone(page, viewport.height);
        await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
          timeout: 1500,
        });
        const box = await handleBox(page);
        expect(box.width).toBe(HANDLE_WIDTH);
        expect(box.height).toBe(HANDLE_HEIGHT);
        expect(box.x).toBe(0.5);
        expect(
          Math.abs(box.centerY - (TITLE_BAR_HEIGHT + (viewport.height - TITLE_BAR_HEIGHT) / 2)),
        ).toBeLessThanOrEqual(1);

        // 宽窗静止时按钮是 pointer-events: none，指针落上那一刻 hover 链指向触发区；
        // 显现相位开启 pointer-events 后需要再来一次 mousemove，浏览器才会把 :hover 落到按钮上。
        await page.mouse.move(box.x + HANDLE_WIDTH / 2, box.centerY);

        // 箭头盒：2× 渲染成 32×40，在 32×60 视觉盒里上下各留 10px，贴左缘 0.5px
        const arrow = await page.locator(`${HANDLE} svg`).evaluate((svg) => {
          const rect = svg.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            viewBox: svg.getAttribute("viewBox"),
            pathCount: svg.querySelectorAll("path").length,
          };
        });
        expect(arrow.width).toBe(ARROW_WIDTH);
        expect(arrow.height).toBe(ARROW_HEIGHT);
        expect(arrow.x).toBe(0.5);
        expect(arrow.viewBox).toBe("0 0 16 20");
        expect(arrow.pathCount).toBe(1);
        expect(Math.abs(arrow.y - (box.centerY - ARROW_HEIGHT / 2))).toBeLessThanOrEqual(0.5);

        const visual = await page.locator(HANDLE).evaluate((button) => {
          const svg = button.querySelector("svg")!;
          const path = svg.querySelector("path")!;
          const style = getComputedStyle(button);
          return {
            background: style.backgroundColor,
            shadow: style.boxShadow,
            color: style.color,
            title: (() => {
              const probe = document.createElement("span");
              probe.style.color = "var(--theme-title)";
              button.append(probe);
              const value = getComputedStyle(probe).color;
              probe.remove();
              return value;
            })(),
            fill: getComputedStyle(path).fill,
            hidden: svg.getAttribute("aria-hidden"),
            label: button.getAttribute("aria-label"),
          };
        });
        expect(visual.background).toBe("rgba(0, 0, 0, 0)");
        expect(visual.shadow).toBe("none");
        expect(visual.fill).toBe(visual.color);
        // hover 在触发区上就等于悬停箭头：墨迹提亮到 --theme-title
        expect(visual.color).toBe(visual.title);
        expect(visual.hidden).toBe("true");
        expect(visual.label).toBeTruthy();

        // 感应触发区：32px 宽、高度取 240 与正文区 50% 的较小值，且整体在顶栏 40px 以下
        const trigger = await page.locator(TRIGGER).evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            top: rect.top,
            centerY: rect.y + rect.height / 2,
          };
        });
        const bodyHeight = viewport.height - TITLE_BAR_HEIGHT;
        expect(trigger.width).toBe(HANDLE_WIDTH);
        expect(trigger.height).toBe(Math.min(240, bodyHeight / 2));
        expect(trigger.top).toBeGreaterThanOrEqual(TITLE_BAR_HEIGHT);
        expect(Math.abs(trigger.centerY - box.centerY)).toBeLessThanOrEqual(1);

        await mkdir(SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: resolve(
            SCREENSHOT_DIR,
            `handle-revealed-${viewport.width}x${viewport.height}-${theme}.png`,
          ),
        });
      });
    }
  }
});

/**
 * 窄窗静止 32%：既看计算样式，也看真实合成像素。
 *
 * 采样点选在箭头交点附近（2× 渲染后交点圆弧半径 4.4px 的实心区）：
 * 路径交点弧心在 viewBox `(9.81, 10)`，屏幕 x = 0.5 + 9.81 × 2 ≈ 20.1，y = 视觉盒中心。
 * 取 `19 / 20 / 21` 三个候选像素，选与背景偏离最大的那个。
 *
 * 合成比例用「同一像素、同一形状」的两个 inline opacity 自校准：
 * `B`（opacity 0）= 底色，`F`（opacity 1）= 完全不透明的同一墨迹（未 hover = muted）。
 * 于是 `(静止 − B) / (F − B)` 只反映 group opacity，与抗锯齿覆盖度、设备像素无关；
 * 也就不需要从令牌重算颜色（那是「算出来对不对」而不是「画出来对不对」）。
 */
test.describe("窄窗静止 32% 与 hover 提亮（像素采样）", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`760×520 ${theme}：静止 = muted×32%，hover = title`, async ({ page }) => {
      await openApp(page, { width: 760, height: 520, theme });
      await settleCollapsedHandle(page);

      const geometry = await handleBox(page);
      expect(geometry.opacity).toBeCloseTo(0.32, 2);
      const sampleY = Math.round(geometry.centerY);
      const candidates = [19, 20, 21];

      /** 采样期间关掉 opacity 过渡：否则取到的是过渡中间值，而不是目标不透明度 */
      const withInlineOpacity = async <T>(opacity: string, read: () => Promise<T>): Promise<T> => {
        await page.locator(HANDLE).evaluate(async (element, value) => {
          const node = element as HTMLElement;
          node.style.transition = "none";
          node.style.opacity = value;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        }, opacity);
        const result = await read();
        await page.locator(HANDLE).evaluate(async (element) => {
          const node = element as HTMLElement;
          node.style.opacity = "";
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          node.style.transition = "";
        });
        return result;
      };
      const sampleCandidates = () =>
        Promise.all(candidates.map((x) => samplePixel(page, x, sampleY)));

      const backgrounds = await withInlineOpacity("0", sampleCandidates);
      const fullInk = await withInlineOpacity("1", sampleCandidates);
      // 静止（未 hover）：32% 的 muted 合成在画布上
      const resting = await sampleCandidates();

      const inkIndex = candidates.reduce(
        (best, _x, index) =>
          colorDeviation(fullInk[index]!, backgrounds[index]!) >
          colorDeviation(fullInk[best]!, backgrounds[best]!)
            ? index
            : best,
        0,
      );
      const background = backgrounds[inkIndex]!;
      const opaque = fullInk[inkIndex]!;
      const blended = resting[inkIndex]!;
      expect(colorDeviation(opaque, background)).toBeGreaterThan(30);

      // 合成比例必须真的是 0.32（逐通道、与覆盖度无关）
      for (let index = 0; index < 3; index += 1) {
        const inkDelta = (opaque[index] ?? 0) - (background[index] ?? 0);
        const restDelta = (blended[index] ?? 0) - (background[index] ?? 0);
        expect(
          Math.abs(restDelta - 0.32 * inkDelta),
          `静止合成比例 ch${index}`,
        ).toBeLessThanOrEqual(2);
      }

      // 静止墨迹用的是 --theme-muted（与完全不透明的那一帧同色）
      const tokens = await page.locator(HANDLE).evaluate((button) => {
        const probe = document.createElement("span");
        button.append(probe);
        const resolveToken = (name: string): number[] => {
          probe.style.color = `var(${name})`;
          const match = getComputedStyle(probe).color.match(/[\d.]+/gu) ?? [];
          return match.slice(0, 3).map(Number);
        };
        const muted = resolveToken("--theme-muted");
        const title = resolveToken("--theme-title");
        probe.remove();
        return { muted, title };
      });
      expect(tokens.muted).toHaveLength(3);
      expect(tokens.title).toHaveLength(3);
      expect(tokens.title).not.toEqual(tokens.muted);
      // 同一像素在 opacity 1 时就是 muted 本身（采样点落在实心区，覆盖度 100%）
      expectColorClose(opaque, tokens.muted, 2, "静止墨迹色");

      // hover：墨迹完全不透明且提亮到 --theme-title
      await hoverHotZone(page, 520);
      await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
        timeout: 1500,
      });
      await expect(page.locator(HANDLE)).toHaveCSS("opacity", "1");
      const hovered = await samplePixel(page, candidates[inkIndex]!, sampleY);
      expectColorClose(hovered, tokens.title, 3, "hover title");

      await mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: resolve(SCREENSHOT_DIR, `handle-pixel-760x520-${theme}.png`),
      });
    });
  }
});

test.describe("显现 / 消失时序与命中", () => {
  test("进入 120ms 前不出现，离开 240ms 后才消失", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);
    expect((await handleBox(page)).phase).toBe("hidden");

    await hoverHotZone(page);
    // 进入延迟 120ms：取 60ms 采样点（留一半余量，避免 CI 负载下定时器抖动误判）
    await page.waitForTimeout(60);
    expect((await handleBox(page)).phase).toBe("hidden");
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });

    // 指针移到正文里（离开触发区）
    await page.mouse.move(900, 400);
    // 离开延迟 240ms：取 150ms 采样点，仍应保持显现
    await page.waitForTimeout(150);
    expect((await handleBox(page)).phase).toBe("reveal");
    await expect(page.locator(HANDLE)).not.toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 1500,
    });
  });

  test("隐藏态不拦截指针；显现后可点击面积 32×96，顶栏 40px 内无命中", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);

    // 静止（宽窗）时把手 opacity 0，必须让指针穿透，不能挡住正文左缘
    const restingHit = await page.evaluate((selector) => {
      const handle = document.querySelector(selector)!;
      const rect = handle.getBoundingClientRect();
      const element = document.elementFromPoint(16, rect.y + rect.height / 2);
      return element === handle || Boolean(element?.closest(selector));
    }, HANDLE);
    expect(restingHit).toBe(false);

    await hoverHotZone(page);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });

    // 命中区 = 视觉盒宽 32（不再向右外扩）× 96（上下各外扩 18）
    const hit = await page.evaluate((selector) => {
      const handle = document.querySelector(selector)!;
      const rect = handle.getBoundingClientRect();
      const hits = (x: number, y: number) => {
        const element = document.elementFromPoint(x, y);
        return element === handle || Boolean(element?.closest(selector));
      };
      const centerY = rect.y + rect.height / 2;
      return {
        center: hits(16, centerY),
        leftEdge: hits(1, centerY),
        rightEdge: hits(32, centerY),
        beyondRight: hits(40, centerY),
        topExpand: hits(16, rect.y - 15),
        beyondTop: hits(16, rect.y - 25),
        bottomExpand: hits(16, rect.y + rect.height + 15),
        topBar: hits(16, 20),
      };
    }, HANDLE);

    expect(hit.center).toBe(true);
    expect(hit.leftEdge).toBe(true);
    expect(hit.rightEdge).toBe(true); // 宽度跟随视觉盒，刚好到 32.5
    expect(hit.beyondRight).toBe(false); // 不向右扩 8px 了
    expect(hit.topExpand).toBe(true); // 向上外扩 18px
    expect(hit.beyondTop).toBe(false);
    expect(hit.bottomExpand).toBe(true);
    expect(hit.topBar).toBe(false); // 顶栏拖拽区不被侵占
  });

  test("点击把手展开，焦点落在侧栏「文件」按钮，展开后把手卸载", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);

    await hoverHotZone(page);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });
    await page.locator(HANDLE).click();

    await expect(page.locator(HANDLE)).toHaveCount(0, { timeout: 1500 });
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator(COLLAPSE_BUTTON)).toBeVisible();
    // 焦点不能掉回 body：交给侧栏顶行的「文件」按钮。
    // 展开动画期间 aside 是 inert 的（inert 里的 focus() 会被浏览器吞掉），
    // 所以焦点在动画结束、解除 inert 之后才落地，这里轮询等待。
    await expect
      .poll(
        async () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null),
        { timeout: 3000 },
      )
      .toBe("文件");
    // 展开不飞回：没有 ghost
    await expect(page.locator(GHOST)).toHaveCount(0);
  });

  test("键盘可达：聚焦即显现，Enter 触发展开，焦点环内收可见", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);

    // 必须走键盘（Tab）聚焦：程序化 focus() 在鼠标交互之后不满足 :focus-visible
    const reached = await (async () => {
      for (let step = 0; step < 30; step += 1) {
        await page.keyboard.press("Tab");
        const isHandle = await page.evaluate(
          (selector) => document.activeElement === document.querySelector(selector),
          HANDLE,
        );
        if (isHandle) return true;
      }
      return false;
    })();
    expect(reached).toBe(true);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal");

    // 焦点环是把手内部的专用叠层（WKWebView 会把 button 自己的 outline 画在子层之下）：
    // 四边 2px、内收 2px、跟随 6px 同心圆角、不进 AX、不拦指针。
    await expect(page.locator(FOCUS_RING)).toHaveCount(1);
    const ring = await page.evaluate(
      ({ handleSelector, ringSelector }) => {
        const handle = document.querySelector(handleSelector)!;
        const ringElement = document.querySelector(ringSelector)!;
        const handleRect = handle.getBoundingClientRect();
        const ringRect = ringElement.getBoundingClientRect();
        const ringStyle = getComputedStyle(ringElement);
        // 用同名令牌渲染一次，拿到该主题下 --theme-primary 的实际 rgb
        const probe = document.createElement("div");
        probe.style.color = getComputedStyle(handle).getPropertyValue("--theme-primary").trim();
        document.body.append(probe);
        const expectedColor = getComputedStyle(probe).color;
        probe.remove();
        return {
          opacity: ringStyle.opacity,
          borderWidths: [
            ringStyle.borderTopWidth,
            ringStyle.borderRightWidth,
            ringStyle.borderBottomWidth,
            ringStyle.borderLeftWidth,
          ],
          borderRadius: ringStyle.borderRadius,
          borderColor: ringStyle.borderTopColor,
          expectedColor,
          pointerEvents: ringStyle.pointerEvents,
          ariaHidden: ringElement.getAttribute("aria-hidden"),
          buttonOutlineStyle: getComputedStyle(handle).outlineStyle,
          // 内收量：环的四条边相对把手各内缩多少（贴窗口左缘的左侧也要是 2）
          inset: {
            left: ringRect.left - handleRect.left,
            top: ringRect.top - handleRect.top,
            right: handleRect.right - ringRect.right,
            bottom: handleRect.bottom - ringRect.bottom,
          },
        };
      },
      { handleSelector: HANDLE, ringSelector: FOCUS_RING },
    );
    expect(ring.opacity).toBe("1");
    expect(ring.borderWidths).toEqual(["2px", "2px", "2px", "2px"]);
    expect(ring.borderColor).toBe(ring.expectedColor);
    expect(ring.pointerEvents).toBe("none");
    expect(ring.ariaHidden).toBe("true");
    // 2× 视觉盒的同心圆角：右侧 12px
    expect(ring.borderRadius).toBe("0px 12px 12px 0px");
    // button 自己不再画 outline，避免 WebKit 下双份环 / 被遮住的环
    expect(ring.buttonOutlineStyle).toBe("none");
    expect(ring.inset.left).toBeCloseTo(0, 1);
    expect(ring.inset.top).toBeCloseTo(0, 1);
    expect(ring.inset.right).toBeCloseTo(0, 1);
    expect(ring.inset.bottom).toBeCloseTo(0, 1);

    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, "focus-light.png") });
    await page.keyboard.press("Enter");
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false");
    // 展开后把手卸载，环不会残留；失焦（焦点已交给「文件」）后环的可见性不再由 group 触发
    await expect(page.locator(FOCUS_RING)).toHaveCount(0);
  });

  test("收起后经礼貌播报区播报", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await collapseSidebarViaButton(page);
    await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveText(
      "侧栏已收起，可从窗口左缘展开",
      { timeout: 3000 },
    );
  });

  test("重复收起会重新播报：live region 文本经历「文案 → 空 → 文案」", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    const live = page.locator('[role="status"][aria-live="polite"]');

    // 读屏靠「文本变了」触发：只有记下每次变化才能区分「真的重播」与「写回同一串被 bail out」。
    await page.evaluate(() => {
      const node = document.querySelector('[role="status"][aria-live="polite"]')!;
      const changes: string[] = [];
      (window as unknown as { __announcerChanges: string[] }).__announcerChanges = changes;
      new MutationObserver(() => changes.push(node.textContent ?? "")).observe(node, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });

    await collapseSidebarViaButton(page);
    await expect(live).toHaveText("侧栏已收起，可从窗口左缘展开", { timeout: 3000 });

    // 展开（左缘把手）→ 第二次收起：终值完全一样，只有中间那次清空能区分新旧实现
    await hoverHotZone(page);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });
    await page.locator(HANDLE).click();
    await expect(page.locator(COLLAPSE_BUTTON)).toBeVisible();
    await collapseSidebarViaButton(page);
    await expect(live).toHaveText("侧栏已收起，可从窗口左缘展开", { timeout: 3000 });

    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __announcerChanges?: string[] }).__announcerChanges ?? [],
        ),
      )
      .toEqual(["侧栏已收起，可从窗口左缘展开", "", "侧栏已收起，可从窗口左缘展开"]);
  });

  test("键盘在顶栏收起按钮上按 Enter：焦点交给编辑器，不摊回 body", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    // 必须有真编辑器可接焦点（欢迎页没有 CodeMirror）
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
    await expect(page.locator(".cm-editor")).toHaveCount(1);

    // 只走键盘：Tab 到收起按钮 → Enter
    const reachedWithTab = await (async () => {
      for (let step = 0; step < 30; step += 1) {
        await page.keyboard.press("Tab");
        if (await page.locator(COLLAPSE_BUTTON).evaluate((el) => el === document.activeElement)) {
          return true;
        }
      }
      return false;
    })();
    expect(reachedWithTab).toBe(true);

    await page.keyboard.press("Enter");
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true", { timeout: 2000 });
    // 按钮已随侧栏折叠卸载：焦点不能掉到 body
    await expect(page.locator(COLLAPSE_BUTTON)).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".cm-editor"))), {
        timeout: 3000,
      })
      .toBe(true);

    // Tab 不从页面开头重来：仍在编辑器内部
    await page.keyboard.press("Tab");
    const afterTab = await page.evaluate(() => ({
      inEditor: Boolean(document.activeElement?.closest(".cm-editor")),
      isBody: document.activeElement === document.body,
    }));
    expect(afterTab).toEqual({ inEditor: true, isBody: false });
  });
});

test.describe("顶行按钮家族", () => {
  test("四颗按钮同基线（中心差 ≤0.5px）、各按钮命中区未被裁、收起后顶栏不再渲染展开图标", async ({
    page,
  }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });

    const metrics = await page.evaluate((selector) => {
      const rects = [
        document.querySelector(selector)!,
        ...document.querySelectorAll('[data-testid="sidebar-top-tools"] button'),
      ].map((element) => element.getBoundingClientRect().toJSON());
      return {
        collapse: rects[0],
        siblings: rects.slice(1).map((rect) => ({
          width: rect.width,
          height: rect.height,
          centerY: rect.y + rect.height / 2,
        })),
      };
    }, COLLAPSE_BUTTON);

    expect(metrics.collapse.width).toBe(28);
    expect(metrics.collapse.height).toBe(28);

    // 收起按钮保留原 `ChevronLeft` 线性图标（14px、描边 1.5、填充 none），
    // 不再使用左缘箭头的填充路径（属主定稿：两边不是同笔形）
    const collapseIcon = await page.locator(`${COLLAPSE_BUTTON} svg`).evaluate((svg) => {
      const rect = svg.getBoundingClientRect();
      const style = getComputedStyle(svg);
      return {
        width: rect.width,
        height: rect.height,
        fill: style.fill,
        strokeWidth: style.strokeWidth,
        paths: svg.querySelectorAll("path").length,
      };
    });
    expect(collapseIcon.width).toBe(14);
    expect(collapseIcon.height).toBe(14);
    expect(collapseIcon.fill).toBe("none");
    expect(collapseIcon.strokeWidth).toBe("1.5px");
    expect(collapseIcon.paths).toBe(1);
    const collapseCenterY = metrics.collapse.y + metrics.collapse.height / 2;
    expect(metrics.siblings).toHaveLength(3);
    for (const sibling of metrics.siblings) {
      expect(sibling.width).toBe(26);
      expect(sibling.height).toBe(28);
      expect(Math.abs(sibling.centerY - collapseCenterY)).toBeLessThanOrEqual(0.5);
    }

    // 侧栏最小宽（220px）下四颗按钮不重叠、无横向滚动。
    // aside 的 width / flex-basis 在 260ms 里做过渡，改完变量要等它停稳再量。
    await page.evaluate(() => {
      document.querySelector("aside")!.style.setProperty("--app-sidebar-width", "220px");
    });
    await page.waitForTimeout(500);
    const narrowRow = await page.evaluate((selector) => {
      const aside = document.querySelector("aside")!;
      const bar = document.querySelector('[data-testid="sidebar-top-bar"]')!;
      const lastTool = [
        ...document.querySelectorAll('[data-testid="sidebar-top-tools"] button'),
      ].at(-1)!;
      return {
        asideRight: aside.getBoundingClientRect().right,
        asideWidth: aside.getBoundingClientRect().width,
        barWidth: bar.getBoundingClientRect().width,
        scrollWidth: bar.scrollWidth,
        clientWidth: bar.clientWidth,
        lastToolRight: lastTool.getBoundingClientRect().right,
        collapseLeft: document.querySelector(selector)!.getBoundingClientRect().left,
      };
    }, COLLAPSE_BUTTON);
    expect(narrowRow.asideWidth).toBe(220);
    // 无横向溢出。
    expect(narrowRow.scrollWidth).toBeLessThanOrEqual(narrowRow.clientWidth);
    // 侧栏内最后一颗工具按钮不出侧栏右缘，且与顶栏收起按钮不重叠
    expect(narrowRow.lastToolRight).toBeLessThanOrEqual(narrowRow.asideRight);
    expect(narrowRow.collapseLeft).toBeGreaterThanOrEqual(narrowRow.lastToolRight);

    // 折叠态：顶栏那颗不再渲染（折叠后鼠标入口只有左缘把手）
    await collapseSidebarViaButton(page);
    await expect(page.locator(COLLAPSE_BUTTON)).toHaveCount(0);
    await expect(page.locator(HANDLE)).toHaveCount(1);
  });
});

/**
 * 收起**不再播飞行动效**（DESIGN.md §5.2.1）：没有 ghost、没有弧线、没有起飞底色。
 *
 * 点「收起侧栏」后侧栏整块滑出 `280ms`，左缘把手在 t=0 就进入「提示」相位
 * （`opacity 0→1` 120ms 淡入，前 280ms 被滑出的侧栏遮住），停留首次 `2400ms` / 之后 `900ms`，
 * 再 `120ms` 淡回静止值。
 */
test.describe("收起：只有停留窗口，没有飞行", () => {
  test("把手在左缘淡入并停留：0/150/300/1000ms 恒为提示相位", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light", hintSeen: false });
    await collapseSidebarViaButton(page);

    // 飞行层已下线：从收起那一刻起就不存在任何 ghost
    expect(await page.locator(GHOST).count()).toBe(0);

    await mkdir(SCREENSHOT_DIR, { recursive: true });
    const startedAt = Date.now();
    for (const at of [0, 150, 300, 1000]) {
      await page.waitForTimeout(Math.max(0, at - (Date.now() - startedAt)));
      const box = await handleBox(page);
      expect({ at, phase: box.phase }).toEqual({ at, phase: "hint" });
      // 提示相位是「可见」的：首次 2400ms 里常显
      if (at >= 150) {
        expect({ at, visible: box.opacity > 0.9 }).toEqual({ at, visible: true });
      }
      // 全程没有 ghost
      expect(await page.locator(GHOST).count()).toBe(0);
      // 截图本身要 0.4–1.5s，而侧栏 280ms 就滑完了 —— 为了拿到真正的「t=at 那一帧」，
      // 先把 aside 的滑出动画冻结在 `at`（大于 280ms 时自然停在终态），
      // 并清掉挂起的定时器（面板编排器的兜底 settle 会把冻结中的 aside 直接落到终态）。
      await page.evaluate(
        ({ at: time }) => {
          const aside = document.querySelector("aside")!;
          for (const animation of aside.getAnimations()) {
            animation.pause();
            animation.currentTime = time;
          }
          for (let id = 1; id < 100_000; id += 1) {
            window.clearTimeout(id);
          }
        },
        { at },
      );
      await page.screenshot({
        path: resolve(SCREENSHOT_DIR, `collapse-hint-${at}ms.png`),
        clip: { x: 0, y: Math.max(0, Math.round(box.centerY) - 60), width: 120, height: 120 },
      });
    }

    // 停留（首次 2400ms）尚未结束
    await page.waitForTimeout(Math.max(0, 2200 - (Date.now() - startedAt)));
    expect((await handleBox(page)).phase).toBe("hint");
    expect(await page.locator(GHOST).count()).toBe(0);
  });

  test("停留结束后回到静止：3600ms 时宽窗 opacity 0", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light", hintSeen: false });
    await collapseSidebarViaButton(page);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hint", {
      timeout: 1500,
    });
    // 首次 2400ms + 120ms 淡出之后回到静止
    await page.waitForTimeout(3600);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 2000,
    });
    expect((await handleBox(page)).opacity).toBeCloseTo(0, 2);
    expect(await page.locator(GHOST).count()).toBe(0);
  });

  test("首次收起停留 2400ms 并写盘，之后每次 900ms", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light", hintSeen: false });
    await collapseSidebarViaButton(page);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hint", {
      timeout: 1500,
    });
    expect(await page.evaluate(() => localStorage.getItem("sidebarRevealHintSeen"))).toBe("1");

    // 首次停留 2400ms：1500ms 时仍应保持提示相位
    await page.waitForTimeout(1500);
    expect((await handleBox(page)).phase).toBe("hint");
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 3000,
    });

    // 再次收起：900ms 停留
    await page.keyboard.press("Meta+Shift+B");
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false", { timeout: 2000 });
    await page.keyboard.press("Meta+Shift+B");
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hint", {
      timeout: 1500,
    });
    await page.waitForTimeout(600);
    expect((await handleBox(page)).phase).toBe("hint");
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 2000,
    });
  });
});

test.describe("折叠 / 展开动效", () => {
  test("aside 不再过渡 width / flex-basis：折叠期间 width 恒定、transform 在变", async ({
    page,
  }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });

    const transitionProperty = await page
      .locator("aside")
      .evaluate((element) => getComputedStyle(element).transitionProperty);
    expect(transitionProperty).not.toContain("width");
    expect(transitionProperty).not.toContain("flex-basis");

    // 在同一个 evaluate 里点收起再逐帧采样：避免 CDP 往返把采样点推到动画结束之后
    const samples = await page.evaluate(async (contentSelector) => {
      const aside = document.querySelector("aside")!;
      const read = () => {
        const rect = aside.getBoundingClientRect();
        const content = document.querySelector<HTMLElement>(contentSelector);
        return {
          width: rect.width,
          transform: getComputedStyle(aside).transform,
          contentTransform: content ? getComputedStyle(content).transform : "none",
        };
      };
      const before = read();
      document.querySelector<HTMLElement>("[data-sidebar-collapse-button]")!.click();
      const frames: ReturnType<typeof read>[] = [];
      for (let index = 0; index < 10; index += 1) {
        await new Promise<void>((done) => requestAnimationFrame(() => done()));
        frames.push(read());
      }
      return { before, frames };
    }, FLIP_CONTENT);

    expect(samples.before.width).toBe(272);
    // 宽度整段不变（旧实现是每帧插值 → 正文逐帧重排）
    for (const frame of samples.frames) {
      expect(frame.width).toBe(272);
    }
    // transform 真的在变（至少 3 帧不同且都不是初始值）
    const moved = samples.frames.filter(
      (frame) =>
        !isIdentityTransform(frame.transform) && frame.transform !== samples.before.transform,
    );
    expect(moved.length).toBeGreaterThanOrEqual(3);
    expect(new Set(moved.map((frame) => frame.transform)).size).toBeGreaterThanOrEqual(2);
    // 主区内容列走 FLIP（transform 在变），而不是被 aside 挤压
    expect(samples.frames.some((frame) => !isIdentityTransform(frame.contentTransform))).toBe(true);

    // 动画结束后清干净：aside 回到文档流、内容列不留内联 transform / will-change
    await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle", {
      timeout: 2000,
    });
    const leftovers = await page.evaluate((contentSelector) => {
      const aside = document.querySelector("aside")!;
      const content = document.querySelector<HTMLElement>(contentSelector);
      return {
        asideStyle: aside.getAttribute("style") ?? "",
        asideWidth: aside.getBoundingClientRect().width,
        contentTransform: content?.style.transform ?? "",
        contentWillChange: content?.style.willChange ?? "",
        parentPadding: (aside.parentElement as HTMLElement).style.paddingLeft,
      };
    }, FLIP_CONTENT);
    expect(leftovers.asideStyle).not.toContain("position");
    expect(leftovers.asideStyle).not.toContain("transform");
    expect(leftovers.asideStyle).not.toContain("will-change");
    expect(leftovers.contentTransform).toBe("");
    expect(leftovers.contentWillChange).toBe("");
    expect(leftovers.parentPadding).toBe("");
    // 终态：aside 回到 0 宽（折叠态），主区铺满
    expect(leftovers.asideWidth).toBe(0);
  });

  test("折叠动画期间指针进入左缘：把手直接可见，移出后才消失", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await collapseSidebarViaButton(page);

    // 动画仍在跑（< 280ms）：指针移到左缘正中。此处**不能**先等动画结束 ——
    // 旧实现要求「移出再移入」才会补发 pointerenter，这一句就是那条 bug 的回归断言。
    await dispatchPointer(page, 16, 400);
    // 收起瞬间就已进入「提示」相位（hold 立即生效），所以这里可能已经是 hint；
    // 关键断言是「可见」而不是「必须先 hidden 再等 hover」
    await expect(page.locator(HANDLE)).toHaveCSS("opacity", "1", { timeout: 2000 });
    expect((await handleBox(page)).phase).not.toBe("hidden");

    // 移出热区：240ms 延迟 + 120ms 淡出后回到静止
    await dispatchPointer(page, 900, 300);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 3000,
    });
  });

  test("折叠前指针就停在左缘：折叠完成后箭头可见（不补发 pointerenter）", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    // 指针先停在「未来热区」的位置，之后全程不动（用快捷键收起，避免点击移动指针）
    await page.mouse.move(16, 400);
    await page.waitForTimeout(60);
    await page.keyboard.press("Meta+Shift+B");

    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true", { timeout: 2000 });
    // 收起后把手必须已经可见：元素在静止指针下新出现，浏览器不会补发 enter
    await expect(page.locator(HANDLE)).toHaveCSS("opacity", "1", { timeout: 2000 });
  });

  test("侧栏滑出中点击把手：反向展开、无残留", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await collapseSidebarViaButton(page);

    // 收起动画还在跑（280ms）：真实指针点击左缘中线（落在 32×96 的把手命中区里）
    await page.mouse.move(16, 400);
    await page.mouse.down();
    await page.mouse.up();

    // 反向展开：aside 解除折叠
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false", { timeout: 2000 });
    await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle", {
      timeout: 3000,
    });

    const leftovers = await page.evaluate((contentSelector) => {
      const aside = document.querySelector("aside")!;
      const content = document.querySelector<HTMLElement>(contentSelector);
      const title = document.querySelector<HTMLElement>("[data-sidebar-flip-title]");
      return {
        asideStyle: aside.getAttribute("style") ?? "",
        asideWidth: aside.getBoundingClientRect().width,
        contentTransform: content?.style.transform ?? "",
        contentWillChange: content?.style.willChange ?? "",
        titleTransform: title?.style.transform ?? "",
        parentPadding: (aside.parentElement as HTMLElement).style.paddingLeft,
        flipAnimations: document.getAnimations().filter((animation) => {
          const element = (animation as Animation & { effect?: KeyframeEffect }).effect?.target;
          return (
            element instanceof Element &&
            (element.matches("[data-sidebar-surface]") ||
              element.matches(contentSelector) ||
              element.matches("[data-sidebar-flip-title]"))
          );
        }).length,
      };
    }, FLIP_CONTENT);

    expect(leftovers.asideStyle).not.toContain("position");
    expect(leftovers.asideStyle).not.toContain("will-change");
    expect(leftovers.contentTransform).toBe("");
    expect(leftovers.titleTransform).toBe("");
    expect(leftovers.contentWillChange).toBe("");
    expect(leftovers.parentPadding).toBe("");
    expect(leftovers.flipAnimations).toBe(0);
    // 回到展开终态：宽度就是声明宽度，主区让出侧栏的槽
    expect(leftovers.asideWidth).toBe(272);
  });

  test("reduced-motion：无位移、无 ghost，aside 只做 opacity 淡化", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light", reducedMotion: true });

    const samples = await page.evaluate(async () => {
      const aside = document.querySelector("aside")!;
      const read = () => {
        const style = getComputedStyle(aside);
        return {
          width: aside.getBoundingClientRect().width,
          transform: style.transform,
          opacity: Number(style.opacity),
        };
      };
      const before = read();
      document.querySelector<HTMLElement>("[data-sidebar-collapse-button]")!.click();
      const frames: ReturnType<typeof read>[] = [];
      for (let index = 0; index < 8; index += 1) {
        await new Promise<void>((done) => requestAnimationFrame(() => done()));
        frames.push(read());
      }
      return { before, frames };
    });

    // 不位移：整段 transform 都是 none / 单位矩阵
    expect(samples.frames.every((frame) => isIdentityTransform(frame.transform))).toBe(true);
    // 不重排：aside 仍是覆盖层，宽度不参与插值
    expect(samples.frames.every((frame) => frame.width === samples.before.width)).toBe(true);
    // 只有 opacity 在变
    expect(samples.frames.some((frame) => frame.opacity < 1)).toBe(true);
    await expect(page.locator(GHOST)).toHaveCount(0);
  });

  test("从折叠态打开文件夹：走唯一入口，aside 有真展开运动而不是瞬间跳开", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);

    // 记录 `data-panel-motion` 的每一次变化：绕过 `setSidebarVisible` 直接写 store 时，
    // 属性会从 idle 直接回到 idle（全程没有运动请求，侧栏瞬间跳开）。
    const collapsedWidth = await page.evaluate(() => {
      const aside = document.querySelector("aside")!;
      const history: string[] = [];
      const record = () => history.push(aside.getAttribute("data-panel-motion") ?? "");
      (window as unknown as { __panelMotionHistory: string[] }).__panelMotionHistory = history;
      new MutationObserver(record).observe(aside, {
        attributes: true,
        attributeFilter: ["data-panel-motion"],
      });
      record();
      return aside.getBoundingClientRect().width;
    });
    // 先确认起始确实是折叠态：接下来的宽度变化不是「本来就开着」
    expect(collapsedWidth).toBe(0);

    await page.evaluate(async () => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles({ "/fixtures/notes/a.md": "# A\n" });
      await editor.openFolder();
    });

    await expect(page.locator('[data-file-tree-node="/fixtures"]')).toBeVisible();
    await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle", {
      timeout: 3000,
    });

    const after = await page.evaluate(() => {
      const aside = document.querySelector("aside")!;
      return {
        history: (window as unknown as { __panelMotionHistory: string[] }).__panelMotionHistory,
        width: aside.getBoundingClientRect().width,
      };
    });

    // 从 idle 经过 animating 再回 idle：这就是 260ms 展开编排的存在证据
    expect(after.history).toContain("animating");
    expect(after.history.filter((entry) => entry === "idle").length).toBeGreaterThanOrEqual(2);
    expect(after.history.at(-1)).toBe("idle");
    // 终态回到声明宽度
    expect(after.width).toBe(272);
  });
});

/**
 * 感应热区不参与命中（`pointer-events: none`）。
 *
 * 热区是一条 `32 × min(240px, 50%)` 的透明层：它只需要「指针在不在这里」这个几何事实，
 * 一旦接收指针事件，正文最左侧 32px 的点击 / 选词就会被整条吞掉（静息态它没有任何处理函数，
 * 用户只会觉得「点了没反应」）。这组用例锁住四条。
 */
test.describe("热区不参与命中", () => {
  test("折叠后静止：左缘没有任何透明层拦截，点击落到正文并放下光标", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    // 打开一篇真实文档：要验证点击能落到 CodeMirror 上（而不是欢迎页容器）
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    await settleCollapsedHandle(page);

    const probeY = hotZoneY(720);
    const hit = await page.evaluate(
      ({ y }) => {
        const element = document.elementFromPoint(16, y);
        return {
          inReveal: Boolean(element?.closest('[data-testid="collapsed-sidebar-reveal"]')),
          testId: element?.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
          inEditor: Boolean(element?.closest(".cm-editor")),
        };
      },
      { y: probeY },
    );
    // 热区中线就是采样点：它必须完全不在命中链上
    expect(hit.inReveal).toBe(false);
    expect(hit.testId).not.toBe("sidebar-reveal-trigger");
    expect(hit.testId).not.toBe("sidebar-reveal-handle");
    expect(hit.inEditor).toBe(true);

    // 真指针点一下左缘：光标进正文，侧栏保持折叠
    await page.mouse.move(16, probeY);
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".cm-editor"))), {
        timeout: 2000,
      })
      .toBe(true);
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true");
    // 点击后指针仍停在热区内；静置满 120ms 会按契约显现把手（CI 慢动作下 mouse.down/up 可能跨过该窗口）。
    // 先把指针移出热区，再断言点击没有把把手锁在显现态，且离开延迟后回到静止态。
    await page.mouse.move(900, 300);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 3000,
    });
  });

  test("折叠后静止：指针移进左缘，120ms 意图延迟后箭头仍正常显现（不靠 pointerenter）", async ({
    page,
  }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await settleCollapsedHandle(page);
    expect((await handleBox(page)).phase).toBe("hidden");

    // 热区收不到任何指针事件，显现完全靠 window 级坐标追踪 + 矩形命中
    await hoverHotZone(page);
    await page.waitForTimeout(60);
    expect((await handleBox(page)).phase).toBe("hidden");
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 1500,
    });
    await expect(page.locator(HANDLE)).toHaveCSS("opacity", "1");

    // 移出热区后按 240ms 延迟回到静止
    await page.mouse.move(900, 300);
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 3000,
    });
  });

  test("折叠动画中点击热区（把手命中区之外）仍能反向展开", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    await collapseSidebarViaButton(page);

    // 热区上部：在 32×96 的把手命中区之外，过去由 trigger 的 onClick 接住，
    // 现在必须由 window 级 pointerdown + 热区矩形命中接住。
    const y = hotZoneY(720, 0.12);
    expect(y).toBeLessThan(hotZoneY(720) - HANDLE_HEIGHT / 2 - REVEAL_HIT_INSET_Y);

    await page.mouse.move(16, y);
    await page.mouse.down();
    await page.mouse.up();

    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false", { timeout: 2000 });
    await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle", {
      timeout: 3000,
    });
  });

  test("收起快捷键后无需等待视觉把手即可点击左缘打断", async ({ page }) => {
    const x = 16;
    const y = Math.round(hotZoneY(720, 0.12));
    await page.addInitScript(
      ({ probeX, probeY }) => {
        window.addEventListener(
          "pointerdown",
          (event) => {
            if (event.clientX !== probeX || event.clientY !== probeY || !event.isTrusted) return;
            // Keep the event's result even when the sidebar reverses before the next screenshot.
            window.setTimeout(() => {
              document.documentElement.dataset.sidebarEarlyPointer = String(event.defaultPrevented);
            }, 0);
          },
          { capture: true },
        );
      },
      { probeX: x, probeY: y },
    );
    await openApp(page, { width: 1280, height: 720, theme: "dark" });
    const aside = page.locator("aside");
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator(HANDLE)).toHaveCount(0);
    await expect(page.locator(TRIGGER)).toHaveCSS("pointer-events", "none");
    await page.mouse.move(x, y);
    await page.keyboard.press("Meta+Shift+B");
    await page.mouse.down();
    await page.mouse.up();

    await expect(page.locator("html")).toHaveAttribute("data-sidebar-early-pointer", "true");
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await expect(aside).toHaveAttribute("data-panel-motion", "idle");
    await expect(page.locator(HANDLE)).toHaveCount(0);
  });

  test("窄窗 <960px：常驻 0.32 的把手仍然可点击展开", async ({ page }) => {
    await openApp(page, { width: 760, height: 520, theme: "light" });
    await settleCollapsedHandle(page);

    // 窄窗静止态把手是常驻 0.32 的可见控件：pointer-events 必须仍然是 auto
    const resting = await page.locator(HANDLE).evaluate((element) => ({
      pointerEvents: getComputedStyle(element).pointerEvents,
      opacity: Number(getComputedStyle(element).opacity),
      centerY: element.getBoundingClientRect().y + element.getBoundingClientRect().height / 2,
    }));
    expect(resting.pointerEvents).toBe("auto");
    expect(resting.opacity).toBeCloseTo(0.32, 2);

    await page.locator(HANDLE).click();
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false", { timeout: 2000 });
    await expect(page.locator(HANDLE)).toHaveCount(0, { timeout: 2000 });
  });
});

/**
 * 焦点去向（§9）：任何「切换后卸载、可能正持焦」的控件都不能把焦点丢给 body。
 *
 * 判定只认 `data-sidebar-focus-vacates`（见 `sidebar-focus.ts`），所以这两条覆盖的是
 * 顶栏收起按钮与窄窗抽屉遮罩两条完全不同的入口。
 */
test.describe("焦点去向", () => {
  test("窄窗抽屉：点遮罩关闭后焦点回到左缘把手，不留在 body", async ({ page }) => {
    await openApp(page, { width: 760, height: 520, theme: "light" });
    await settleCollapsedHandle(page);

    // 展开抽屉：窄窗静止态的把手是常驻 0.32 的可见控件
    await page.locator(HANDLE).click();
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "false", { timeout: 2000 });
    await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle", {
      timeout: 3000,
    });

    const overlay = page.locator('button[aria-label="关闭侧栏"]');
    await expect(overlay).toHaveCount(1);
    // 点 aside 右侧的遮罩区（x 远大于 272px 的抽屉宽度）
    await page.mouse.click(600, 300);
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true", { timeout: 2000 });

    // 没有编辑器（欢迎页）→ 焦点回落到刚挂载的左缘把手
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")), {
        timeout: 3000,
      })
      .toBe("sidebar-reveal-handle");
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    // 鼠标收起不能把箭头钉在显现态：提示窗口结束后回到静止值（窄窗 0.32 常驻）
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "hidden", {
      timeout: 4000,
    });
  });

  test("欢迎页（无编辑器）键盘在顶栏收起按钮上按 Enter：焦点落在左缘把手", async ({ page }) => {
    await openApp(page, { width: 1280, height: 720, theme: "light" });
    // 欢迎页没有 CodeMirror：`focusEditor` 无处可交，只能回落到把手
    await expect(page.locator(".cm-editor")).toHaveCount(0);

    const reachedWithTab = await (async () => {
      for (let step = 0; step < 40; step += 1) {
        await page.keyboard.press("Tab");
        if (await page.locator(COLLAPSE_BUTTON).evaluate((el) => el === document.activeElement)) {
          return true;
        }
      }
      return false;
    })();
    expect(reachedWithTab).toBe(true);

    await page.keyboard.press("Enter");
    await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true", { timeout: 2000 });
    await expect(page.locator(COLLAPSE_BUTTON)).toHaveCount(0);

    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")), {
        timeout: 3000,
      })
      .toBe("sidebar-reveal-handle");
    // 键盘用户能看见焦点环落在把手上，而不是「焦点消失了」
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    // 键盘焦点（`:focus-visible`）→ 箭头必须显现，而不是「聚焦了却看不见焦点在哪」
    await expect(page.locator(HANDLE)).toHaveAttribute("data-reveal-phase", "reveal", {
      timeout: 3000,
    });
  });
});
