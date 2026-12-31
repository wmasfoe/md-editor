/**
 * @file browser-metrics.mjs
 * @description 生产构建在真实 Chromium 中的冷启动、请求去重与真实输入测量。
 *
 * 测量口径：
 * - 冷启动到可编辑：从导航开始（页面 `performance.now()` 原点）到
 *   `.cm-content[contenteditable="true"]` 出现的时间；探针通过 MutationObserver
 *   在页面内第一时间标记，不依赖 Playwright 轮询间隔。
 * - 请求：同时记录 Playwright 网络事件（实际请求次数，含重复 URL）与页面
 *   Resource Timing（传输/解码字节）；「去重请求」按完整 URL 去重。
 * - 真实输入：使用真实键盘事件（可打印 ASCII 走 `keyboard.type`，CJK/emoji 走
 *   `keyboard.insertText` 模拟 IME 提交），记录 input 事件时间戳到下一个
 *   requestAnimationFrame 的延迟（eventToFrameMs）以及同步处理耗时（handlerMs）。
 * - 慢帧：输入窗口内相邻 rAF 回调间隔 > 50ms 的帧数量；另记录 longtask 数量。
 * - 条件：cold（全新浏览器上下文）/ warm（同上下文热缓存重载）/ 网络延迟注入
 *   （CDP Network.emulateNetworkConditions）用于启动；warm / cold（就绪即输入）/
 *   cpu4x（CDP 4x CPU 降速模拟慢设备，即交互侧延迟注入）用于输入。
 * - 不设置任何硬阈值，只输出机器可读数值。
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { median, round, summarizeDurations, summarizeFrameIntervals } from "./stats.mjs";
import { INPUT_CHARACTERS } from "./fixtures.mjs";
import { detectBasePathFromReferences, parseHtmlReferences } from "./dist-metrics.mjs";
import { installPerfProbe } from "./browser-probe.mjs";

const VIEWPORT = { width: 1280, height: 720 };
const EDITABLE_SELECTOR = ".cm-content[contenteditable='true']";

/** 从 apps/web 解析 Playwright（仓库并未在根 package.json 直接声明它）。 */
export async function loadPlaywrightChromium(repoRoot) {
  const requireFromWeb = createRequire(resolve(repoRoot, "apps/web/package.json"));
  const entry = requireFromWeb.resolve("@playwright/test");
  const loaded = await import(pathToFileURL(entry).href);
  const chromium =
    loaded.chromium ?? loaded.default?.chromium ?? loaded["module.exports"]?.chromium;
  if (!chromium) {
    throw new Error("无法从 @playwright/test 加载 chromium");
  }
  return chromium;
}

function nonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 将 Playwright 请求事件与 Resource Timing 汇总为去重统计。 */
export function computeRequestStats(records, resourceEntries = []) {
  const httpRecords = records.filter(
    (record) => typeof record.url === "string" && /^https?:\/\//u.test(record.url),
  );
  const byUrl = new Map();
  const byResourceType = new Map();
  let responseBodyBytes = 0;
  let requestBodyBytes = 0;
  let responseHeadersBytes = 0;
  let requestHeadersBytes = 0;

  for (const record of httpRecords) {
    const type = record.resourceType ?? "other";
    if (!byResourceType.has(type)) {
      byResourceType.set(type, {
        totalRequests: 0,
        uniqueUrls: new Set(),
        responseBodyBytes: 0,
      });
    }
    const typeStats = byResourceType.get(type);
    typeStats.totalRequests += 1;
    typeStats.uniqueUrls.add(record.url);
    const responseBodySize = nonNegativeNumber(record.sizes?.responseBodySize);
    typeStats.responseBodyBytes += responseBodySize;

    const existing = byUrl.get(record.url);
    if (existing) {
      existing.count += 1;
      if (record.resourceType) existing.resourceTypes.add(record.resourceType);
      if (record.status !== null && record.status !== undefined)
        existing.statuses.add(record.status);
    } else {
      byUrl.set(record.url, {
        url: record.url,
        count: 1,
        resourceTypes: new Set(record.resourceType ? [record.resourceType] : []),
        statuses: new Set(
          record.status === null || record.status === undefined ? [] : [record.status],
        ),
      });
    }
    const sizes = record.sizes;
    // 缓存命中或失败响应在 CDP 里可能返回负数/未知大小；测量口径按 0 计，
    // 避免出现负的字节数。
    responseBodyBytes += responseBodySize;
    requestBodyBytes += nonNegativeNumber(sizes?.requestBodySize);
    responseHeadersBytes += nonNegativeNumber(sizes?.responseHeadersSize);
    requestHeadersBytes += nonNegativeNumber(sizes?.requestHeadersSize);
  }

  const duplicateUrls = [...byUrl.values()]
    .filter((entry) => entry.count > 1)
    .map((entry) => ({
      url: entry.url,
      count: entry.count,
      resourceTypes: [...entry.resourceTypes].toSorted(),
      statuses: [...entry.statuses].toSorted((a, b) => a - b),
    }))
    .toSorted((left, right) => right.count - left.count || left.url.localeCompare(right.url));

  const resourceTypeSummary = {};
  for (const [type, stats] of [...byResourceType.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    resourceTypeSummary[type] = {
      totalRequests: stats.totalRequests,
      uniqueUrls: stats.uniqueUrls.size,
      responseBodyBytes: stats.responseBodyBytes,
    };
  }

  const resourceTimingByUrl = new Map();
  for (const entry of resourceEntries) {
    if (typeof entry.name !== "string" || !/^https?:\/\//u.test(entry.name)) continue;
    const previous = resourceTimingByUrl.get(entry.name);
    if (!previous) {
      resourceTimingByUrl.set(entry.name, {
        name: entry.name,
        initiatorType: entry.initiatorType ?? "other",
        transferSize: entry.transferSize ?? 0,
        encodedBodySize: entry.encodedBodySize ?? 0,
        decodedBodySize: entry.decodedBodySize ?? 0,
      });
    } else {
      // 同一 URL 出现多条 entry（例如重定向链）时取非零的最大值，避免重复计量。
      previous.transferSize = Math.max(previous.transferSize, entry.transferSize ?? 0);
      previous.encodedBodySize = Math.max(previous.encodedBodySize, entry.encodedBodySize ?? 0);
      previous.decodedBodySize = Math.max(previous.decodedBodySize, entry.decodedBodySize ?? 0);
    }
  }
  const resourceEntriesUnique = [...resourceTimingByUrl.values()];
  const byInitiator = new Map();
  for (const entry of resourceEntriesUnique) {
    if (!byInitiator.has(entry.initiatorType)) {
      byInitiator.set(entry.initiatorType, {
        entries: 0,
        transferBytes: 0,
        encodedBodyBytes: 0,
        decodedBodyBytes: 0,
      });
    }
    const stats = byInitiator.get(entry.initiatorType);
    stats.entries += 1;
    stats.transferBytes += entry.transferSize;
    stats.encodedBodyBytes += entry.encodedBodySize;
    stats.decodedBodyBytes += entry.decodedBodySize;
  }

  return {
    totalRequests: httpRecords.length,
    uniqueRequests: byUrl.size,
    duplicateRequests: httpRecords.length - byUrl.size,
    duplicateUrls,
    byResourceType: resourceTypeSummary,
    network: {
      responseBodyBytes,
      requestBodyBytes,
      responseHeadersBytes,
      requestHeadersBytes,
    },
    resourceTiming: {
      rawEntries: resourceEntries.length,
      uniqueEntries: resourceEntriesUnique.length,
      transferBytes: resourceEntriesUnique.reduce((sum, entry) => sum + entry.transferSize, 0),
      encodedBodyBytes: resourceEntriesUnique.reduce(
        (sum, entry) => sum + entry.encodedBodySize,
        0,
      ),
      decodedBodyBytes: resourceEntriesUnique.reduce(
        (sum, entry) => sum + entry.decodedBodySize,
        0,
      ),
      byInitiatorType: Object.fromEntries(
        [...byInitiator.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
      ),
    },
    uniqueUrls: [...byUrl.keys()].toSorted(),
  };
}

/** 启动条件解析。 */
export function parseStartupCondition(name, latencyMs) {
  switch (name) {
    case "cold":
      return { name, warm: false, latencyMs: 0 };
    case "warm":
      return { name, warm: true, latencyMs: 0 };
    case "cold-latency":
      return { name, warm: false, latencyMs };
    case "warm-latency":
      return { name, warm: true, latencyMs };
    default:
      throw new Error(`未知启动条件：${name}（可选：cold,warm,cold-latency,warm-latency）`);
  }
}

/** 交互条件解析。 */
export function parseInteractionCondition(name, options) {
  switch (name) {
    case "warm":
      return {
        name,
        kind: "settled",
        settleMs: options.settleMs,
        cpuThrottleRate: 1,
        positions: ["start", "middle", "end"],
      };
    case "cold":
      return {
        name,
        kind: "first-input-after-ready",
        settleMs: 0,
        cpuThrottleRate: 1,
        positions: ["start"],
      };
    case "cpu4x":
      return {
        name,
        kind: "cpu-throttled",
        settleMs: options.settleMs,
        cpuThrottleRate: options.cpuThrottle,
        positions: ["start", "middle", "end"],
      };
    default:
      throw new Error(`未知交互条件：${name}（可选：warm,cold,cpu4x）`);
  }
}

function seriesSummary(values) {
  const filtered = values.filter((value) => Number.isFinite(value));
  if (filtered.length === 0) return { median: null, min: null, max: null };
  return {
    median: round(median(filtered), 3),
    min: round(Math.min(...filtered), 3),
    max: round(Math.max(...filtered), 3),
  };
}

function summarizeStartupSamples(samples) {
  return {
    editableAtMs: summarizeDurations(
      samples.map((sample) => sample.editableAtMs),
      2,
    ),
    totalRequests: seriesSummary(samples.map((sample) => sample.requests.totalRequests)),
    uniqueRequests: seriesSummary(samples.map((sample) => sample.requests.uniqueRequests)),
    duplicateRequests: seriesSummary(samples.map((sample) => sample.requests.duplicateRequests)),
    responseBodyBytes: seriesSummary(
      samples.map((sample) => sample.requests.network.responseBodyBytes),
    ),
    uniqueTransferBytes: seriesSummary(
      samples.map((sample) => sample.requests.resourceTiming.transferBytes),
    ),
    uniqueDecodedBytes: seriesSummary(
      samples.map((sample) => sample.requests.resourceTiming.decodedBodyBytes),
    ),
  };
}

async function applyNetworkLatency(context, page, latencyMs) {
  if (!latencyMs || latencyMs <= 0) return null;
  const session = await context.newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: latencyMs,
    downloadThroughput: -1,
    uploadThroughput: -1,
    connectionType: "wifi",
  });
  return session;
}

async function waitForEditable(page, timeout = 60_000) {
  await page.waitForFunction(() => typeof window.__PERF_PROBE__?.editableAt === "number", null, {
    timeout,
  });
}

async function waitForWarmup(page) {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(300);
}

/** 采集一次启动样本（已创建 page，尚未导航）。 */
async function measureStartupPage(page, url) {
  const records = [];
  const recordByRequest = new Map();
  const pendingSizes = [];
  const pageErrors = [];

  page.on("request", (request) => {
    const record = {
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      status: null,
      sizes: null,
      failed: false,
      failure: null,
    };
    recordByRequest.set(request, record);
    records.push(record);
  });
  page.on("response", (response) => {
    const request = response.request();
    const record = recordByRequest.get(request);
    if (record) record.status = response.status();
    pendingSizes.push(
      request
        .sizes()
        .then((sizes) => {
          if (record) record.sizes = sizes;
        })
        .catch(() => {}),
    );
  });
  page.on("requestfailed", (request) => {
    const record = recordByRequest.get(request);
    if (record) {
      record.failed = true;
      record.failure = request.failure()?.errorText ?? null;
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(String(error));
  });

  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await waitForEditable(page);
  await waitForWarmup(page);

  const inPage = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const paints = performance.getEntriesByType("paint");
    const resources = performance.getEntriesByType("resource").map((entry) => ({
      name: entry.name,
      initiatorType: entry.initiatorType,
      duration: entry.duration,
      startTime: entry.startTime,
      responseEnd: entry.responseEnd,
      transferSize: entry.transferSize,
      encodedBodySize: entry.encodedBodySize,
      decodedBodySize: entry.decodedBodySize,
    }));
    return {
      editableAtMs: window.__PERF_PROBE__?.editableAt ?? null,
      editableSnapshot: window.__PERF_PROBE__?.editableSnapshot ?? null,
      navigation: nav
        ? {
            responseStartMs: nav.responseStart,
            responseEndMs: nav.responseEnd,
            domInteractiveMs: nav.domInteractive,
            domContentLoadedMs: nav.domContentLoadedEventEnd,
            loadEventEndMs: nav.loadEventEnd,
            durationMs: nav.duration,
          }
        : null,
      paints: Object.fromEntries(paints.map((entry) => [entry.name, entry.startTime])),
      resources,
    };
  });
  await Promise.all(pendingSizes);

  if (inPage.editableAtMs === null || inPage.editableAtMs === undefined) {
    throw new Error("启动测量未捕获到编辑器可编辑时间点");
  }
  const { resources, editableAtMs, ...rest } = inPage;
  return {
    editableAtMs: round(editableAtMs, 2),
    ...rest,
    requests: computeRequestStats(records, resources),
    pageErrors: pageErrors.slice(),
  };
}

