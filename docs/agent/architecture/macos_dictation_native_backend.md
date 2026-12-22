# macOS 听写原生后端、资源生命周期与构建兼容

用途：记录 `apps/desktop/src-tauri/src/dictation/` 的 macOS 听写双路径契约、macOS 26+
SpeechAnalyzer 后端、显式资源下载/取消/预留策略、并发约束，以及构建 SDK 兼容边界。
涉及 `ink_dictation.m`、`ink_dictation_speech.swift`、`build.rs`、`macos.rs`、设置页资源下载时先读本文。

## 1. 运行时双路径（严格分流，不静默回退）

| 系统 | 后端 | 权限与资源 |
| --- | --- | --- |
| macOS < 26 | 既有 `SFSpeechRecognizer` 纯离线路径（`ink_dictation.m` 内 `INKDictationController`） | 保留原 plist 双 usage description、原权限顺序与系统键盘听写不可用引导；不加载 Swift |
| macOS 26+ | 独立 `libink_dictation_speech.dylib`（Swift `SpeechAnalyzer` + `DictationTranscriber`，`.progressiveShortDictation`），`dlopen()` 懒加载 | 只请求麦克风授权，不调用 `SFSpeechRecognizer requestAuthorization`；不回退旧后端/不联网；不引导开启系统键盘听写；模型由系统 `AssetInventory` 管理、不入包 |

- 主可执行文件保持 `LSMinimumSystemVersion 10.13` / 既有 Mach-O minimum，仅弱链接
  `Speech.framework`；`SpeechAnalyzer`/Swift 运行时只存在于 `minos 26.0` 的独立 dylib 中。
  macOS < 26 不会 `dlopen` 它。
- Swift dylib 不使用 macOS 27 专属 `CaptureInputSequenceProvider` / `AnalyzerInputConverter`；
  `AVAudioEngine` tap → `AVAudioConverter` → `AsyncStream<AnalyzerInput>` 注入分析器。
- 新路径状态码与旧路径分离：`localeUnsupported`(11)、`resourcesRequired`(12)、
  `backendUnavailable`(13)、`noAudioDevice`(14)、`resourceDownloadFailed`(15)；状态查询的临时
  失败映射为 `failed`(9)（可重试），不会当作永久不支持。`unavailable`(5) 与 `speechDenied`(3)
  只属于旧路径语义。

## 2. 状态查询与 SpeechAnalyzer prepare

- **被动状态查询只读元数据**：`supportedLocales`、`AssetInventory.status(forModules:)`、
  `installedLocales`、`reservedLocales` 与当前 `reservedLocales`，绝不调用
  `SpeechAnalyzer.prepareToAnalyze`，也绝不触发下载或预留。
- macOS 27 实测 `AssetInventory.status` 可能返回 `.supported` 而 `installedLocales` 已列出
  `zh_CN`/`en_US`：`metadataStatus` 在任一来源表明已安装时返回 `ready`，保持 `zh-CN` 原始
  locale 不回退其他地区；真正可用性由随后的启动 prepare 验证。
- **一次会话只 prepare 一次**：`DictationService::start` 的 preflight 状态检查与 ObjC
  `INKModernStart` 的预检都走元数据；Swift `setup()` 只创建一个 analyzer 并执行一次
  `prepareToAnalyze(in:)`。启动 20s（测试可注入更短）超时会真正 `setupTask.cancel()`、
  停止音频/关闭输入流、调用 analyzer `cancelAndFinishNow()`、阻断迟到事件并只销毁一次。
- 元数据/资源查询与下载使用可取消阻塞辅助 `inkRunCancellableBlocking`：超时取消底层 Task，
  不遗留后台 prepare 叠跑。

## 3. 显式资源下载、取消与预留归属

- 只有设置页**显式启用或切换语言**调用 `dictation_download_resources`；普通状态查询与正文
  长按不调用。每次请求带递增 `requestId`；`dictation_cancel_resource_download(requestId)`
  在关闭开关、切语言、卸载设置页时由前端发送。下载命令默认超时 600s（`timeout_ms` 可注入
  供测试），超时/取消返回可重试错误并唤醒被阻塞的 Rust 工作线程。
