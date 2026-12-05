import { describe, expect, it } from "vitest";
import {
  isE2eUpdateStatusSeamEnabled,
  readE2eUpdateStatusOverride,
  setE2eUpdateStatusOverride,
  subscribeE2eUpdateStatusOverride,
} from "../../../src/app/updates/e2e-update-status";

/**
 * 更新状态注入缝的边界：只有 `vite --mode e2e` 构建才允许把状态机置成任意值。
 *
 * 这里（vitest，MODE=test）锁的是「非 e2e 构建里它是惰性的」——
 * 否则测试钩子会变成生产环境可以改更新状态的后门。
 */
describe("e2e update status seam", () => {
  it("is inert outside the e2e build", () => {
    expect(isE2eUpdateStatusSeamEnabled()).toBe(false);

    setE2eUpdateStatusOverride({ currentVersion: "0.26.0", state: "available" });
    expect(readE2eUpdateStatusOverride()).toBeNull();

    let notified = 0;
    const unsubscribe = subscribeE2eUpdateStatusOverride(() => {
      notified += 1;
    });
    setE2eUpdateStatusOverride({ currentVersion: "0.26.0", state: "downloaded" });
    unsubscribe();
    expect(notified).toBe(0);
    expect(readE2eUpdateStatusOverride()).toBeNull();
  });
});
