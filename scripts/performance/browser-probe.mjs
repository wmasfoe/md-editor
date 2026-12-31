/**
 * @file browser-probe.mjs
 * @description 注入生产浏览器页面的性能探针（可编辑时间点、真实输入事件与帧监控）。
 *
 * 该函数会被 Playwright 序列化后注入每个文档，必须保持自包含：
 * 不能引用模块作用域变量或 Node 内置模块。
 */

/**
 * 页面内探针（会被 Playwright 序列化后注入每个文档，不能引用模块作用域变量）。
 * 负责任的脚本注释放在模块级说明里。
 */
export function installPerfProbe() {
  if (window.__PERF_PROBE__) return;
  const probe = {
    editableAt: null,
    editableSnapshot: null,
    input: {
      active: false,
      samples: [],
      pendingFrames: 0,
      frameTimestamps: [],
      framesActive: false,
      longTasks: [],
      longTaskObserver: null,
      rafHandle: null,
    },
  };

  const markEditable = () => {
    if (probe.editableAt !== null) return;
    const content = document.querySelector(".cm-content[contenteditable='true']");
    if (!content) return;
    probe.editableAt = performance.now();
    probe.editableSnapshot = {
      readyState: document.readyState,
      cmLineCount: document.querySelectorAll(".cm-content .cm-line").length,
      selector: ".cm-content[contenteditable='true']",
    };
  };

  const mutationObserver = new MutationObserver(markEditable);
  // addInitScript 在 documentElement 尚未创建时运行，此时回退观察 document 本身，
  // 仍会收到子树的 childList/attribute 变更。
  mutationObserver.observe(document.documentElement ?? document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["contenteditable", "class"],
  });
  document.addEventListener("DOMContentLoaded", markEditable);
  document.addEventListener("readystatechange", markEditable);
  markEditable();

  const captureStarts = new WeakMap();
  document.addEventListener(
    "input",
    (event) => {
      if (!probe.input.active) return;
      captureStarts.set(event, performance.now());
    },
    true,
  );
  document.addEventListener(
    "input",
    (event) => {
      if (!probe.input.active) return;
      const captureTime = captureStarts.get(event);
      const endTime = performance.now();
      const sample = {
        eventTimeStamp: event.timeStamp,
        captureDelayMs: captureTime === undefined ? null : captureTime - event.timeStamp,
        handlerMs: captureTime === undefined ? null : endTime - captureTime,
        frameLatencyMs: null,
        rafTime: null,
        inputType: event.inputType ?? null,
      };
      probe.input.samples.push(sample);
      probe.input.pendingFrames += 1;
      requestAnimationFrame((frameTimestamp) => {
        // rAF 回调参数是帧开始时间，可能早于事件时间戳（事件发生在同一帧内），
        // 因此用回调实际执行时刻的性能时钟计算到下一帧的延迟，保证非负且可比较。
        const callbackTime = performance.now();
        sample.frameLatencyMs = callbackTime - event.timeStamp;
        sample.rafTime = callbackTime;
        sample.rafTimestamp = frameTimestamp;
        probe.input.pendingFrames -= 1;
      });
    },
    false,
  );

  const frameTick = (timestamp) => {
    if (!probe.input.framesActive) return;
    probe.input.frameTimestamps.push(timestamp);
    probe.input.rafHandle = requestAnimationFrame(frameTick);
  };

  probe.startInputCapture = () => {
    const input = probe.input;
    input.samples = [];
    input.frameTimestamps = [];
    input.longTasks = [];
    input.pendingFrames = 0;
    input.active = true;
    input.framesActive = true;
    input.rafHandle = requestAnimationFrame(frameTick);
    try {
      input.longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          input.longTasks.push({ startTime: entry.startTime, duration: entry.duration });
        }
      });
      input.longTaskObserver.observe({ entryTypes: ["longtask"] });
    } catch {
      input.longTaskObserver = null;
    }
  };

  probe.stopInputCapture = async () => {
    const input = probe.input;
    input.active = false;
    const waitDeadline = performance.now() + 3000;
    while (input.pendingFrames > 0 && performance.now() < waitDeadline) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    input.framesActive = false;
    if (input.rafHandle !== null) cancelAnimationFrame(input.rafHandle);
    input.longTaskObserver?.disconnect();
    input.longTaskObserver = null;
    return {
      samples: input.samples.slice(),
      frameTimestamps: input.frameTimestamps.slice(),
      longTasks: input.longTasks.slice(),
    };
  };

  window.__PERF_PROBE__ = probe;
  markEditable();
}
