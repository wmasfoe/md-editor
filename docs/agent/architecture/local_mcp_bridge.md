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
   且**一次性**（真正打开 diff 评审时消费；与原文完全相同的空提议不消费）。
2. **评审前不改文档**：提交只打开评审窗口。唯一写入口是用户点「接受」后的
   `CodeMirrorEditorPorts.applySelectionReplacement`。
3. **不接受过期依据**：授权建立后复核、提交入口复核、落地时由编辑器端口再复核（版本 + 范围 +
   原文 + IME 组合态）。任何一步不符都返回 `stale` / `authorization-invalid`，而不是写入。
4. **保存路径不变**：替换落地后文档变脏，仍由既有的手动保存链路处理（Inkpoint 没有自动保存，
   用户按 Cmd+S 才落盘）；桥不碰磁盘。
5. **没有文件系统与整篇文档通道**：工具清单只有上面两个；工具结果里只有文档**文件名**和
   会话内随机分配的 `documentId`，从不出现目录、路径或全文。
6. **评审必须可读、可操作**：评审窗口打开时异步计算 diff（原生 Patience 跑在 UI 线程外，
   浏览器兜底有硬上限），按差异块分页，**所有改动页都能翻到**；预览算不出 / 无法忠实还原
   提议 / 超出有界预览能力时，「接受」保持禁用，「放弃」永远可用。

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
   │  文档身份（document-identity.ts）· 评审预览（proposal-preview.ts）
   ▼
[编辑器端口]   packages/editor `applySelectionReplacement`
      单事务 + isolateHistory（一次撤销）+ 受保护区授权 + IME 门控
