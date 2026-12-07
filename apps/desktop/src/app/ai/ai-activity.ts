/**
 * @file ai-activity.ts
 * @description 「AI 正在后台工作」的活动计数：标题栏据此显示动态指示灯。
 *
 * 为什么要包一层：AI 写作有多个入口（续写、纠错、统一编辑、本地模型、风格画像调度），
 * 逐个入口埋点容易漏。这里统一代理桌面 AI 服务的异步方法：调用返回 Promise 就 +1，
 * 结算（成功或失败）就 -1；嵌套调用（调度器 → 模型请求）会自动累加，归零才算空闲。
 *
 * 选择器只暴露计数，不暴露具体任务：指示灯表达「AI 正在处理」，不承担进度文案。
 */

import { create } from "zustand";

export interface AiActivityState {
  /** 正在进行的 AI 异步工作数；> 0 时标题栏显示活动指示。 */
  active: number;
  /** 开始一项工作，返回幂等的结束函数（重复调用只减一次）。 */
  begin: () => () => void;
}

export const useAiActivityStore = create<AiActivityState>()((set) => ({
  active: 0,
  begin: () => {
    let finished = false;
    set((state) => ({ active: state.active + 1 }));
    return () => {
      if (finished) return;
      finished = true;
      set((state) => ({ active: Math.max(0, state.active - 1) }));
    };
  },
}));

const trackedObjects = new WeakMap<object, object>();
/** 每个对象、每个属性的包装函数缓存：保证 `service.fn === service.fn`，避免每次读取都新建函数。 */
const trackedFunctions = new WeakMap<object, Map<PropertyKey, unknown>>();

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/**
 * 代理一个对象：异步方法自动计入活动数，嵌套对象（如 `scheduler`、`documentContext`）
 * 递归代理，且同一对象只代理一次（保持引用相等）。
 */
export function trackAiWork<T extends object>(target: T): T {
  const existing = trackedObjects.get(target) as T | undefined;
  if (existing) return existing;

  const proxy = new Proxy(target, {
    get(source, property) {
      // 不传 receiver：访问器里的 this 必须是原对象，否则带 #private 字段的 getter 会抛错。
      const value = Reflect.get(source, property);
      if (typeof value === "function") {
        let cache = trackedFunctions.get(source);
        if (!cache) {
          cache = new Map();
          trackedFunctions.set(source, cache);
        }
        const cached = cache.get(property);
        if (cached) return cached;
        const wrapped = (...args: unknown[]) => {
          const result = (value as (...parameters: unknown[]) => unknown).apply(source, args);
          if (!isPromiseLike(result)) return result;
          const end = useAiActivityStore.getState().begin();
          return Promise.resolve(result).finally(end);
        };
        cache.set(property, wrapped);
        return wrapped;
      }
      if (value !== null && typeof value === "object") {
        return trackAiWork(value as object);
      }
      return value;
    },
  });
  trackedObjects.set(target, proxy);
  return proxy;
}
