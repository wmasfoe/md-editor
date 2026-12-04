/**
 * @file tools.test.ts
 * @description 工具清单与结果映射的契约。
 *
 * 这些断言守住「只有两个用户可见操作」与「失败必须让模型看见原因」两件事：
 * 工具清单一旦膨胀（例如有人顺手加一个 `read_file`），这里会先红。
 */
import { describe, expect, it } from "vitest";
import {
  MAX_REPLACEMENT_LENGTH,
  MCP_TOOL_DEFINITIONS,
  READ_SELECTION_TOOL_NAME,
  SUBMIT_REPLACEMENT_TOOL_NAME,
  toMcpToolResult,
  validateSubmitArguments,
  type InkpointSelectionContext,
} from "../../src/mcp/tools";

const context: InkpointSelectionContext = {
  documentId: "doc:4b1f3d2e-0a5c-4f7b-9d61-8f2c6a0b7e91",
  documentTitle: "draft.md",
  isDirty: true,
  documentGeneration: 2,
  contentRevision: 7,
  selection: { from: 9, to: 17, length: 8, text: "original" },
};

describe("MCP tool catalog", () => {
  it("只暴露两个操作，且都不涉及文件系统或整篇文档", () => {
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      READ_SELECTION_TOOL_NAME,
      SUBMIT_REPLACEMENT_TOOL_NAME,
    ]);
    const names = MCP_TOOL_DEFINITIONS.map((tool) => tool.name).join(" ");
    for (const forbidden of ["file", "folder", "document_text", "write_document"]) {
      expect(names).not.toContain(forbidden);
    }
  });

  it("读取工具是无参只读操作，提交工具要求授权 id 与替换文本", () => {
    const [read, submit] = MCP_TOOL_DEFINITIONS;
    expect(read.annotations).toMatchObject({ readOnlyHint: true });
    expect(read.inputSchema).toMatchObject({ additionalProperties: false, required: [] });
    expect(submit.inputSchema).toMatchObject({
      additionalProperties: false,
      required: ["authorizationId", "replacement"],
    });
    expect(submit.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});

describe("toMcpToolResult", () => {
  it("读取成功返回文本 + 结构化上下文，且不是错误", () => {
    const result = toMcpToolResult({ status: "authorized", authorizationId: "auth-1", context });
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain("draft.md");
    expect(result.content[0].text).toContain("original");
    expect(result.structuredContent).toMatchObject({
      status: "authorized",
      authorizationId: "auth-1",
      documentGeneration: 2,
      contentRevision: 7,
      selection: { from: 9, to: 17, length: 8, text: "original" },
    });
  });

  it("接受成功是普通结果，评审中/被拒/过期都是 isError", () => {
    expect(toMcpToolResult({ status: "accepted", message: "accepted" }).isError).toBeUndefined();
    for (const outcome of [
      { status: "rejected", message: "discarded" },
      { status: "stale", message: "changed" },
      { status: "authorization-invalid", message: "expired" },
      { status: "composing", message: "ime" },
      { status: "voided", message: "closed" },
    ] as const) {
      const result = toMcpToolResult(outcome);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(outcome.message);
      expect(result.structuredContent).toEqual({ status: outcome.status });
    }
    // pending-review 使用固定的客户端文案（不重复宿主的内部措辞）。
    expect(
      toMcpToolResult({ status: "pending-review", message: "still reviewing" }).content[0].text,
    ).toContain("still under review in Inkpoint");
  });

  it("评审中明确告诉模型不要重复提交", () => {
    const result = toMcpToolResult({ status: "pending-review", message: "still reviewing" });
    expect(result.content[0].text).toContain("Do not resubmit");
  });
});

describe("validateSubmitArguments", () => {
  it("接受合法入参", () => {
    expect(validateSubmitArguments({ authorizationId: "auth-1", replacement: "new" })).toEqual({
      ok: true,
      authorizationId: "auth-1",
      replacement: "new",
    });
  });

  it("拒绝缺失/类型错误/超长入参", () => {
    expect(validateSubmitArguments({ replacement: "new" }).ok).toBe(false);
    expect(validateSubmitArguments({ authorizationId: "", replacement: "new" }).ok).toBe(false);
    expect(validateSubmitArguments({ authorizationId: "auth-1" }).ok).toBe(false);
    expect(
      validateSubmitArguments({
        authorizationId: "auth-1",
        replacement: "x".repeat(MAX_REPLACEMENT_LENGTH + 1),
      }).ok,
    ).toBe(false);
  });

  it("允许空替换文本（= 删除选区）", () => {
    expect(validateSubmitArguments({ authorizationId: "auth-1", replacement: "" })).toEqual({
      ok: true,
      authorizationId: "auth-1",
      replacement: "",
    });
  });
});
