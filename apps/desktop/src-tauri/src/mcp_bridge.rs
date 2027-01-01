//! 本地 MCP 桥（Inkpoint MCP Server）的**传输层**。
//!
//! 职责边界（见 `docs/agent/architecture/local_mcp_bridge.md`）：
//! - Rust 只做本地回环 HTTP 传输：绑定 127.0.0.1、Origin/Host 防 DNS rebinding、Bearer 鉴权、
//!   报文与并发上限、把 JSON-RPC 报文交给主窗口 webview，再把 webview 的应答写回连接。
//! - MCP 协议语义（`initialize` / `tools/list` / `tools/call`）与文档语义（选区、版本、原文、
//!   评审与落地）全部在 TS 层（`apps/desktop/src/mcp/**`），Rust 不解析也不持有文档状态。
//!
//! ## 为什么是手写的极简 HTTP/1.1
//!
//! 目标只有一个客户端、一条路径、一个方法、每条连接一问一答。为一个本地回环端点引入完整
//! HTTP 服务器依赖不值得（仓库依赖策略：能用既有能力就不加新依赖），而仓库里已有同风格先例
//! （`local_ai_runtime::send_localhost_http_request` 手写请求 + `Connection: close`）。
//!
//! 因此这里的解析刻意**只接受最小子集**，其余一律明确拒绝：
//! - 只接受 `POST /mcp`，`Content-Length` 必需，分块传输、keep-alive、SSE、HEAD 都不支持；
//! - 每条连接读一次、写一次、立刻 `shutdown`，没有连接复用状态，也就没有残留连接的泄漏面；
//! - 头/体/并发都有硬上限，读写都有超时——任何一条不满足都返回错误并关闭连接。

use std::{
    collections::HashMap,
    io::{ErrorKind, Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::platform_contract::is_editor_webview;

/// MCP 客户端配置的单一端点路径（Streamable HTTP：POST 与 GET 共用同一路径）。
pub(crate) const MCP_BRIDGE_PATH: &str = "/mcp";
/// Rust → 主窗口 webview 的请求事件名。
pub(crate) const MCP_BRIDGE_REQUEST_EVENT: &str = "md-editor:mcp-bridge-request";
/// 单条 JSON-RPC 报文上限：工具入参是选区文本，远超此值说明客户端用错了端点。
const MAX_BODY_BYTES: usize = 256 * 1024;
/// 请求头上限（含方法行与全部头字段）。
const MAX_HEAD_BYTES: usize = 8 * 1024;
/// 同时处理的连接上限：MCP 客户端只会并发少数调用，超过说明有别的程序在打这个端口。
const MAX_CONCURRENT_CONNECTIONS: usize = 4;
/// 单条连接的头/体读写超时（不含等待用户在 Inkpoint 里审批的时间）。
const CONNECTION_IO_TIMEOUT: Duration = Duration::from_secs(10);
/// 等待 webview 应答的上限。必须**大于** TS 层的人类审批预算（45s），否则传输层会先超时。
const WEBVIEW_TIMEOUT: Duration = Duration::from_secs(55);
/// 接受连接的轮询间隔：非阻塞 accept + 短暂休眠，让停止标志能及时生效。
const ACCEPT_POLL_INTERVAL: Duration = Duration::from_millis(100);

// ---------------------------------------------------------------------------
// 传输层的纯数据结构：可脱离 Tauri 与套接字直接单测
// ---------------------------------------------------------------------------

/// 已解析的入站请求（只保留传输层需要的字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BridgeHttpRequest {
    pub(crate) method: String,
    pub(crate) path: String,
    pub(crate) headers: Vec<(String, String)>,
    /// `Content-Length`；本桥要求必需，缺失即 411（不做分块解码）。
    pub(crate) declared_body_len: Option<usize>,
    pub(crate) body: String,
}

/// 写回连接的最小响应描述。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BridgeHttpResponse {
    pub(crate) status: u16,
    pub(crate) body: String,
    pub(crate) headers: Vec<(String, String)>,
}

impl BridgeHttpResponse {
    fn json(status: u16, body: impl Into<String>) -> Self {
        Self {
            status,
            body: body.into(),
            headers: vec![("content-type".into(), "application/json".into())],
        }
    }

    /// HTTP 层拒绝：同时给出 JSON-RPC 错误体，MCP 客户端据此能看到可读原因。
    fn rejection(status: u16, code: i64, message: &str) -> Self {
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": serde_json::Value::Null,
            "error": { "code": code, "message": message },
        });
        Self::json(status, body.to_string())
    }
}