```

- **Rust 不做协议**：它只把一条 HTTP 请求变成一次带 55s 预算的 webview 往返。MCP 语义、
  文档语义、授权语义全在 TS 层，因此可以脱离 Tauri 用 vitest 覆盖。
- **TS 不碰网络**：回环监听、鉴权与端口生命周期都在 Rust；TS 侧只有事件与命令。
- **编辑器不改文案**：落地只接受「意图 + 依据」，不接收「替换后的整篇文本」，避免调用方
  自行计算偏移。
- **预览算在渲染之外**：评审 diff 由 `proposal-preview.ts` 计算（有原生能力时走 Rust 的
  `diff_history_lines`），组件只负责分页展示与「能不能接受」的门槛，渲染期不做 diff。
- **提示属于接入层**：宿主只报告「因为什么没落地」（`InkpointUserNotice`），文案与提示通道
  在 `session.ts`（toast + i18n），不把 React 依赖带进工具语义。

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
`authorization-timeout` / `voided` / `no-selection` / `editor-unavailable` / `authorization-invalid` /
`no-changes` / `replacement-too-large` / `rejected` / `accepted` / `pending-review` / `stale` /
`composing` / `busy` / `internal-error`。

`authorization-timeout` / `pending-review` 只描述**真正的客户端等待超时**（用户当时没回应）；
`voided` 描述**对话框已被 Inkpoint 撤销**（换文档、关掉开关、窗口销毁）——此时用户不再可能
做决定，客户端收到的必须是一句「重新发起」而不是「稍后用户就会接受」。

## 4. 时序与竞争

| 场景 | 行为 |
| --- | --- |
| 审批预算（45s）内无人响应 | 读取返回 `authorization-timeout` 并关闭对话框；提交返回 `pending-review`，**评审窗口保持打开**（只有这种真正的客户端超时才是 `pending-review`） |
| 对话框开着时换文档 / 关掉开关 / 窗口销毁 | Inkpoint 撤销对话框并返回 `voided`（读取：什么也没读；提交：什么也没写），客户端应重新发起 |
| 评审打开时计算 diff | 原生 Patience diff 跑在 UI 线程外；浏览器兜底按 DP 规模设上限；预览按差异块分页，200 行之后的改动也能翻到 |
| diff 算不出 / 区间不忠实 / 超出有界预览能力 | 「接受」保持禁用（不给盲接受），「放弃」仍可用 |
| 接受没落地（`stale` / `composing` / 编辑器不可用） | 工具结果照常返回，同时 Inkpoint 内弹提示说明为何没改；成功落地不额外提示（文档本身已变） |
| 审批期间用户改了文档/选区 | 读取返回 `stale`，不建立授权 |
| 读取后用户打字（`contentRevision` 变化） | 提交返回 `authorization-invalid`（要求重新读取） |
| 读取后用户换文档 | 授权随 `document-replace`（`replaceIntent: "different"`）清空；提交返回 `authorization-invalid` |
| 同一篇文档被重载（`replaceIntent: "same"`） | **不清空会话**：旧授权因文档代际/内容版本变化自然失效，打开中的评审不被关掉（接受时由编辑器端口复核） |
| 接受前文档/原文变化 | 编辑器端口返回 `stale`，不落地 |
| IME 组合输入中接受 | 返回 `composing`，不落地（不打断拼音上屏） |
| 客户端等超时后用户才接受 | 仍然落地（对话框不是假按钮），但客户端已收到 `pending-review` |
| 已有审批/评审在开会话 | 新的读取/提交返回 `busy` |
| 没有获得焦点的编辑窗 | 传输层 503（`Inkpoint is not running with an open editor window`） |
| webview 超过 55s 没应答 | 传输层 504 |
| 客户端带浏览器 `Origin` | 403（DNS rebinding 防护） |
| 客户端不是 `127.0.0.1:<port>` / `localhost:<port>` | 403 |
| `Transfer-Encoding: chunked` | 411（本桥要求 `Content-Length`） |
| 报文 > 256 KiB 或并发 > 4 | 413 / 503 |

## 5. 最小连接步骤（Codex）

1. Inkpoint → 设置 → **AI**（分区标题「AI 设置」）→ 「本地 MCP 连接」小节：打开「允许本地 MCP 客户端连接 Inkpoint」并保存。
   这个入口就在 AI 设置页内、紧跟在 AI 提供商模块之后，但它不依赖 AI 提供商 / API key /
   内置 AI 开关 / 联网状态，关掉 AI 也能同样使用。面板会显示本次运行的回环端点与可直接粘贴的配置片段（令牌存放在
   `~/Library/Application Support/md-editor/mcp-bridge/token`，**创建时即为 0600**，跨启动复用）。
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

令牌文件的生命周期（与隐私相关，别随口改）：

- 首次创建用 `O_CREAT|O_EXCL` + `0o600` 一次完成，**没有先按 umask（常见 0644）创建再收紧**的窗口；
- 已有可用令牌一律复用（关掉开关也不轮换），但启动前会先确认/收紧到 0600；收紧失败则
  直接报错，桥不会带着放宽的权限启动；
- 内容不可用的旧文件先删除再重建，不原地覆盖（否则会继承它原本的权限）；
- Windows 的机密性由用户目录 ACL 决定，代码路径与行为不变。

## 6. 验证记录

已完成（可在本机复现）：

- `cargo test --locked --lib mcp_bridge`：15 项传输层单测，含**真实回环 TCP** 的
  401 / 200 / 411 三态（客户端显式 `Connection: close` + 读写超时 + 读到 EOF，不会挂住套件）、
  以及三项**真实临时文件**上的令牌文件测试（创建即 0600、复用已有令牌并收紧 0644、
  替换不可用旧文件时不继承它的权限）。
- `cargo test --locked --lib settings::`：`mcpBridge` 开关在 Rust 往返后不丢、旧配置回落为关闭。
- `apps/desktop/tests/mcp/**`（74 项）：协议握手/能力/错误、授权账本（只读 `validate` 不消费、
  过期/换文档/换选区/一次性）、宿主契约（未授权不读、评审前不写、接受时把完整依据交给端口、
  迟到接受仍落地、`voided` 与 `pending-review` 区分开、落地失败有应用内提示、busy、IME、stale、
  空提议不烧掉一次性授权）、文档身份（会话内稳定 / 换文档即换 / 不可从路径推导）、
  评审预览（原生 diff 优先、不忠实区间拒收、浏览器兜底有界、超出预算拒收、200 行之后的改动可翻到）、
  工具清单与结果映射，以及 `node:http` + `fetch` 的真实 HTTP 线缆契约。
- `packages/editor/tests/renderer/selection-replacement.test.ts`（6 项）：真实渲染器端口上的
  版本/原文/范围拒绝、组合输入拒绝、以及**一次撤销只回退替换本身**（相邻用户输入不受影响）。
- **原生应用启动 + 真实 HTTP**（隔离环境：dev 构建跑在临时 HOME 下，预置
  `{"mcpBridge":{"enabled":true}}`；令牌只落在那个隔离 HOME 的 `mcp-bridge/token`，
  用户真实的 `~/Library/Application Support/md-editor` 与 `~/.codex/config.toml` 未被改动）：
  打开开关后 Rust 侧确实在 `127.0.0.1:<临时端口>` 上监听（`lsof` 实测，进程为
  `target/debug/md-editor`）。对该端点的真实 HTTP 请求：无 Bearer → 401；浏览器 `Origin` → 403；
  `Transfer-Encoding: chunked` → 411；`initialize` → 200 且 `serverInfo.name=inkpoint`、
  版本与本机应用一致、`instructions` 含「不会自动保存」；`notifications/initialized` → 202 空正文；
  `tools/list` → 两个工具；未打开文档时 `read_active_selection`、未知授权的
  `submit_selection_replacement` 都是 `isError` + `status=editor-unavailable`；
  `resources/list` → `-32601`。
- **真实 Codex 客户端 → 正在运行的原生应用**（临时配置 + 隔离 `CODEX_HOME`，不写用户配置）：
  `codex app-server` 的 `initialize` 成功；`mcpServerStatus/list`（`detail: "toolsAndAuthOnly"`）
  对原生应用完成了一次真实的 `tools/list` 往返，返回两个工具、`capabilities.tools.listChanged=false`
  以及含「不会自动保存」的工具描述，`httpOrigin` 指向该次运行的回环端点。
- **stand-in 端点上的工具调用**：仅复用本仓库 `protocol.ts` + `tools.ts` 的临时端点替身
  （合成内容）时，`mcpServer/tool/call` 成功取回 `structuredContent`
  （`status=authorized`、合成文档名与选区文本），客户端 `authStatus=bearerToken`。
  这条链路只证明协议/工具层对真实客户端的形状正确，**不**代表原生 webview 路径已打通（见下）。

**尚未验证（如实记录）**：

- **原生应用上的「审批 → 评审 → 接受」人工闭环**：macOS 未给自动化 shell 授权辅助功能
  （`osascript … 'UI elements enabled'` 为 `false`），无法在窗口里点击「允许」/「接受」；
  同时 `codex app-server` 的 `mcpServer/tool/call` 需要已认证的会话线程（本机没有），
  因此「真实客户端调用工具 → Inkpoint 弹审批 → 允许 → 提交替换 → 评审 → 接受 → ⌘Z 一步回退」
  没有端到端跑过一遍。上两条实机记录只覆盖「客户端能连上、能列工具」与「传输层应答正确」，
  **不包含**原生审批/评审对话框的点击路径。需要一次有辅助功能授权或人工操作的环境来补：
  打开开关 → 复制片段 → 在 Codex 里 `read_active_selection` → 点「允许」→ 提交替换 →
  点「接受」→ ⌘Z 回退。
- **安装包（而非 dev 构建）**：上述原生验证用的是 `tauri dev` 的调试应用；打包/签名/公证后的
  应用未做同样的联通（两者只差资源加载方式，Rust 侧代码相同）。
- **Windows / Linux**：传输层代码只用 `std::net` 与 `std::fs`，构建路径无平台分支
  （`cargo check --locked --all-targets` 通过），但未在 Windows/Linux 上实机联通。
  `Cloudflare`/远程场景刻意不支持：桥只监听 `127.0.0.1`。
- **其他客户端**（Claude Desktop、Cursor 等）：只按官方 Streamable HTTP 契约实现，
  未逐个实测；本批次以 Codex 为第一验证目标。

## 7. 已知边界与后续

- 应用进程只持有一个本地端点。每次请求固定交给发起时处于焦点的编辑窗，该窗口丢失焦点时作废未完成的应答和授权。
- `documentId` 是会话内随机分配的稳定身份（`doc:<uuid>`），仅用于「还是同一篇吗」的相关性判断：
  它与路径之间没有可推导关系，因此客户端无法用已知路径离线枚举验证；路径本身永不出现在
  工具结果里，展示只用文件名。它不是授权依据（授权另绑代际/版本/范围/原文）。
- 令牌长期复用的代价：能读到令牌的本机进程可以连上端点，且关掉开关也不会轮换令牌。缓解是
  「每次读取仍需人工允许 + 授权范围绑定 + 10 分钟过期」；后续若要收紧，可在设置里加
  「重新生成令牌」而不是引入 OAuth。
- 明确不在本批次范围：块级 Source Peek、内置 AI 改写命令、批量/多文档操作。
