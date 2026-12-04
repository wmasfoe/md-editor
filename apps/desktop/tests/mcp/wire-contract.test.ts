/**
 * @file wire-contract.test.ts
 * @description 用**真实 HTTP 客户端**（Node `fetch`）跑一遍 Streamable HTTP 契约。
 *
 * 目的：Rust 传输层（`mcp_bridge.rs`）的鉴权/Host/Origin/方法门槛有它自己的单测，
 * 协议层有 `protocol.test.ts`；这里补的是两者之间的**线缆形态**是否与主流客户端一致：
 * 单个 POST 承载一条 JSON-RPC 消息、Bearer 头、`Accept: application/json`、
 * 通知返回 202 无正文、工具结果形状。
 *
 * 测试内的服务器只镜像 Rust 侧的三条拒绝门槛（方法/路径、Origin、Bearer）+ 协议处理器，
 * 不引入第二套协议实现；真正的端到端连应用验证见文档的验证记录。
 */

import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMcpServer, MCP_PROTOCOL_VERSION } from "../../src/mcp/protocol";
import { createInkpointMcpServer } from "../../src/mcp/session";
import type { InkpointMcpHost } from "../../src/mcp/tools";

const TOKEN = "wire-contract-token";

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** 镜像 `mcp_bridge.rs` 的传输门槛；协议语义全部交给 `createMcpServer`。 */
function createBridgeTransport(
  handlePayload: (payload: string) => Promise<{ status: number; body?: string }>,
) {
  const server = createHttpServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const send = (status: number, body = "") => {
        response.writeHead(status, {
          connection: "close",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        });
        response.end(body);
      };
      if (request.method !== "POST" || request.url !== "/mcp") {
        response.setHeader("allow", "POST");
        send(405);
        return;
      }
      if (request.headers.origin !== undefined) {
        send(
          403,
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "origin" } }),
        );
        return;
      }
      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        send(
          401,
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "token" } }),
        );
        return;
      }
      const body = await readBody(request);
      const result = await handlePayload(body);
      send(result.status, result.body ?? "");
    })().catch(() => {
      response.writeHead(500, { connection: "close" });
      response.end();
    });
  });
  return server;
}

function stubHost(overrides: Partial<InkpointMcpHost> = {}): InkpointMcpHost {
  return {
    readAuthorizedSelection: async () => ({
      status: "authorized",
      authorizationId: "auth-1",
      context: {
        documentId: "file:0badc0de",
        documentTitle: "draft.md",
        isDirty: false,
        documentGeneration: 2,
        contentRevision: 7,
        selection: { from: 9, to: 17, length: 8, text: "original" },
      },
    }),
    submitReplacement: async () => ({
      status: "pending-review",
      message: "still reviewing in Inkpoint",
    }),
    ...overrides,
  };
}

let endpoint = "";
let httpServer: ReturnType<typeof createHttpServer> | null = null;

async function startBridge(host: InkpointMcpHost = stubHost()) {
  const protocol = createInkpointMcpServer(host);
  httpServer = createBridgeTransport((payload) => protocol.handlePayload(payload));
  await new Promise<void>((resolve) => httpServer?.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address() as AddressInfo;
  endpoint = `http://127.0.0.1:${address.port}/mcp`;
  return protocol;
}

async function rpc(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${TOKEN}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  endpoint = "";
});

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve) => httpServer?.close(() => resolve()));
  httpServer = null;
});

describe("Streamable HTTP wire contract", () => {
  it("完成 initialize → tools/list → tools/call 全链路", async () => {
    await startBridge();

    const initialize = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {} },
    });
    expect(initialize.status).toBe(200);
    const initialized = (await initialize.json()) as {
      result: { protocolVersion: string; capabilities: unknown; instructions: string };
    };
    expect(initialized.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(initialized.result.instructions).toContain("read_active_selection");

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    expect(tools.result.tools.map((tool) => tool.name)).toEqual([
      "read_active_selection",
      "submit_selection_replacement",
    ]);

    const read = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "read_active_selection", arguments: {} },
    });
    expect(read.status).toBe(200);
    const readResult = (await read.json()) as {
      result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown> };
    };
    expect(readResult.result.structuredContent).toMatchObject({
      status: "authorized",
      authorizationId: "auth-1",
    });

    const submit = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "submit_selection_replacement",
        arguments: { authorizationId: "auth-1", replacement: "rewritten" },
      },
    });
    const submitResult = (await submit.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(submitResult.result.isError).toBe(true);
    expect(submitResult.result.content[0].text).toContain("under review");
  });

  it("通知返回 202 且无正文", async () => {
    await startBridge();
    const response = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("缺 Bearer 令牌与浏览器 Origin 都被拒", async () => {
    await startBridge();
    const unauthorized = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(unauthorized.status).toBe(401);

    const rebinding = await rpc(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://evil.example" },
    );
    expect(rebinding.status).toBe(403);
  });

  it("GET（SSE 通路）明确不被支持", async () => {
    await startBridge();
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(405);
  });

  it("工具参数错误以 tool error 形式回到客户端", async () => {
    await startBridge();
    await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: MCP_PROTOCOL_VERSION },
    });
    const response = await rpc({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "submit_selection_replacement", arguments: { replacement: "x" } },
    });
    const payload = (await response.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(payload.result.isError).toBe(true);
    expect(payload.result.content[0].text).toContain("authorizationId");
  });
});

describe("uninitialized clients", () => {
  it("未握手就调用工具会被协议层拒绝", async () => {
    const protocol = createMcpServer({
      listTools: () => [],
      callTool: async () => ({ content: [] }),
    });
    const response = await protocol.handlePayload(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    expect(response.status).toBe(400);
  });
});