/** 启动测量：cold / warm / cold-latency / warm-latency。 */
export async function measureStartup({ browser, url, options }) {
  const conditions = {};
  for (const conditionName of options.startupConditionList) {
    const condition = parseStartupCondition(conditionName, options.latencyMs);
    const samples = [];
    if (condition.warm) {
      const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
      await context.addInitScript(installPerfProbe);
      try {
        const warmupPage = await context.newPage();
        await applyNetworkLatency(context, warmupPage, condition.latencyMs);
        await warmupPage.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await waitForEditable(warmupPage);
        await waitForWarmup(warmupPage);
        await warmupPage.close();
        for (let index = 0; index < options.startupSamples; index += 1) {
          const page = await context.newPage();
          await applyNetworkLatency(context, page, condition.latencyMs);
          try {
            samples.push(await measureStartupPage(page, url));
          } finally {
            await page.close();
          }
        }
      } finally {
        await context.close();
      }
    } else {
      for (let index = 0; index < options.startupSamples; index += 1) {
        const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
        await context.addInitScript(installPerfProbe);
        try {
          const page = await context.newPage();
          await applyNetworkLatency(context, page, condition.latencyMs);
          samples.push(await measureStartupPage(page, url));
        } finally {
          await context.close();
        }
      }
    }
    conditions[conditionName] = {
      name: conditionName,
      cache: condition.warm ? "warm" : "cold",
      latencyMs: condition.latencyMs,
      latencyInjected: condition.latencyMs > 0,
      samples,
      summary: summarizeStartupSamples(samples),
    };
  }
  return { conditions };
}

