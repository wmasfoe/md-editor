# 本地 MCP 桥（Inkpoint MCP Server）

用途：记录「把一个主流 MCP 客户端（Codex）接到正在运行的 Inkpoint 桌面端」的边界、协议契约、
授权模型、失败语义与验证记录。改动 `apps/desktop/src/mcp/**`、`apps/desktop/src-tauri/src/mcp_bridge.rs`、
`CodeMirrorEditorPorts.applySelectionReplacement` 或设置里的 `mcpBridge` 之前必读。

## 1. 定位与不变量

本地、opt-in、单客户端的桥。它只提供**两个用户可见操作**：

| 操作 | 作用 | 用户授权 |
| --- | --- | --- |
| `read_active_selection` | 返回当前**非空选区**的文本 + 稳定文档/版本上下文 | 每次读取都要在 Inkpoint 里点「允许」 |
| `submit_selection_replacement` | 为同一次授权提交替换文本，进入 diff 评审 | 用户必须在 Inkpoint 里点「接受」才落地 |

不变量（改动时逐条守住）：

1. **授权来自人**：未点「允许」前，选区文本一个字符都不会离开 webview。授权绑定
   `窗口 + 文档身份 + documentGeneration + contentRevision + 选区范围 + 选中原文`，10 分钟后过期，
   且**一次性**（提交时消费）。
2. **评审前不改文档**：提交只打开评审窗口。唯一写入口是用户点「接受」后的
   `CodeMirrorEditorPorts.applySelectionReplacement`。
3. **不接受过期依据**：授权建立后复核、提交入口复核、落地时由编辑器端口再复核（版本 + 范围 +
   原文 + IME 组合态）。任何一步不符都返回 `stale` / `authorization-invalid`，而不是写入。
4. **保存路径不变**：替换落地后文档变脏，仍由既有的手动保存链路处理（Inkpoint 没有自动保存，
   用户按 Cmd+S 才落盘）；桥不碰磁盘。
5. **没有文件系统与整篇文档通道**：工具清单只有上面两个；工具结果里只有文档**文件名**和
   路径的 8 位摘要（`documentId`），从不出现目录或全文。

## 2. 分层与职责

```
Codex (MCP client)
   │  Streamable HTTP：POST /mcp + Authorization: Bearer <token>
   ▼
[Rust 传输层]  apps/desktop/src-tauri/src/mcp_bridge.rs
   │  std::net 回环监听 · Origin/Host 校验 · Bearer 恒定时间比较 ·
   │  头/体/并发上限 · 单连接一问一答（Connection: close）
   ▼  event `md-editor:mcp-bridge-request` { requestId, body } ↦ invoke `mcp_bridge_respond`
[TS 协议层]    apps/desktop/src/mcp/protocol.ts
   │  JSON-RPC 2.0 · initialize/tools/list/tools/call · 通知 202 · 两级错误
   ▼
[TS 工具层]    apps/desktop/src/mcp/tools.ts + desktop-host.ts
   │  授权账本（authorization.ts）· 人类审批/评审（dialog-broker.ts）
   ▼
[编辑器端口]   packages/editor `applySelectionReplacement`
      单事务 + isolateHistory（一次撤销）+ 受保护区授权 + IME 门控
```

- **Rust 不做协议**：它只把一条 HTTP 请求变成一次带 55s 预算的 webview 往返。MCP 语义、
  文档语义、授权语义全在 TS 层，因此可以脱离 Tauri 用 vitest 覆盖。
- **TS 不碰网络**：回环监听、鉴权与端口生命周期都在 Rust；TS 侧只有事件与命令。
- **编辑器不改文案**：落地只接受「意图 + 依据」，不接收「替换后的整篇文本」，避免调用方
  自行计算偏移。

## 3. 协议契约（与客户端对齐）

- 传输：Streamable HTTP（`2025-06-18`）。单个 POST 承载**一条** JSON-RPC 消息；
  GET/SSE 返回 405（本桥没有服务端主动消息）；JSON-RPC 批处理返回 `-32600`。
- `initialize`：回显客户端请求的受支持版本（`2025-06-18` / `2025-03-26` / `2024-11-05`），
  否则回落到 `2025-06-18`；声明 `capabilities.tools.listChanged=false`；
  `instructions` 的前 512 字符自包含（Codex 会先只读这一段）。
- 通知（无 `id`）→ HTTP 202 无正文；请求 → 单条 JSON 应答。
- `resources/list` 等未声明能力的方法 → `-32601`（Codex 会自行探测并记为空）。
- 工具**执行失败**走 `result.isError` + `structuredContent.status`（模型能读到原因并按提示改行为）；
  协议级错误（未知方法/未知工具/缺参/未初始化）走 JSON-RPC `error`。

工具结局词汇（`tools.ts` 的 `InkpointToolStatus`）：`authorized` / `authorization-declined` /
`authorization-timeout` / `no-selection` / `editor-unavailable` / `authorization-invalid` /
`no-changes` / `replacement-too-large` / `rejected` / `accepted` / `pending-review` / `stale` /
`composing` / `busy` / `internal-error`。

## 4. 时序与竞争