- Swift `InkResourceCoordinator`：
  - `InkDownloadRequest` 用独立 condition 保护 `finished/cancelled/terminal/newlyReserved`；
    进度回调期间不持锁，`finish` 等待在途回调结束后才返回 Rust 栈上下文，杜绝 UAF。
  - 取消/超时按请求 id 从活跃表移除、取消监控与 Task、立即结束 App 等待；旧进度回调被抑制。
  - 下载启动时只读元数据；若本 App 已有该 locale 预留则复用（不记为本请求新增）；
    `AssetInventory.reservedLocales` 已包含则视为既有/共享预留（永不释放）；否则调用
    `AssetInventory.reserve(locale:)`，仅当返回 `true` 才记录为“本次新增、归属本 App”。
  - 取消/失败/超时仅在“本次新增”且无其他活跃请求、无活跃会话使用该 locale、且未被
    成功保留时调用 `AssetInventory.release(reservedLocale:)`；若同 locale 的新请求仍活跃则
    不释放（待其结束再判定）；成功的语言保留预留。不会释放启动前已存在/共享的预留。
  - 系统共享下载 `downloadAndInstall()` 可能自动后台重试，无法强制停止；取消/超时只解除
    本 App 的任务/等待并保守释放归属预留，不承诺中止系统侧共享下载。
- **生命周期互斥**：`beginSession(localeKey:)` 先取消本 App 活跃下载（短清理，不等待系统下载
  完成）再建立会话；会话活跃期间新的下载请求返回 `busy`；`endSession` 后才允许新下载。
  普通状态查询不经过该互斥，始终快速。锁顺序固定：`stateLock → request.condition`、
  `reservationGate → stateLock`、`audioControlLock → stateLock → audioLock`；不在持有锁时
  调用外部 C 回调。
- **上下文所有权与迟到回调**：会话事件回调在 `lock` 下以 `activeEventCallbacks` 计数进入，
  `destroyOnce` 只标记待销毁；最后一个回调返回后才在锁外调用 Rust `destroy_callback`
  （恰好一次），重入取消/销毁不等待自身且上下文不会在进入回调前失效。下载进度上下文通过
  独立 Rust `ResourceProgressContext`（`Arc::into_raw` 所有权转移给 native）传递：
  `progress_destroy_callback` 在最后一个在途回调返回后恰好调用一次；取消/超时先置终态并
  解除 App 等待（FFI 可先返回），暂停中的回调仍持有有效 context，返回后才释放，之后不再
  接受新回调。
- **早取消墓碑与有界过期记录**：原生按 `requestId` 记住提前到达的取消与终态 ID
  （`cancelledBeforeRegister`，TTL 600s、最多 256 条 LRU 淘汰）；延迟到达的下载命中墓碑时
  立即以 `cancelled` 返回并销毁进度上下文，重复旧 ID 不会产生孤儿下载。前端请求 ID 由
  21-bit 随机前缀 + 32-bit 随机值组成（稀缺时回退时间戳+计数器），跨组件卸载与 WebView
  重载不重用，不依赖模块级自增计数器。
- `sessionCleanupTasks` 使用带完成自移除的条目表；生产 `endSession` 与测试
  `endSessionAndSettle` 都会 drain 并以弱引用/局部捕获等待在途清理，多次循环不保留已完成
  Task 引用。
- 前端 `DictationSettingsSection` 维护 `activeDownloadRef{requestId,flowId}`，禁用/换语言/
  卸载立即调 `cancelDownloadResources`；迟到 progress/完成/失败均按 flowId 与 requestId
  双重丢弃；超时显示四语言超时文案并保留重试入口。

## 4. 并发、事件与最终片段

- 音频 tap 线程只读 `audioLock` 保护的专用 `acceptingAudio` 标志，不再读取状态字段；
  状态机 `closed/cancelled` 只在 `lock` 内访问。取消先置 `acceptingAudio=false`。
- **AVAudioEngine 串行化与启动超时**：`audioControlLock` 串行化引擎创建/输入格式读取、
  installTap、prepare、start 与 removeTap/stop；setup 在持有该锁的配置段内逐阶段检查
  `setupAborted()`，超时/取消只标记关闭并取消 setup Task/analyzer，不并发触碰引擎；
  `startSync` 等待 setup Task 退出（含同步引擎阻塞阶段），再由 setup 自己 abort 清理，
  最后统一执行一次终态清理/destroy。测试注入 `BlockingAudioEngine` 覆盖 installTap、prepare、
  start 三阶段超时：迟到步骤不会启动/保留引擎、不会发布会话或重复 removeTap/stop/destroy。
