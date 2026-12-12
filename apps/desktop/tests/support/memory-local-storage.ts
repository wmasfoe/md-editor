/**
 * @file memory-local-storage.ts
 * @description 给 jsdom 用例补一个可用的 `localStorage`。
 *
 * 本仓库的 vitest jsdom 环境里 `window.localStorage` 是 `undefined`（属性存在但值为
 * undefined），而把手首次提示的持久化、以及若干设置持久化路径都要读写它。
 * 真实的失败语义（存储被禁）由单独用例显式模拟，不靠环境缺失来「碰巧」覆盖。
 */
export interface MemoryLocalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  readonly length: number;
}

export function installMemoryLocalStorage(): MemoryLocalStorage {
  const entries = new Map<string, string>();
  const storage: MemoryLocalStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
    key: (index) => [...entries.keys()][index] ?? null,
    get length() {
      return entries.size;
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  return storage;
}