fn header_value<'a>(request: &'a BridgeHttpRequest, name: &str) -> Option<&'a str> {
    request
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// 恒定时间比较，避免按字节提前返回泄露令牌前缀。
fn token_matches(provided: &str, expected: &str) -> bool {
    let provided = provided.as_bytes();
    let expected = expected.as_bytes();
    if provided.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in provided.iter().zip(expected.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

/// 只依赖请求头的不变量：方法、路径、Host/Origin、鉴权、传输编码。
///
/// 拆成「头」与「体」两段是为了在**读取正文之前**就能拒绝：否则一个未鉴权的连接也能让本进程
/// 分配 256 KiB 缓冲。校验顺序按「越便宜越靠前、越能挡住滥用越靠前」排列。
pub(crate) fn validate_bridge_headers(
    request: &BridgeHttpRequest,
    token: &str,
    port: u16,
) -> Result<(), BridgeHttpResponse> {
    if !request.method.eq_ignore_ascii_case("POST") {
        // 本桥不提供服务端推送流：GET/SSE 明确不支持，客户端应改用 POST 单一应答。
        return Err(BridgeHttpResponse {
            status: 405,
            body: String::new(),
            headers: vec![("allow".into(), "POST".into())],
        });
    }
    if request.path != MCP_BRIDGE_PATH {
        return Err(BridgeHttpResponse::rejection(
            404,
            -32600,
            "Unknown MCP endpoint",
        ));
    }
    // 浏览器发起的跨源请求一定带 Origin；本地 MCP 客户端不带。
    // 直接拒绝任何带 Origin 的请求即可挡住 DNS rebinding（无需维护来源白名单）。
    if header_value(request, "origin").is_some() {
        return Err(BridgeHttpResponse::rejection(
            403,
            -32600,
            "Browser origins are not allowed on the local MCP bridge",
        ));
    }
    let Some(host) = header_value(request, "host") else {
        return Err(BridgeHttpResponse::rejection(
            400,
            -32600,
            "Missing Host header",
        ));
    };
    let loopback_host = format!("127.0.0.1:{port}");
    let loopback_localhost = format!("localhost:{port}");
    if host != loopback_host && host != loopback_localhost {
        return Err(BridgeHttpResponse::rejection(
            403,
            -32600,
            "Unexpected Host header for the local MCP bridge",
        ));
    }
    let Some(authorization) = header_value(request, "authorization") else {
        return Err(BridgeHttpResponse::rejection(
            401,
            -32600,
            "Missing bearer token for the local MCP bridge",
        ));
    };
    let Some(provided) = authorization.strip_prefix("Bearer ") else {
        return Err(BridgeHttpResponse::rejection(
            401,
            -32600,
            "Expected an Authorization: Bearer token",
        ));
    };
    if !token_matches(provided, token) {
        return Err(BridgeHttpResponse::rejection(
            401,
            -32600,
            "Invalid bearer token for the local MCP bridge",
        ));
    }
    Ok(())
}

/// 读正文之前必须先拿到合法长度：缺失即 411（不做分块解码），超限即 413。
pub(crate) fn required_body_length(
    declared_body_len: Option<usize>,
) -> Result<usize, BridgeHttpResponse> {
    let Some(declared) = declared_body_len else {
        // 分块传输会让「先判长度再读」失效，本桥刻意不支持。
        return Err(BridgeHttpResponse::rejection(
            411,
            -32600,
            "The local MCP bridge requires a Content-Length header",
        ));
    };
    if declared > MAX_BODY_BYTES {
        return Err(BridgeHttpResponse::rejection(
            413,
            -32600,
            "MCP payload exceeds the local bridge limit",
        ));
    }
    Ok(declared)
}

/// 正文非空：空报文不可能是合法的 JSON-RPC 消息。
pub(crate) fn validate_body_text(body: &str) -> Result<(), BridgeHttpResponse> {
    if body.trim().is_empty() {
        return Err(BridgeHttpResponse::rejection(
            400,
            -32600,
            "Empty MCP payload",
        ));
    }
    Ok(())
}

/// 完整校验（头 + 体）：适配器与单测共用同一处事实来源。
pub(crate) fn validate_bridge_request(
    request: &BridgeHttpRequest,
    token: &str,
    port: u16,
) -> Result<(), BridgeHttpResponse> {
    validate_bridge_headers(request, token, port)?;
    required_body_length(request.declared_body_len)?;
    validate_body_text(&request.body)
}

/// webview 应答（TS 层给出的 HTTP 状态与可选 JSON 体）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeReply {
    pub(crate) status: u16,
    #[serde(default)]
    pub(crate) body: Option<String>,
}

/// webview 往返的三种结局。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DispatchOutcome {
    Answered(BridgeReply),
    /// 主窗口不存在或事件发不出去：桥接不可用（不是客户端的错）。
    Unavailable,
    /// 主窗口在预算内没有应答（用户在审批对话框里停留过久等）。
    TimedOut,
}