function buildInputSequence(count) {
  return Array.from(
    { length: count },
    (_, index) => INPUT_CHARACTERS[index % INPUT_CHARACTERS.length],
  );
}

async function clickVisibleMiddleLine(page) {
  const point = await page.evaluate(() => {
    const editorRect = document.querySelector(".cm-editor")?.getBoundingClientRect();
    const top = editorRect ? Math.max(0, editorRect.top) : 0;
    const bottom = editorRect
      ? Math.min(window.innerHeight, editorRect.bottom)
      : window.innerHeight;
    // 排除文末虚拟空行，避免短文在编辑器中心找不到内容行时点到文档末尾。
    const lines = [...document.querySelectorAll(".cm-content .cm-line")]
      .filter((element) => !element.classList.contains("cm-virtual-trailing-line"))
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(
        ({ rect }) => rect.width > 0 && rect.height > 0 && rect.bottom > top && rect.top < bottom,
      )
      .toSorted((left, right) => left.rect.top - right.rect.top);
    // 优先点在可见的非空内容行中间，避免落到空行上变成新建段落。
    const contentLines = lines.filter(
      ({ element }) => (element.textContent ?? "").trim().length > 0,
    );
    const candidateLines = contentLines.length > 0 ? contentLines : lines;
    if (candidateLines.length === 0) return null;
    const chosen = candidateLines[Math.floor(candidateLines.length / 2)];
    const rect = chosen.rect;
    return {
      x: rect.left + Math.min(rect.width - 4, Math.max(12, rect.width * 0.25)),
      y: rect.top + rect.height / 2,
      expectedLineText: (chosen.element.textContent ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 120),
    };
  });
  if (!point) throw new Error("找不到可点击的中间行");
  await page.mouse.click(point.x, point.y);
  return point.expectedLineText;
}