- 并发事件/进度回调在锁外调用，回调内可重入取消/释放；`destroyOnce` 与回调完成计数
  协调，保证 Rust context 在回调退出前有效且销毁回调恰好一次。
- 事件投递只在 `lock` 内取回调/context，随后**不持锁**调用 C 回调；Rust `event_callback`
  在回调期间持有临时 `Arc<SessionContext>`，所以回调内可重入 cancel/destroy 不会 UAF 或死锁。
  `destroyOnce()` 保证析构回调只执行一次。
- 最终片段按时间范围合并（`inkMergeFinalSegment`）：从 0 开始的累计修订替换已覆盖前缀；
  不重叠的新片段按序追加；与中间片段重叠的修订保留前缀/后缀并替换重叠片，不重复拼接旧文本。

## 5. 构建兼容、并行安全与测试

- `build.rs` 用 `xcrun swiftc` 编译 arm64+x86_64 universal dylib（`minos 26.0`），ad-hoc
  codesign 后通过 `atomic_publish_file`（同目录唯一临时文件 + 原子 rename）发布到
  `src-tauri/binaries/` 与 `target/debug|release/`，避免并行 cargo/IDE 构建让 Tauri 或测试
  读到部分文件。并发读写完整性有 Rust 单测覆盖。
- **SDK 前置条件与策略**：
  - 当前本机：macOS 27.0（26A428）、SDK 27.3、Swift 6.4.4；CI `macos-latest` 使用
    macOS 26 image + Xcode 26.6（默认 SDK 26.5），可编译该 dylib。
  - 活跃 SDK `< 26` 或 xcrun/swiftc 不可用时：`cargo build` / `cargo test` 等开发/测试
    profile 输出明确 `cargo:warning=SKIPPED ... requires the macOS 26 SDK (Xcode 26 or newer) ...`
    并跳过 dylib；主应用仍编译旧路径，运行时 macOS 26+ 缺 dylib 明确报 `backendUnavailable`
    （不静默回退）。
  - release profile 或显式 `INKPOINT_REQUIRE_MODERN_DICTATION=1`（已写入
    `release-desktop.yml` / `release-beta.yml` 的 macOS 构建步骤）遇到无法编译会直接失败并
    输出 SDK/Xcode 诊断，禁止生产包悄悄缺失模块。
  - 旧 SDK 未在当前机器实机执行（本机仅 SDK 27.3）；策略由 `swift_build_required` /
    `sdk_supports_modern_speech` 单测与构建脚本诊断文本覆盖。
- Swift 可执行测试：`scripts/release/dictation-swift.test.mjs`（已加入 macOS
  `test-release-scripts` 与 `pnpm test:release`）把产品 Swift 源与
  `swift_tests/ink_dictation_speech_tests.swift` 用 `-D INK_DICTATION_SWIFT_TESTS` 编译运行。
  覆盖 locale 匹配、元数据状态（不 prepare/不下载）、下载成功/失败/取消/超时/重试/预留归属、
  取消后新请求共享 locale、下载与开麦互斥与状态查询快速、阻塞任务真取消、最终片段时间范围
  合并、音频转换与能量、prepare 恰好一次、启动超时真取消、可重入取消/单次销毁。
  新增覆盖：暂停进度回调时 timeout/显式 cancel 仍收敛、回调返回后才恰好销毁一次 context；
  暂停事件回调期间取消/释放不阻塞、destroy 在回调退出后调用；早取消/重复 ID/墓碑有界淘汰；
  同步引擎 installTap/prepare/start 超时串行化与单次清理；10 轮下载取消清理引用归零。
  真实模块集成路径需显式 `INKPOINT_SWIFT_REAL_MODULE=1`，使用合成语音文件（`say` 生成，
  非麦克风/非属主声音）与静音文件跑产品 `DictationTranscriber` 管线；本机已装 zh-CN 在
  该开关下实测通过并输出 `REAL_MODULE_SPEECH_FINAL`。普通 CI 不启用该开关，打印明确
  `SKIP_REAL_MODULE: optional real-module integration disabled ...`，不自动下载模型、不录
  麦克风；即使启用后缺 zh-CN 资源也会打印缺失原因跳过。非 macOS/旧 SDK 跳过时同样输出
  明确原因。