/// 把一次 webview 往返的结局翻译成 HTTP 响应。
pub(crate) fn outcome_to_response(outcome: DispatchOutcome) -> BridgeHttpResponse {
    match outcome {
        DispatchOutcome::Answered(reply) => {
            // 202/204 是「不接受正文」的状态码，只保留状态码本身。
            if reply.status == 202 || reply.status == 204 {
                return BridgeHttpResponse {
                    status: reply.status,
                    body: String::new(),
                    headers: Vec::new(),
                };
            }
            BridgeHttpResponse::json(reply.status, reply.body.unwrap_or_default())
        }
        DispatchOutcome::Unavailable => BridgeHttpResponse::rejection(
            503,
            -32000,
            "Inkpoint is not running with an open editor window",
        ),
        DispatchOutcome::TimedOut => BridgeHttpResponse::rejection(
            504,
            -32000,
            "Inkpoint did not answer the MCP request in time",
        ),
    }
}

/// 状态码 → 原因短语（只覆盖本桥会返回的那些）。
fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        411 => "Length Required",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Internal Server Error",
    }
}

/// 把响应序列化成 HTTP/1.1 报文：`Connection: close` 是契约的一部分。
fn encode_response(response: &BridgeHttpResponse) -> String {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nConnection: close\r\n",
        response.status,
        reason_phrase(response.status)
    );
    for (name, value) in &response.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!("Content-Length: {}\r\n", response.body.len()));
    head.push_str("\r\n");
    head.push_str(&response.body);
    head
}

// ---------------------------------------------------------------------------
// 运行态
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpBridgeStatus {
    pub(crate) running: bool,
    pub(crate) endpoint: Option<String>,
    pub(crate) token: Option<String>,
    pub(crate) error: Option<String>,
}

impl McpBridgeStatus {
    fn stopped() -> Self {
        Self {
            running: false,
            endpoint: None,
            token: None,
            error: None,
        }
    }
}

struct BridgeRuntime {
    port: u16,
    token: String,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

/// 由 Tauri 托管的桥接状态：至多一个运行中的回环服务器 + 待应答的 webview 往返。
#[derive(Default)]
pub(crate) struct McpBridgeState {
    runtime: Mutex<Option<BridgeRuntime>>,
    pending: Mutex<HashMap<u64, (String, mpsc::Sender<BridgeReply>)>>,
    next_request_id: AtomicU64,
}

impl McpBridgeState {
    fn status(&self) -> McpBridgeStatus {
        let runtime = self.runtime.lock().expect("mcp bridge runtime poisoned");
        match runtime.as_ref() {
            Some(runtime) => McpBridgeStatus {
                running: true,
                endpoint: Some(endpoint_url(runtime.port)),
                token: Some(runtime.token.clone()),
                error: None,
            },
            None => McpBridgeStatus::stopped(),
        }
    }

    pub(crate) fn stop(&self) {
        let mut guard = self.runtime.lock().expect("mcp bridge runtime poisoned");
        let Some(runtime) = guard.take() else {
            return;
        };
        runtime.stop.store(true, Ordering::SeqCst);
        // 刻意不 join：接收线程可能正卡在一次 55s 的 webview 往返里，等它会让关闭开关
        // （主线程命令）一起卡住。停止标志让 accept 循环在 100ms 内退出，
        // 下一次启动总是绑定新的临时端口，不存在旧端口复用问题。
        drop(runtime.thread);
        // 关闭桥接后，未完成的往返一并作废：webview 迟到的应答会被丢弃。
        self.pending
            .lock()
            .expect("mcp bridge pending poisoned")
            .clear();
    }
}

pub(crate) fn endpoint_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}{MCP_BRIDGE_PATH}")
}

/// 生成/复用稳定的 Bearer 令牌（令牌文件从创建那一刻就是私有的）。
fn load_or_create_token() -> Result<String, String> {
    let directory = crate::settings::app_data_dir()
        .ok_or_else(|| "Cannot resolve app data directory".to_string())?
        .join("mcp-bridge");
    load_or_create_token_in(&directory)
}

/// 令牌文件内容是否是一个可用令牌（32 字节点随机数的十六进制表示）。
fn is_valid_token(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.len() >= 32
        && trimmed
            .chars()
            .all(|character| character.is_ascii_hexdigit())
}

/// 以「创建即私有」的方式打开令牌文件。
///
/// 刻意不用 `fs::write` + `set_permissions`：那会先按 umask（常见 0644）创建文件，再收紧权限，
/// 中间留了一个可被同机其他进程读走令牌的窗口——而令牌就是端点唯一的机密。
#[cfg(unix)]
fn create_token_file(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

/// Windows 的机密性由用户目录 ACL 决定，行为与之前一致（不引入新的平台分支）。
#[cfg(not(unix))]
fn create_token_file(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

/// 收紧已有令牌文件的权限；失败就返回错误，绝不带着放宽的权限继续启动桥。
#[cfg(unix)]
fn tighten_token_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|error| format!("Cannot restrict permissions of {path:?}: {error}"))
}