| 场景 | 行为 |
| --- | --- |
| 审批预算（45s）内无人响应 | 读取返回 `authorization-timeout` 并关闭对话框；提交返回 `pending-review`，**评审窗口保持打开** |
| 审批期间用户改了文档/选区 | 读取返回 `stale`，不建立授权 |
| 读取后用户打字（`contentRevision` 变化） | 提交返回 `authorization-invalid`（要求重新读取） |
| 读取后用户换文档 | 授权随 `document-replace`（`replaceIntent: "different"`）清空；提交返回 `authorization-invalid` |
| 同一篇文档被外部重装载（外部变更刷新/合并、载入磁盘版本） | **不清空会话**：旧授权因代际/内容版本变化自然失效，打开中的评审不被关掉（接受时由编辑器端口复核） |
| 接受前文档/原文变化 | 编辑器端口返回 `stale`，不落地 |
| IME 组合输入中接受 | 返回 `composing`，不落地（不打断拼音上屏） |
| 客户端等超时后用户才接受 | 仍然落地（对话框不是假按钮），但客户端已收到 `pending-review` |
| 已有审批/评审在开会话 | 新的读取/提交返回 `busy` |
| 没有主窗口 / 应用未运行 | 传输层 503（`Inkpoint is not running with an open editor window`） |
| webview 超过 55s 没应答 | 传输层 504 |
| 客户端带浏览器 `Origin` | 403（DNS rebinding 防护） |
| 客户端不是 `127.0.0.1:<port>` / `localhost:<port>` | 403 |
| `Transfer-Encoding: chunked` | 411（本桥要求 `Content-Length`） |
| 报文 > 256 KiB 或并发 > 4 | 413 / 503 |

## 5. 最小连接步骤（Codex）

1. Inkpoint → 设置 → **本地连接**：打开「允许本地 MCP 客户端连接 Inkpoint」并保存。
   面板会显示本次运行的回环端点与可直接粘贴的配置片段（令牌存放在
   `~/Library/Application Support/md-editor/mcp-bridge/token`，权限 0600，跨启动复用）。
2. 把下面这段加入 `~/.codex/config.toml`（或项目级 `.codex/config.toml`）：

   ```toml
   [mcp_servers.inkpoint]
   url = "http://127.0.0.1:<port>/mcp"
   http_headers = { Authorization = "Bearer <token>" }
   ```

   也可以避免把令牌写进文件：用 `bearer_token_env_var = "INKPOINT_MCP_TOKEN"`，
   并在启动 Codex 的环境里导出该变量。
3. 端口每次启动都会变化（绑定临时端口）：关闭再打开开关会得到新端点，片段需要重新复制。
   这是刻意的——不做固定端口占用，也不把端点写进长期配置。

`codex mcp add inkpoint --url <endpoint>` 等价，但会写入用户的全局配置；文档只作为参考，
默认引导用户手动粘贴，避免替用户改配置。

## 6. 验证记录

已完成（可在本机复现）：

- `cargo test --locked --lib mcp_bridge`：12 项传输层单测，含**真实回环 TCP** 的
  401 / 200 / 411 三态（客户端显式 `Connection: close` + 读写超时 + 读到 EOF，不会挂住套件）。
- `cargo test --locked --lib settings::`：`mcpBridge` 开关在 Rust 往返后不丢、旧配置回落为关闭。
- `apps/desktop/tests/mcp/**`（49 项）：协议握手/能力/错误、授权账本（过期/换文档/换选区/一次性）、
  宿主契约（未授权不读、评审前不写、接受时把完整依据交给端口、迟到接受仍落地、busy、IME、stale）、
  工具清单与结果映射、以及 `node:http` + `fetch` 的真实 HTTP 线缆契约。
- `packages/editor/tests/renderer/selection-replacement.test.ts`（6 项）：真实渲染器端口上的
  版本/原文/范围拒绝、组合输入拒绝、以及**一次撤销只回退替换本身**（相邻用户输入不受影响）。
- **真实客户端联调**（临时配置，未改用户 `config.toml`）：用 `codex app-server` 的
  `-c mcp_servers.inkpoint.url=... -c mcp_servers.inkpoint.bearer_token_env_var=...` 指向一个
  仅复用本仓库 `protocol.ts` + `tools.ts` 的临时端点替身（合成内容）。实测：客户端
  `initialize`（`clientInfo.name=codex-mcp-client`，协议 `2025-06-18`）→ `notifications/initialized`
  → `tools/list` → 拿到两个工具 → `mcpServer/tool/call` 成功取回 `structuredContent`
  （`status=authorized`、`documentTitle=synthetic.md`、选区文本），`authStatus=bearerToken`。

**尚未验证（如实记录）**：

- **打包/安装后的真实应用连接**：本机未启动 Tauri 应用并驱动 UI，因此
  「Rust 回环端点 + webview 往返 + 审批/评审对话框」这一段只在单测与契约测试层面被覆盖，
  未做端到端实机点击。需要一次 `pnpm tauri dev`（或安装包）后的手工联通：打开开关 → 复制片段 →
  在 Codex 里 `read_active_selection` → 在 Inkpoint 点「允许」 → 提交替换 → 点「接受」→ ⌘Z 一步回退。
- **Windows / Linux**：传输层代码只用 `std::net` 与 `std::fs`，构建路径无平台分支
  （`cargo check --locked --all-targets` 通过），但未在 Windows/Linux 上实机联通。
  `Cloudflare`/远程场景刻意不支持：桥只监听 `127.0.0.1`。
- **其他客户端**（Claude Desktop、Cursor 等）：只按官方 Streamable HTTP 契约实现，
  未逐个实测；本批次以 Codex 为第一验证目标。

## 7. 已知边界与后续

- 单客户端、单主窗口：不做多会话、不做服务端推送、不做 OAuth。
- `documentId` 是路径的 8 位 FNV 摘要，仅用于「还是同一篇吗」的相关性判断，不是安全边界；
  路径本身永不出现在工具结果里。
- 令牌长期复用的代价：能读到令牌的本机进程可以连上端点。缓解是「每次读取仍需人工允许 +
  授权范围绑定 + 10 分钟过期」；后续若要收紧，可在设置里加「重新生成令牌」而不是引入 OAuth。
- 明确不在本批次范围：块级 Source Peek、内置 AI 改写命令、批量/多文档操作。