async function positionCaret(page, position, modKey) {
  const content = page.locator(".cm-content");
  await content.waitFor({ state: "visible", timeout: 30_000 });
  let expectedMiddleLineText = null;
  if (position === "start") {
    await content.focus();
    await page.keyboard.press(`${modKey}+Home`);
    // 停在首行行尾（首个块的内容内），避免在文档 offset 0 插入字符把标题标记变成普通段落。
    await page.keyboard.press("End");
  } else if (position === "end") {
    await content.focus();
    await page.keyboard.press(`${modKey}+End`);
  } else if (position === "middle") {
    await page.locator(".cm-scroller").evaluate((element) => {
      const max = Math.max(0, element.scrollHeight - element.clientHeight);
      element.scrollTop = max * 0.5;
      element.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(300);
    expectedMiddleLineText = await clickVisibleMiddleLine(page);
  } else {
    throw new Error(`未知输入位置：${position}`);
  }
  await page.waitForTimeout(80);
  return { expectedMiddleLineText };
}

async function readSelectionEvidence(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    let node = selection?.anchorNode ?? null;
    if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    const line = node?.closest?.(".cm-line") ?? null;
    const previousLine = line?.previousElementSibling?.classList?.contains("cm-line")
      ? line.previousElementSibling
      : null;
    const scroller = document.querySelector(".cm-scroller");
    return {
      selectedLineText: (line?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
      selectedLineClass: line?.className ?? null,
      previousLineText:
        (previousLine?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120) || null,
      selectionCollapsed: selection?.isCollapsed ?? null,
      scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
      scrollHeight: scroller ? scroller.scrollHeight : null,
      activeElementTag: document.activeElement?.tagName ?? null,
      activeElementClass: document.activeElement?.className ?? null,
    };
  });
}

async function measureInputAtPosition(page, position, chars, { skipPositioning = false, modKey }) {
  let positioningInfo = { expectedMiddleLineText: null };
  if (!skipPositioning) {
    positioningInfo = await positionCaret(page, position, modKey);
  }
  const evidence = {
    ...(await readSelectionEvidence(page)),
    ...(positioningInfo.expectedMiddleLineText
      ? { clickedMiddleLineText: positioningInfo.expectedMiddleLineText }
      : {}),
  };
  await page.evaluate(() => window.__PERF_PROBE__.startInputCapture());
  for (const char of chars) {
    if (/^[\x20-\x7e]$/u.test(char)) {
      await page.keyboard.type(char);
    } else {
      await page.keyboard.insertText(char);
    }
  }
  const raw = await page.evaluate(() => window.__PERF_PROBE__.stopInputCapture());
  if (raw.samples.length === 0) {
    throw new Error(`位置 ${position} 的真实输入没有捕获到 input 事件`);
  }
  const eventToFrame = raw.samples
    .map((sample) => sample.frameLatencyMs)
    .filter((value) => Number.isFinite(value));
  const handlerDurations = raw.samples
    .map((sample) => sample.handlerMs)
    .filter((value) => Number.isFinite(value));
  const frameIntervals = [];
  for (let index = 1; index < raw.frameTimestamps.length; index += 1) {
    frameIntervals.push(raw.frameTimestamps[index] - raw.frameTimestamps[index - 1]);
  }
  const longTaskDurations = raw.longTasks
    .map((entry) => entry.duration)
    .filter((value) => Number.isFinite(value));
  return {
    position,
    evidence,
    input: {
      expectedEvents: chars.length,
      capturedEvents: raw.samples.length,
      method: "keyboard.type for printable ASCII; keyboard.insertText for CJK/emoji",
    },
    eventToFrameMs: summarizeDurations(eventToFrame),
    handlerMs: summarizeDurations(handlerDurations),
    frames: summarizeFrameIntervals(frameIntervals),
    longTasks: {
      count: raw.longTasks.length,
      ...summarizeDurations(longTaskDurations),
    },
    samples: {
      eventTimeStamp: raw.samples.map((sample) => round(sample.eventTimeStamp, 2)),
      eventToFrameMs: eventToFrame.map((value) => round(value, 2)),
      handlerMs: handlerDurations.map((value) => round(value, 2)),
    },
  };
}

async function measureScrollFrames(page) {
  const result = await page.evaluate(async () => {
    const scroller = document.querySelector(".cm-scroller");
    if (!scroller) return null;
    const frames = [];
    let previous = performance.now();
    for (let index = 0; index < 30; index += 1) {
      const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = (index * 997) % max;
      await new Promise((done) => requestAnimationFrame(() => done()));
      const now = performance.now();
      frames.push(now - previous);
      previous = now;
    }
    return { frameIntervalsMs: frames, scrollHeight: scroller.scrollHeight };
  });
  if (!result) return { status: "missing-scroller" };
  return {
    scrollHeight: result.scrollHeight,
    frames: summarizeFrameIntervals(result.frameIntervalsMs),
  };
}

/** 生产浏览器输入测量：固定短文 / 3k / 更长混合文档的首中尾真实输入。 */
export async function measureInteraction({ browser, url, options, fixtures }) {
  const modKey = process.platform === "darwin" ? "Meta" : "Control";
  const chars = buildInputSequence(options.inputSamples);
  const fixtureResults = {};

  for (const fixture of fixtures) {
    const result = {
      id: fixture.id,
      label: fixture.label,
      description: fixture.description,
      characters: fixture.characters,
      lines: fixture.lines,
      inputCharacters: chars.length,
      conditions: {},
    };

    for (const conditionName of options.interactionConditionList) {
      const condition = parseInteractionCondition(conditionName, options);
      const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
      try {
        await context.addInitScript(installPerfProbe);
        await context.addInitScript(
          ({ markdown }) => {
            try {
              localStorage.setItem("md-editor:web:draft", markdown);
            } catch {
              // 忽略存储不可用：加载失败会在 waitForEditable 显式报错。
            }
          },
          { markdown: fixture.markdown },
        );
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (error) => pageErrors.push(String(error)));
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await waitForEditable(page, 60_000);

        const conditionResult = {
          name: conditionName,
          kind: condition.kind,
          cpuThrottleRate: condition.cpuThrottleRate,
          settleMs: condition.settleMs,
          positions: {},
        };

        if (condition.kind === "first-input-after-ready") {
          // 冷输入：可编辑信号出现后立即输入，不等待预热/空闲。
          const startResult = await measureInputAtPosition(page, "start", chars, { modKey });
          conditionResult.positions.start = startResult;
        } else {
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          await page.waitForTimeout(condition.settleMs);
          if (condition.cpuThrottleRate > 1) {
            const cdp = await context.newCDPSession(page);
            await cdp.send("Emulation.setCPUThrottlingRate", {
              rate: condition.cpuThrottleRate,
            });
            await page.waitForTimeout(100);
          }
          for (const position of condition.positions) {
            conditionResult.positions[position] = await measureInputAtPosition(
              page,
              position,
              chars,
              { modKey },
            );
          }
          conditionResult.scroll = await measureScrollFrames(page);
        }
        conditionResult.pageErrors = pageErrors.slice();
        result.conditions[conditionName] = conditionResult;
      } finally {
        await context.close();
      }
    }
    fixtureResults[fixture.id] = result;
  }

  return {
    definition: {
      editableSelector: EDITABLE_SELECTOR,
      input: "真实浏览器键盘输入（ASCII 用 keyboard.type，CJK/emoji 用 keyboard.insertText）",
      eventToFrame: "input 事件 timeStamp 到其后第一个 requestAnimationFrame 回调的时间差（毫秒）",
      handlerMs: "捕获监听器开始到冒泡监听器结束的同步处理耗时（包含编辑器事务与投影）",
      slowFrameThresholdMs: 50,
      frames: "输入窗口内相邻 requestAnimationFrame 回调间隔统计与 >50ms 慢帧数量",
      positions: {
        start: "聚焦编辑器后 Ctrl/Cmd+Home",
        middle: "滚动到 .cm-scroller 一半后点击视口中间可见行",
        end: "聚焦编辑器后 Ctrl/Cmd+End",
      },
      coldFirstInput: "cold 条件在可编辑信号出现后立即输入开头位置，不等待预热",
      cpu4x: `CDP Emulation.setCPUThrottlingRate(${options.cpuThrottle}x) 模拟慢设备（交互侧延迟注入）`,
    },
    fixtures: fixtureResults,
  };
}