#[cfg(not(unix))]
fn tighten_token_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

/// 在指定目录里读回或生成令牌（可单独测试，不依赖真实应用数据目录）。
fn load_or_create_token_in(directory: &Path) -> Result<String, String> {
    std::fs::create_dir_all(directory)
        .map_err(|error| format!("Cannot create {directory:?}: {error}"))?;
    let path = directory.join("token");
    match std::fs::read_to_string(&path) {
        // 已有可用令牌：复用（用户已把它写进客户端配置），但先确认权限是私有的。
        Ok(existing) if is_valid_token(&existing) => {
            tighten_token_permissions(&path)?;
            Ok(existing.trim().to_string())
        }
        // 内容不可用（旧版本残留/被截断）：先删掉再以 0600 重建。
        // 原地覆盖会继承它原本（可能宽松）的权限。
        Ok(_) => {
            std::fs::remove_file(&path)
                .map_err(|error| format!("Cannot replace {path:?}: {error}"))?;
            write_new_token(&path)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => write_new_token(&path),
        Err(error) => Err(format!("Cannot read {path:?}: {error}")),
    }
}

fn write_new_token(path: &Path) -> Result<String, String> {
    let token = generate_token();
    let mut file = create_token_file(path)
        .map_err(|error| format!("Cannot create {path:?} with private permissions: {error}"))?;
    file.write_all(token.as_bytes())
        .map_err(|error| format!("Cannot write {path:?}: {error}"))?;
    Ok(token)
}

/// 32 字节随机数的十六进制表示。
fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    #[cfg(unix)]
    {
        if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
            if file.read_exact(&mut bytes).is_ok() {
                return to_hex(&bytes);
            }
        }
    }
    // Windows 与极端降级路径：没有 OS 随机源时退化为「时间 + pid + 随机状态」哈希，
    // 仍然不可预测到足以防止同机猜测（令牌只在本机回环上使用）。
    use sha2::{Digest, Sha256};
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or_default(),
    );
    hasher.write_u32(std::process::id());
    let seed = hasher.finish();
    let mut digest = Sha256::new();
    digest.update(seed.to_le_bytes());
    digest.update(std::thread::current().name().unwrap_or("").as_bytes());
    digest.update(seed.rotate_left(17).to_le_bytes());
    bytes.copy_from_slice(&digest.finalize()[..32]);
    to_hex(&bytes)
}

fn to_hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push_str(&format!("{byte:02x}"));
    }
    output
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

/// 启动（或复用）本地 MCP 桥。幂等：重复调用返回同一端口与令牌。
fn start_mcp_bridge(
    app: AppHandle,
    state: State<'_, McpBridgeState>,
) -> Result<McpBridgeStatus, String> {
    let mut guard = state.runtime.lock().map_err(|error| error.to_string())?;
    if guard.is_some() {
        drop(guard);
        return Ok(state.status());
    }
    let token = load_or_create_token()?;
    let listener = TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
        .map_err(|error| format!("Cannot bind the local MCP bridge: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Cannot configure the local MCP bridge: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Cannot read the local MCP bridge address: {error}"))?
        .port();

    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);
    let app_handle = app.clone();
    let token_for_thread = token.clone();
    let thread = std::thread::Builder::new()
        .name("inkpoint-mcp-bridge".into())
        .spawn(move || serve_loop(listener, app_handle, token_for_thread, port, stop_flag))
        .map_err(|error| format!("Cannot start the local MCP bridge thread: {error}"))?;

    *guard = Some(BridgeRuntime {
        port,
        token,
        stop,
        thread: Some(thread),
    });
    drop(guard);
    Ok(state.status())
}

/// The committed application setting owns the one native bridge.
pub(crate) fn sync_bridge_setting(app: &AppHandle, settings: &crate::settings::AppSettings) {
    let enabled = settings
        .mcp_bridge
        .as_ref()
        .and_then(|bridge| bridge.get("enabled"))
        .and_then(serde_json::Value::as_bool)
        == Some(true);
    let state = app.state::<McpBridgeState>();
    if enabled {
        if let Err(error) = start_mcp_bridge(app.clone(), state) {
            eprintln!("Failed to start the MCP bridge: {error}");
        }
    } else {
        state.stop();
    }
}

pub(crate) fn abandon_window_requests(app: &AppHandle, label: &str) {
    if let Some(state) = app.try_state::<McpBridgeState>() {
        if let Ok(mut pending) = state.pending.lock() {
            pending.retain(|_, (owner, _)| owner != label);
        }
    }
}

