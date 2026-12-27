# 桌面工作区正文搜索 A2 验证记录

基线为 `main` 的 `4b0ab9bb2340bd0ab67d031467203ab5b508034b`。B1 可从 `5b3b6407a1355b935f396be3dca83196f99649ec` 获取首个接口提交，接入时使用分支的最终版本。[接口与调用示例](../architecture/desktop_workspace_text_search.md)

## 合成性能

实测机器为 Apple M1 Pro / 16 GiB / macOS 27.0，Node 24.16.0，Rust 1.96.0。每 250 个文件包含一个 1.5 MiB 大文件和一个 3 MiB 超限文件，其余为 16 KiB。TypeScript 基准使用混合 Markdown / MDX、中文、emoji、CRLF 和稀疏命中。本地临时目录的测试文件在运行后清理。

| 指标 | 1,000 份 | 10,000 份 |
| --- | ---: | ---: |
| 生成规模 | 35,127,296 字节 | 351,272,960 字节 |
| 实读规模 | 22,544,384 字节 | 225,443,840 字节 |
| 1.5 MiB 文件 / 超限文件 / 命中文档 | 4 / 4 / 10 | 40 / 40 / 100 |
| 引擎首次完整扫描 | 104.04 ms | 977.60 ms |
| 首个命中批次 | 4.60 ms | 20.59 ms |
| 模拟输入交付延迟 P95 / 最大值 | 0.00 / 2.35 ms | 0.00 / 0.00 ms |
| 启动替换查询同步耗时 P95 | 0.17 ms | 0.14 ms |
| Node 进程 RSS 基线 / 扫描峰值 / 全场景峰值 | 106.20 / 116.13 / 126.45 MiB | 158.59 / 195.64 / 195.64 MiB |
| 等待取消结果 / 六个读取额度完全释放 | 0.08 / 0.42 ms | 0.07 / 0.34 ms |
| 取消后迟到批次 | 0 | 0 |
| Rust 原生限量读取时间，调试构建六线程 | 302.88 ms | 2,563.81 ms |

TypeScript 数值为同一 Vitest 进程内依次执行的两个样本。首次扫描包含树索引建立、Node 本地盘逐文件读取、SHA-256、解码、匹配和组装，计时从新服务首次查询开始。文件刚生成，系统页缓存可能已有数据。输入以 16 ms 间隔换词 24 次；交付延迟是定时器晚于预期的时长，向下裁到 0 并保留两位小数。RSS 每 4 ms 及批次回调采样，包含 Vitest 和运行时。取消计时分别观测逻辑完成和原始读取完成。第一次试跑的 10,000 份扫描为 1,657.29 ms，模拟输入交付 P95 为 2.62 ms。

Rust 测试在同样大小和分布的另一组合成文件上直接调用生产限量读取函数。计时包含实际句柄检查、读盘、UTF-8 验证和版本生成。两项基准独立测量，真实 Tauri IPC 往返和生产面板输入延迟待 B1 接入后测量。

```sh
WORKSPACE_SEARCH_BENCH=1 pnpm --filter @md-editor/desktop test tests/app/search/workspace-search.perf.test.ts
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib workspace_search_bench_native_reader -- --ignored --nocapture
```

## 复验范围

- macOS 原生用例覆盖上限恰好、增长时多读一字节、越界符号链接、普通文件限定、非法 UTF-8、文件缩小及替换。
- TypeScript 用例覆盖范围、命中、实时稿优先、切根、改名、另存、连续取消、重新打开后的共享并发、外改后复核和问题计数。驱动器、UNC 路径和 POSIX 路径在合成树上演练。
- Chromium 与 WebKit 通过隔离桌面构建点击真实文件树、向编辑器输入文本并检查 DOM，再调用搜索服务核对实时稿、磁盘及资源排除。截图由 Playwright 写入各自的 `apps/desktop/test-results` 目录。Windows/Linux 真机、安装包与 B1 的实际搜索面板留在后续复验。

```sh
pnpm --filter @md-editor/desktop test tests/app/search/workspace-search.test.ts
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib workspace_search
CI=1 PLAYWRIGHT_RETRIES=0 pnpm --filter @md-editor/desktop test:browser workspace-text-search.spec.ts --workers=1
CI=1 pnpm --filter @md-editor/desktop exec playwright test --config playwright.webkit.config.ts workspace-text-search.spec.ts --workers=1 --retries=0
```

## 仓库校验

- `pnpm lint` 和 `pnpm typecheck` 通过。桌面前端用 `env -u SENTRY_AUTH_TOKEN pnpm --filter @md-editor/desktop build` 本地构建，原生用 `cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` 构建。
- 全仓测试首轮有一项侧栏动画计时用例失败，单文件复验通过。以 `VITEST_MAX_FORKS=2 VITEST_MIN_FORKS=1 npm_config_workspace_concurrency=2 pnpm test` 复跑时，工作区单测、发布脚本、结构、风格评估、包体与公开包检查均通过。末尾的文档扫描对文件快照的旧措辞报错，更新措辞后单独运行 `pnpm test:docs` 通过。
- macOS Rust 库套件复测通过 336 项。运行命令为 `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- --skip text_substitutions::tests::writes_disabled_flags_into_app_user_defaults`，跳过 AppKit 偏好写入测试。
