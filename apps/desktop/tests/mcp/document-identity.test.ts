/**
 * @file document-identity.test.ts
 * @description 文档身份的契约：会话内稳定、换文档才换、且**不能从路径推导出来**。
 *
 * 最后一条是本文件存在的理由：客户端已经拿到文件名，任何无盐的路径散列都可以被离线枚举
 * 验证，于是「不向 MCP 客户端泄露文件系统布局」的承诺会落空。
 */
import { describe, expect, it } from "vitest";
import { createDocumentIdentities } from "../../src/mcp/document-identity";

describe("MCP document identity", () => {
  it("同一篇文档在会话内保持同一个 id", () => {
    const identities = createDocumentIdentities();
    const document = { filePath: "/Users/someone/Notes/draft.md", documentGeneration: 2 };
    expect(identities.idFor(document)).toBe(identities.idFor(document));
  });

  it("换文档就换 id，换回原文档仍是原 id", () => {
    const identities = createDocumentIdentities();
    const draft = { filePath: "/Users/someone/Notes/draft.md", documentGeneration: 2 };
    const other = { filePath: "/Users/someone/Notes/other.md", documentGeneration: 3 };
    const draftId = identities.idFor(draft);
    expect(identities.idFor(other)).not.toBe(draftId);
    expect(identities.idFor(draft)).toBe(draftId);
  });

  it("未命名文档按代际区分", () => {
    const identities = createDocumentIdentities();
    const first = identities.idFor({ filePath: null, documentGeneration: 1 });
    const sameDocument = identities.idFor({ filePath: null, documentGeneration: 1 });
    const nextDocument = identities.idFor({ filePath: null, documentGeneration: 2 });
    expect(sameDocument).toBe(first);
    expect(nextDocument).not.toBe(first);
  });

  it("id 不可从路径推导：不同会话的同一路径得到不同 id", () => {
    const document = { filePath: "/Users/someone/Private/Tax/2026.md", documentGeneration: 1 };
    const first = createDocumentIdentities().idFor(document);
    const second = createDocumentIdentities().idFor(document);
    expect(first).not.toBe(second);
    // 连路径片段都不能出现在 id 里。
    for (const segment of ["Users", "someone", "Private", "Tax", "2026"]) {
      expect(first).not.toContain(segment);
    }
    expect(first).toMatch(/^doc:[0-9a-f-]{36}$/u);
  });
});
