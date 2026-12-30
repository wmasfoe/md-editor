import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const desktopEditorSource = readFileSync(
  new URL("../src/components/DesktopCodeMirrorEditor.tsx", import.meta.url),
  "utf8",
);

describe("apps/desktop: Cursor Tab 流式单焦点统一 AI 编辑与 CAS 护栏", () => {
  // Case I-4: 输入防抖与单次调用
  it("Case I-4: 彻底废除先 fixGrammar 再 continueWriting 的串行双请求，统一调用 predictUnifiedEdit", () => {
    // 确保 useAutomaticAiEditing 中不再调用 fixGrammar
    const hookStart = desktopEditorSource.indexOf("function useAutomaticAiEditing");
    expect(hookStart).toBeGreaterThan(0);
    const hookSlice = desktopEditorSource.slice(hookStart);

    expect(hookSlice).not.toContain("desktopAiService.fixGrammar(");
    expect(hookSlice).toContain("desktopAiService.predictUnifiedEdit(");
    // 统一走四态承诺路由：停笔建议按 unified-edit 自动触发校验
    expect(hookSlice).toContain('task: "unified-edit"');
    expect(hookSlice).toContain('trigger: "automatic"');
    expect(hookSlice).toContain("allowLocal: true");
    // 验证防抖延迟收敛至 400ms (本地) / 600ms (云端)
    expect(hookSlice).toMatch(
      /autoSuggestRoute\.ok && autoSuggestRoute\.target === "local" \? 400 : 600/u,
    );
    // 请求调用显式传入自动触发，供四态路由器门控
    expect(hookSlice).toMatch(/predictUnifiedEdit\([\s\S]{0,600}trigger: "automatic"/u);
  });

  // Cases I-5 and I-6 are exercised through DesktopCodeMirrorEditor in automatic-ai-privacy.test.ts.

  // Case I-7: CAS 文档版本一致性校验 (防坐标漂移)
  it("Case I-7: 严格进行 CAS 文档版本一致性比对，若推理期间用户变动文档则安全丢弃", () => {
    const hookSlice = desktopEditorSource.slice(
      desktopEditorSource.indexOf("function useAutomaticAiEditing"),
    );

    // 锁定初始文档快照
    expect(hookSlice).toContain("const initialMarkdown = markdown;");
    // 异步返回后核验 CAS
    expect(hookSlice).toMatch(
      /const latestSnap = runtime\.document\.getSnapshot\(\);[\s\S]{0,100}if \(latestSnap\.markdown !== initialMarkdown\) \{\s*[\s\S]{0,200}return;\s*\}/u,
    );
  });
});
