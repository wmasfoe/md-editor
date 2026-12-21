/**
 * @file dictation-overlay-root.test.ts
 * @description 听写浮条 portal 宿主的无障碍宿主契约。
 *
 * 浮条错误态的「打开系统设置 / 打开设置」是可聚焦按钮；如果宿主
 * `[data-dictation-overlay-root]` 自带 `aria-hidden="true"`，祖先会屏蔽整棵子树，
 * 读屏器与键盘用户都拿不到唯一可行的恢复动作。这里直接锁定 App.tsx 的宿主标签。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(new URL("../../src/app/App.tsx", import.meta.url), "utf8");

describe("dictation overlay root accessibility", () => {
  it("does not mark the portal host aria-hidden", () => {
    const hostStart = appSource.indexOf("data-dictation-overlay-root");
    expect(hostStart).toBeGreaterThan(-1);
    const tagStart = appSource.lastIndexOf("<div", hostStart);
    const tagEnd = appSource.indexOf("/>", hostStart);
    const hostTag = appSource.slice(tagStart, tagEnd + 2);
    expect(hostTag).toContain("data-dictation-overlay-root");
    expect(hostTag).not.toContain("aria-hidden");
  });
});