/// 读取当前桥接状态（设置页展示端点与令牌）。
#[tauri::command]
pub(crate) fn mcp_bridge_status(state: State<'_, McpBridgeState>) -> McpBridgeStatus {
    state.status()
}

/// 主窗口 webview 对某个往返的应答。
#[tauri::command]
pub(crate) fn mcp_bridge_respond(
    window: tauri::WebviewWindow,
    state: State<'_, McpBridgeState>,
    request_id: u64,
    response: BridgeReply,
) -> bool {
    let mut pending = state.pending.lock().expect("mcp bridge pending poisoned");
    if !pending
        .get(&request_id)
        .is_some_and(|(label, _)| label == window.label())
    {
        return false;
    }
    pending
        .remove(&request_id)
        .is_some_and(|(_, sender)| sender.send(response).is_ok())
}

// ---------------------------------------------------------------------------
// 回环服务器（std::net）
// ---------------------------------------------------------------------------

fn serve_loop(
    listener: TcpListener,
    app: AppHandle,
    token: String,
    port: u16,
    stop: Arc<AtomicBool>,
) {
    let active = Arc::new(AtomicUsize::new(0));
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                if active.load(Ordering::SeqCst) >= MAX_CONCURRENT_CONNECTIONS {
                    // 超并发直接拒绝：多半不是 MCP 客户端，避免把线程耗尽。
                    reject_busy_connection(stream);
                    continue;
                }
                active.fetch_add(1, Ordering::SeqCst);
                let app_handle = app.clone();
                let token = token.clone();
                let active_guard = Arc::clone(&active);
                let spawned = std::thread::Builder::new()
                    .name("inkpoint-mcp-connection".into())
                    .spawn(move || {
                        handle_connection(stream, &app_handle, &token, port);
                        active_guard.fetch_sub(1, Ordering::SeqCst);
                    });
                if spawned.is_err() {
                    active.fetch_sub(1, Ordering::SeqCst);
                }
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(ACCEPT_POLL_INTERVAL);
            }
            Err(error) => {
                eprintln!("[MCP] Bridge listener stopped: {error}");
                break;
            }
        }
    }
}

