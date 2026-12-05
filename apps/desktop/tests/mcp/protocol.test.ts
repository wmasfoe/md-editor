/**
 * @file protocol.test.ts
 * @description MCP 协议契约：初始化握手、能力声明、工具清单/调用、通知与各类错误。
 *
 * 这里刻意不碰文档状态与 Tauri：协议层如果在这一层就漏了「未初始化」「未知方法」
 * 这类分支，传输层与宿主层都没有第二次机会发现。
 */
import { describe, expect, it, vi } from "vitest";
import {
  createMcpServer,
  MCP_ERROR_CODES,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INSTRUCTIONS,
} from "../../src/mcp/protocol";
import { MCP_TOOL_DEFINITIONS, SUBMIT_REPLACEMENT_TOOL_NAME } from "../../src/mcp/tools";

function createServer(callTool = vi.fn(async () => ({ content: [] }))) {
  const server = createMcpServer({
    listTools: () => MCP_TOOL_DEFINITIONS,
    callTool,
    serverVersion: "1.2.3",
  });
  return { server, callTool };
}

function parse(response: { status: number; body?: string }) {
  expect(response.body).toBeTypeOf("string");
  return JSON.parse(response.body ?? "null") as Record<string, unknown>;
}

async function initialize(server: ReturnType<typeof createServer>["server"]) {
  const response = await server.handlePayload(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "codex", version: "0.0.0" },
      },
    }),
  );
  expect(response.status).toBe(200);
  return parse(response);
}

describe("MCP initialize", () => {
  it("回显受支持的协议版本并声明 tools 能力", async () => {
    const { server } = createServer();
    const payload = await initialize(server);
    const result = payload.result as Record<string, unknown>;
    expect(result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(result.serverInfo).toEqual({ name: "inkpoint", version: "1.2.3" });
    expect(result.instructions).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(server.isInitialized()).toBe(true);
  });

  it("客户端使用历史版本时按客户端版本回显，未知版本回落服务端版本", async () => {
    const { server } = createServer();
    const legacy = parse(
      await server.handlePayload(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        }),
      ),
    );
    expect((legacy.result as Record<string, unknown>).protocolVersion).toBe("2025-03-26");

    const { server: fresh } = createServer();
    const unknown = parse(
      await fresh.handlePayload(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "initialize",
          params: { protocolVersion: "1999-01-01" },
        }),
      ),
    );
    expect((unknown.result as Record<string, unknown>).protocolVersion).toBe(MCP_PROTOCOL_VERSION);
  });

  it("文案如实描述显式保存：Inkpoint 没有自动保存", () => {
    // MCP 客户端会依据这段文案决定「还要不要提醒用户保存」：说成 autosave 会让模型
    // 以为替换落地就已经写盘，而实际上只有用户按 Cmd+S 才会落盘。
    expect(MCP_SERVER_INSTRUCTIONS).toContain("does not autosave");
    expect(MCP_SERVER_INSTRUCTIONS).toContain("saves the document explicitly");
    const submit = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === SUBMIT_REPLACEMENT_TOOL_NAME);
    expect(submit?.description).toContain("does not autosave");
  });

  it("instructions 的前 512 字符自包含（Codex 会先只读这一段）", () => {
    const head = MCP_SERVER_INSTRUCTIONS.slice(0, 512);
    expect(head).toContain("Inkpoint");
    expect(head).toContain("read_active_selection");
    expect(head).toContain("submit_selection_replacement");
    expect(head).toContain("approve");
  });
});

describe("MCP tools", () => {
  it("未初始化时拒绝 tools/list 与 tools/call", async () => {
    const { server } = createServer();
    for (const method of ["tools/list", "tools/call"]) {
      const payload = parse(
        await server.handlePayload(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 9,
            method,
            params: { name: "read_active_selection" },
          }),
        ),
      );
      expect(payload.error).toEqual({
        code: MCP_ERROR_CODES.notInitialized,
        message: expect.stringContaining("not initialized"),
      });
    }
  });

  it("初始化后 tools/list 只暴露两个面向用户的工具", async () => {
    const { server } = createServer();
    await initialize(server);
    const payload = parse(
      await server.handlePayload(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" })),
    );
    const tools = (payload.result as { tools: Array<Record<string, unknown>> }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "read_active_selection",
      "submit_selection_replacement",
    ]);
    for (const tool of tools) {
      expect(tool.description).toContain("Inkpoint");
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("tools/call 把参数原样交给宿主并返回宿主结果", async () => {
    const callTool = vi.fn(async () => ({
      content: [{ type: "text", text: "ok" }],
      structuredContent: { status: "authorized" },
    }));
    const { server } = createServer(callTool);
    await initialize(server);
    const payload = parse(
      await server.handlePayload(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "read_active_selection", arguments: {} },
        }),
      ),
    );
    expect(callTool).toHaveBeenCalledWith({ name: "read_active_selection", args: {} });
    expect(payload.result).toEqual({
      content: [{ type: "text", text: "ok" }],
      structuredContent: { status: "authorized" },
    });
  });

  it("未知工具与缺参是协议级 invalid params", async () => {
    const { server } = createServer();
    await initialize(server);
    const unknown = parse(
      await server.handlePayload(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "read_files" },
        }),
      ),
    );
    expect((unknown.error as { code: number }).code).toBe(MCP_ERROR_CODES.invalidParams);

    const missing = parse(
      await server.handlePayload(
        JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: {} }),
      ),
    );
    expect((missing.error as { code: number }).code).toBe(MCP_ERROR_CODES.invalidParams);
  });
});

describe("MCP framing", () => {
  it("通知返回 202 且无正文", async () => {
    const { server } = createServer();
    const response = await server.handlePayload(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    expect(response).toEqual({ status: 202 });
  });

  it("无法解析的报文与批处理都被明确拒绝", async () => {
    const { server } = createServer();
    expect((await server.handlePayload("{")).status).toBe(400);
    const batched = parse(await server.handlePayload("[]"));
    expect((batched.error as { code: number }).code).toBe(MCP_ERROR_CODES.invalidRequest);
  });

  it("未知方法返回 method not found，ping 返回空结果", async () => {
    const { server } = createServer();
    const unknown = parse(
      await server.handlePayload(
        JSON.stringify({ jsonrpc: "2.0", id: 8, method: "resources/list" }),
      ),
    );
    expect((unknown.error as { code: number }).code).toBe(MCP_ERROR_CODES.methodNotFound);

    const ping = parse(
      await server.handlePayload(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" })),
    );
    expect(ping.result).toEqual({});
  });

  it("非 JSON-RPC 2.0 报文被拒绝", async () => {
    const { server } = createServer();
    const payload = parse(
      await server.handlePayload(JSON.stringify({ id: 1, method: "initialize" })),
    );
    expect((payload.error as { code: number }).code).toBe(MCP_ERROR_CODES.invalidRequest);
  });
});
