import { useAiActivityStore } from "./ai-activity-store";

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