/** 完整浏览器测量入口：启动静态/外部 URL 测量 + 交互测量。 */
export async function measureBrowser({ repoRoot, serverUrl, options, fixtures, log = () => {} }) {
  const chromium = await loadPlaywrightChromium(repoRoot);
  const launchOptions = { headless: true };
  if (options.chromiumExecutable) launchOptions.executablePath = options.chromiumExecutable;
  log(
    `[browser] launching Chromium${options.chromiumExecutable ? ` (${options.chromiumExecutable})` : ""}`,
  );
  const browser = await chromium.launch(launchOptions);
  try {
    const browserVersion = browser.version();
    log(
      `[browser] version=${browserVersion}; startup conditions=${options.startupConditionList.join(",")}`,
    );
    const startup = await measureStartup({ browser, url: serverUrl, options });
    log("[browser] startup measurement done; measuring interaction fixtures");
    const interaction = await measureInteraction({
      browser,
      url: serverUrl,
      options,
      fixtures,
    });
    log("[browser] interaction measurement done");
    return {
      browserVersion,
      serverUrl,
      viewport: VIEWPORT,
      locale: "zh-CN",
      headless: true,
      startup,
      interaction,
    };
  } finally {
    await browser.close();
  }
}

/** 读取 dist 的 index.html 并推断 base path（供 CLI 启动服务器使用）。 */
export function detectDistBasePath(distDir) {
  const html = readFileSync(resolve(distDir, "index.html"), "utf8");
  const references = parseHtmlReferences(html);
  return detectBasePathFromReferences([
    ...references.scripts,
    ...references.modulePreloads,
    ...references.stylesheets,
  ]);
}