fn reject_busy_connection(mut stream: TcpStream) {
    let _ = stream.set_write_timeout(Some(CONNECTION_IO_TIMEOUT));
    let response = BridgeHttpResponse::rejection(503, -32000, "The local MCP bridge is busy");
    let _ = stream.write_all(encode_response(&response).as_bytes());
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// 一条连接：读一次请求 → 校验 → webview 往返 → 写一次响应 → 关闭。
fn handle_connection(mut stream: TcpStream, app: &AppHandle, token: &str, port: u16) {
    let _ = stream.set_read_timeout(Some(CONNECTION_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(CONNECTION_IO_TIMEOUT));

    let response = match read_request(&mut stream, token, port) {
        Err(rejection) => rejection,
        Ok(request) => match validate_bridge_request(&request, token, port) {
            Err(rejection) => rejection,
            Ok(()) => outcome_to_response(dispatch_to_webview(app, &request.body)),
        },
    };
    let _ = stream.write_all(encode_response(&response).as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

/// 读取请求头与（已校验长度的）正文。
///
/// 头部读取有独立上限，正文长度超过上限时**不读正文**直接拒绝，避免为陌生连接分配大缓冲。
fn read_request(
    stream: &mut TcpStream,
    token: &str,
    port: u16,
) -> Result<BridgeHttpRequest, BridgeHttpResponse> {
    let (head, pending_body) = read_head(stream)?;
    let (method, path, headers) = parse_head(&head)?;
    let mut request = BridgeHttpRequest {
        method,
        path,
        headers,
        declared_body_len: None,
        body: String::new(),
    };
    request.declared_body_len = header_value(&request, "content-length")
        .and_then(|value| value.trim().parse::<usize>().ok());
    if header_value(&request, "transfer-encoding").is_some() {
        // 分块传输与「先判长度」互斥；本桥明确不支持（客户端应改用 Content-Length）。
        request.declared_body_len = None;
    }

    // 先做只依赖头的校验（含鉴权）与长度判定：未通过就不读正文。
    validate_bridge_headers(&request, token, port)?;
    let declared = required_body_length(request.declared_body_len)?;
    let body = read_body(stream, declared, pending_body)?;
    validate_body_text(&body)?;
    request.body = body;
    Ok(request)
}

fn read_head(stream: &mut TcpStream) -> Result<(String, Vec<u8>), BridgeHttpResponse> {
    let mut buffer: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(position) = find_head_end(&buffer) {
            let head = String::from_utf8_lossy(&buffer[..position]).to_string();
            let rest = buffer[position + 4..].to_vec();
            return Ok((head, rest));
        }
        if buffer.len() > MAX_HEAD_BYTES {
            return Err(BridgeHttpResponse::rejection(
                431,
                -32600,
                "MCP request headers are too large",
            ));
        }
        match stream.read(&mut chunk) {
            Ok(0) => {
                return Err(BridgeHttpResponse::rejection(
                    400,
                    -32600,
                    "Client closed the connection before sending MCP headers",
                ));
            }
            Ok(read) => buffer.extend_from_slice(&chunk[..read]),
            Err(error) => {
                return Err(BridgeHttpResponse::rejection(
                    400,
                    -32600,
                    &format!("Cannot read MCP headers: {error}"),
                ));
            }
        }
    }
}

fn find_head_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

/// 解析后的请求行与头字段。
type ParsedHead = (String, String, Vec<(String, String)>);

fn parse_head(head: &str) -> Result<ParsedHead, BridgeHttpResponse> {
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();
    if method.is_empty() || path.is_empty() {
        return Err(BridgeHttpResponse::rejection(
            400,
            -32600,
            "Malformed MCP request line",
        ));
    }
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(BridgeHttpResponse::rejection(
                400,
                -32600,
                "Malformed MCP request header",
            ));
        };
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
    Ok((method, path, headers))
}

fn read_body(
    stream: &mut TcpStream,
    declared: usize,
    pending: Vec<u8>,
) -> Result<String, BridgeHttpResponse> {
    let mut body = pending;
    if body.len() > declared {
        body.truncate(declared);
    }
    while body.len() < declared {
        let mut chunk = [0u8; 4096];
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => body.extend_from_slice(&chunk[..read]),
            Err(error) => {
                return Err(BridgeHttpResponse::rejection(
                    400,
                    -32600,
                    &format!("Cannot read MCP payload: {error}"),
                ));
            }
        }
    }
    Ok(String::from_utf8_lossy(&body).to_string())
}

/// 把一条 JSON-RPC 报文交给主窗口 webview，并在预算内等待应答。
///
/// 传输层不关心报文内容：MCP 语义、授权范围与文档状态都在 TS 层。
fn dispatch_to_webview(app: &AppHandle, body: &str) -> DispatchOutcome {
    let Some(state) = app.try_state::<McpBridgeState>() else {
        return DispatchOutcome::Unavailable;
    };
    if app.state::<crate::app_exit::AppExit>().active() {
        return DispatchOutcome::Unavailable;
    }
    let Some(window) = app
        .webview_windows()
        .into_values()
        .find(|window| is_editor_webview(window.label()) && window.is_focused().unwrap_or(false))
    else {
        return DispatchOutcome::Unavailable;
    };

    let request_id = state.next_request_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (sender, receiver) = mpsc::channel::<BridgeReply>();
    state
        .pending
        .lock()
        .expect("mcp bridge pending poisoned")
        .insert(request_id, (window.label().to_owned(), sender));

    let payload = serde_json::json!({ "requestId": request_id, "body": body });
    if let Err(error) = app.emit_to(
        tauri::EventTarget::webview_window(window.label()),
        MCP_BRIDGE_REQUEST_EVENT,
        payload,
    ) {
        state
            .pending
            .lock()
            .expect("mcp bridge pending poisoned")
            .remove(&request_id);
        eprintln!("[MCP] Cannot deliver request to the editor window: {error}");
        return DispatchOutcome::Unavailable;
    }

    match receiver.recv_timeout(WEBVIEW_TIMEOUT) {
        Ok(reply) => DispatchOutcome::Answered(reply),
        Err(mpsc::RecvTimeoutError::Disconnected) => DispatchOutcome::Unavailable,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            state
                .pending
                .lock()
                .expect("mcp bridge pending poisoned")
                .remove(&request_id);
            DispatchOutcome::TimedOut
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn header_pairs(token: &str) -> Vec<(String, String)> {
        vec![
            ("host".into(), "127.0.0.1:4567".into()),
            ("authorization".into(), format!("Bearer {token}")),
            ("content-type".into(), "application/json".into()),
        ]
    }

    fn request_with(token: &str, mutate: impl FnOnce(&mut BridgeHttpRequest)) -> BridgeHttpRequest {
        let mut request = BridgeHttpRequest {
            method: "POST".into(),
            path: MCP_BRIDGE_PATH.into(),
            headers: header_pairs(token),
            declared_body_len: Some(2),
            body: "{}".into(),
        };
        mutate(&mut request);
        request
    }

    #[test]
    fn accepts_a_well_formed_request() {
        let token = "a".repeat(64);
        let request = request_with(&token, |_| {});
        assert_eq!(validate_bridge_request(&request, &token, 4567), Ok(()));
    }

    #[test]
    fn rejects_non_post_methods_with_allow_header() {
        let token = "b".repeat(64);
        let request = request_with(&token, |request| request.method = "GET".into());
        let rejection = validate_bridge_request(&request, &token, 4567).expect_err("GET must fail");
        assert_eq!(rejection.status, 405);
        assert!(rejection.body.is_empty());
        assert_eq!(rejection.headers, vec![("allow".into(), "POST".into())]);
    }

    #[test]
    fn rejects_unknown_path() {
        let token = "c".repeat(64);
        let request = request_with(&token, |request| request.path = "/other".into());
        assert_eq!(
            validate_bridge_request(&request, &token, 4567)
                .expect_err("unknown path")
                .status,
            404
        );
    }

    #[test]
    fn rejects_browser_origins_for_dns_rebinding_safety() {
        let token = "d".repeat(64);
        let request = request_with(&token, |request| {
            request
                .headers
                .push(("origin".into(), "https://evil.example".into()));
        });
        assert_eq!(
            validate_bridge_request(&request, &token, 4567)
                .expect_err("origin must fail")
                .status,
            403
        );
    }

    #[test]
    fn rejects_foreign_host_headers() {
        let token = "e".repeat(64);
        let request = request_with(&token, |request| {
            request.headers[0] = ("host".into(), "attacker.example:4567".into());
        });
        assert_eq!(
            validate_bridge_request(&request, &token, 4567)
                .expect_err("host must fail")
                .status,
            403
        );
    }

    #[test]
    fn rejects_missing_and_invalid_tokens() {
        let token = "f".repeat(64);
        let missing = request_with(&token, |request| {
            request.headers.retain(|(name, _)| name != "authorization");
        });
        assert_eq!(
            validate_bridge_request(&missing, &token, 4567)
                .expect_err("missing token")
                .status,
            401
        );

        let wrong = request_with(&token, |request| {
            request.headers[1] = ("authorization".into(), format!("Bearer {}", "0".repeat(64)));
        });
        assert_eq!(
            validate_bridge_request(&wrong, &token, 4567)
                .expect_err("wrong token")
                .status,
            401
        );

        let wrong_scheme = request_with(&token, |request| {
            request.headers[1] = ("authorization".into(), token.clone());
        });
        assert_eq!(
            validate_bridge_request(&wrong_scheme, &token, 4567)
                .expect_err("scheme")
                .status,
            401
        );
    }

    #[test]
    fn rejects_oversized_and_empty_payloads_and_missing_length() {
        let token = "g".repeat(64);
        let oversized = request_with(&token, |request| {
            request.declared_body_len = Some(MAX_BODY_BYTES + 1)
        });
        assert_eq!(
            validate_bridge_request(&oversized, &token, 4567)
                .expect_err("oversized")
                .status,
            413
        );

        let empty = request_with(&token, |request| request.body = "   ".into());
        assert_eq!(
            validate_bridge_request(&empty, &token, 4567)
                .expect_err("empty")
                .status,
            400
        );

        let chunked = request_with(&token, |request| request.declared_body_len = None);
        assert_eq!(
            validate_bridge_request(&chunked, &token, 4567)
                .expect_err("chunked")
                .status,
            411
        );
    }

    #[test]
    fn round_trips_webview_replies() {
        let answered = outcome_to_response(DispatchOutcome::Answered(BridgeReply {
            status: 200,
            body: Some("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}".into()),
        }));
        assert_eq!(answered.status, 200);
        assert_eq!(
            answered.headers,
            vec![("content-type".to_string(), "application/json".to_string())]
        );
        let encoded = encode_response(&answered);
        assert!(encoded.contains(&format!("Content-Length: {}", answered.body.len())));
        assert!(encoded.ends_with(&answered.body));

        let accepted = outcome_to_response(DispatchOutcome::Answered(BridgeReply {
            status: 202,
            body: None,
        }));
        assert_eq!(accepted.status, 202);
        assert!(accepted.body.is_empty());
        assert!(accepted.headers.is_empty());
        let encoded = encode_response(&accepted);
        assert!(encoded.starts_with("HTTP/1.1 202 Accepted\r\n"));
        assert!(encoded.contains("Connection: close"));
        assert!(encoded.contains("Content-Length: 0"));

        assert_eq!(
            outcome_to_response(DispatchOutcome::Unavailable).status,
            503
        );
        assert_eq!(outcome_to_response(DispatchOutcome::TimedOut).status, 504);
    }

    #[test]
    fn token_comparison_is_exact() {
        assert!(token_matches("abc", "abc"));
        assert!(!token_matches("abc", "abd"));
        assert!(!token_matches("ab", "abc"));
    }

    #[test]
    fn generated_tokens_are_hex_and_unique() {
        let first = generate_token();
        let second = generate_token();
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|value| value.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    /// 每个用例独占一个临时目录：令牌文件的行为（创建/复用/权限）都在真实文件系统上验证。
    fn temp_token_dir(name: &str) -> std::path::PathBuf {
        let directory =
            std::env::temp_dir().join(format!("md-editor-mcp-token-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        directory
    }

    #[cfg(unix)]
    fn token_mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o777
    }

    #[test]
    fn creates_token_file_with_private_permissions() {
        let directory = temp_token_dir("create");
        let token = load_or_create_token_in(&directory).expect("token");
        assert!(is_valid_token(&token));
        let path = directory.join("token");
        assert_eq!(std::fs::read_to_string(&path).expect("token file"), token);
        #[cfg(unix)]
        assert_eq!(token_mode(&path), 0o600, "token must be created private");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn reuses_existing_token_and_tightens_loose_permissions() {
        let directory = temp_token_dir("reuse");
        std::fs::create_dir_all(&directory).expect("directory");
        let path = directory.join("token");
        let existing = "a".repeat(64);
        std::fs::write(&path, &existing).expect("token file");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644))
                .expect("widen for the fixture");
        }

        // 令牌跨启动复用（用户已把它写进客户端配置），但权限必须先收回来。
        assert_eq!(
            load_or_create_token_in(&directory).expect("token"),
            existing
        );
        #[cfg(unix)]
        assert_eq!(token_mode(&path), 0o600);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn replaces_unusable_token_file_instead_of_inheriting_its_permissions() {
        let directory = temp_token_dir("replace");
        std::fs::create_dir_all(&directory).expect("directory");
        let path = directory.join("token");
        std::fs::write(&path, "not-a-token").expect("token file");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644))
                .expect("widen for the fixture");
        }

        let token = load_or_create_token_in(&directory).expect("token");
        assert!(is_valid_token(&token));
        assert_eq!(std::fs::read_to_string(&path).expect("token file"), token);
        #[cfg(unix)]
        assert_eq!(
            token_mode(&path),
            0o600,
            "rewritten token must not inherit 0644"
        );
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn finds_head_end() {
        assert_eq!(
            find_head_end(b"GET / HTTP/1.1\r\nA: b\r\n\r\nrest"),
            Some(20)
        );
        assert_eq!(find_head_end(b"GET / HTTP/1.1\r\nA: b\r\n"), None);
    }

    /// 真实回环连接上的握手：鉴权失败、成功、以及分块传输被拒绝。
    ///
    /// 所有读写都带超时，并且服务端在应答后立即关闭连接 —— 测试不可能再挂住套件。
    #[test]
    fn serves_over_real_loopback_http() {
        let listener =
            TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0)).expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let token = "h".repeat(64);
        let token_for_server = token.clone();
        let worker = std::thread::spawn(move || {
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let response = match read_request(&mut stream, &token_for_server, port) {
                    Err(rejection) => rejection,
                    Ok(_request) => outcome_to_response(DispatchOutcome::Answered(BridgeReply {
                        status: 200,
                        body: Some("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}".into()),
                    })),
                };
                let _ = stream.write_all(encode_response(&response).as_bytes());
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
        });

        let unauthorized = raw_post(port, None, None, "{}");
        assert!(unauthorized.starts_with("HTTP/1.1 401"), "{unauthorized:?}");

        let authorized = raw_post(port, Some(&token), None, "{\"jsonrpc\":\"2.0\",\"id\":1}");
        assert!(authorized.starts_with("HTTP/1.1 200"), "{authorized:?}");
        assert!(authorized.contains("\"id\":1"));

        let chunked = raw_post(port, Some(&token), Some("chunked"), "{}");
        assert!(chunked.starts_with("HTTP/1.1 411"), "{chunked:?}");
        worker.join().expect("server thread");
    }

    /// 客户端：显式 `Connection: close` + 读超时 + 读到 EOF，避免 HTTP/1.1 keep-alive 死等。
    fn raw_post(port: u16, token: Option<&str>, encoding: Option<&str>, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect loopback");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("read timeout");
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .expect("write timeout");

        let mut head =
            format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
        if let Some(token) = token {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        let payload = match encoding {
            Some("chunked") => {
                head.push_str("Transfer-Encoding: chunked\r\n");
                format!("{}\r\n{body}\r\n0\r\n\r\n", hex_len(body.len()))
            }
            _ => {
                head.push_str(&format!(
                    "Content-Type: application/json\r\nContent-Length: {}\r\n",
                    body.len()
                ));
                body.to_string()
            }
        };
        head.push_str("\r\n");
        stream
            .write_all(format!("{head}{payload}").as_bytes())
            .expect("write request");
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        response
    }

    fn hex_len(length: usize) -> String {
        format!("{length:x}")
    }
}
