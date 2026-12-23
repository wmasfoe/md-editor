# Inkpoint 隐私说明

Inkpoint 是一款本地优先的 Markdown 编辑器。你的文档始终保存在自己的设备上，不会被上传到任何服务器。

以下是 Inkpoint 会产生网络请求的全部场景，以及每次请求会发送哪些信息。


## 一、应用内自动更新检查

Inkpoint 会定期检查是否有新版本可用（可在设置中关闭）。

- 请求地址：download.jiaqi.im（我们自己的 Cloudflare CDN），失败时回退到 GitHub
- 发送信息：当前 App 版本号
- 返回信息：最新版本号、更新包下载地址、更新日志
- 触发条件：应用启动时，或手动点击"检查更新"
- 如何关闭：设置 - 关闭"自动检查更新"

更新包下载完成后，由 Tauri 框架自动验证签名并安装，整个过程不发送任何额外数据。


## 二、错误上报

当应用发生崩溃或未处理的 JavaScript 异常时，会将错误信息发送到 Sentry（第三方错误监控平台）。默认开启，可在设置中关闭。

- 请求地址：sentry.io（Sentry 服务）
- 发送信息：
  - 错误类型和堆栈信息（用于定位代码问题）
  - 操作系统类型和版本（如 macOS 15.0、Windows 11）
  - App 版本号（如 0.10.4）
  - 设备架构（如 arm64、x86_64）
- 不发送的信息：
  - 你的文档内容
  - IP 地址（已关闭 Sentry 的 IP 采集）
  - 文件名或文件路径
  - 任何可识别个人身份的信息
- 如何关闭：设置 - 取消勾选"启用匿名错误上报"


## 三、安装包下载

当你从官网或安装脚本下载 Inkpoint 时，下载请求会经过我们的 CDN（download.jiaqi.im）。

- 请求地址：download.jiaqi.im（Cloudflare Worker + R2）
- 记录信息：
  - 下载的文件名和版本号
  - 平台类型（从文件名推断，如 macOS ARM64、Windows x64）
  - 下载来源（官网点击、应用内更新、终端脚本、直接访问）
  - 请求来源国家（由 Cloudflare 根据 IP 自动识别的国家代码，如 CN、US）
  - User-Agent（浏览器或终端标识）
- 不记录的信息：
  - 客户端 IP 地址
  - Cookie 或任何会话标识
  - 任何可关联到具体用户的数据

防刷量机制：同一 IP 同一天对同一版本的下载只记录一次。实现方式是对客户端 IP 做 HMAC-SHA256 哈希（加盐），只存储哈希值，不存储原始 IP。哈希值每天自动过期。


## 四、官网页面访问

访问 inkpoint 官网（editor.jiaqi.im，历史域名 editor.justdev.cn 自动重定向至此）时，由 Vercel 托管，会记录标准的访问日志。这部分由 Vercel 平台管理，不在 Inkpoint 应用范围内。


## 五、本地 AI 运行时与模型下载

本地 AI 模式按需使用本地推理运行时（llama.cpp 的 llama-server）与模型权重。相关网络请求独立于应用更新，仅在以下场景发起。


### 1. 本地推理运行时

- 请求地址：download.jiaqi.im（我们自己的 Cloudflare CDN，由分发 Worker 提供）
  - https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json（运行时清单）
  - https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig（清单签名）
  - https://download.jiaqi.im/inkpoint/ai/runtime/<运行时版本>/<平台归档>.tar.gz（当前平台归档）
  - 下载器只允许访问 https://download.jiaqi.im（HTTPS、443 端口、不带凭据），最多跟随 5 次同源重定向
- 触发时机：
  - 打开设置页读取本地 AI 运行时状态时，若本次运行中还没有 5 分钟内的清单缓存，会拉取清单与签名以确认可用版本
  - 点击运行时区域的"检查更新"时，立即重新拉取清单与签名
  - 在设置草稿中把"本地 AI"开关从关闭切到开启，且当前平台尚未安装运行时（仅桌面端），会自动下载一次；取消、按 Esc 或关闭设置窗口会中止这次草稿自动下载，保存设置后下载继续；手动取消后本次设置会话不再自动重试
  - 点击下载或更新运行时，会在拉取并校验清单后下载当前平台归档
- 发送信息：标准 HTTPS 请求信息，包括 IP 地址、User-Agent（Inkpoint/<App 版本号>），断点续传时附带 Range 请求头；不发送账号、文档内容或文件路径
- 校验：清单先通过 minisign 验签再解析（与自动更新共用公钥）；归档按清单校验体积与 SHA-256
- 分发 Worker 行为：只从 Cloudflare R2 读取固定的 inkpoint/ai/runtime/... 对象，不回源 GitHub、不代理任意 URL；运行时下载不计入桌面安装包下载统计，不写入"三、安装包下载"所述的下载统计数据库


### 2. 本地 AI 模型

- 请求地址：
  - 模型清单：按顺序尝试以下 GitHub 地址，直到成功解析（通过 HTTPS 拉取，没有签名校验）
    - https://github.com/inkpoint-editor/md-editor-models/releases/latest/download/manifest.json
    - https://github.com/inkpoint-editor/md-editor-models/releases/download/v1.4.0/manifest.json
    - https://raw.githubusercontent.com/inkpoint-editor/md-editor-models/master/manifest.json
    - https://raw.githubusercontent.com/inkpoint-editor/md-editor-models/main/manifest.json
  - 模型权重与 LoRA 适配器：地址由模型清单给出，下载器不限制清单指定的主机；内置清单当前指向：
    - Lite 档基础权重与 LoRA 适配器：GitHub Releases（github.com/inkpoint-editor/md-editor-models/releases/download/v1.4.0/...）
    - Standard 档基础权重：Hugging Face（huggingface.co/unsloth/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q8_0.gguf）
  - 下载由系统 curl 执行并跟随 302 跳转，实际会访问 GitHub / Hugging Face 或其存储、CDN 域名；如果本机已有缓存的远端模型清单，下载地址以清单内容为准
- 触发时机：
  - 模型清单：仅当你在本地模型区域手动点击"检查更新"时拉取；成功后会缓存到本机供后续解析模型使用
  - 模型权重：仅当你手动点击下载或更新模型时下载，不会自动下载
- 发送信息：标准 HTTPS 请求信息，包括 IP 地址与 curl 的默认 User-Agent；不发送账号、文档内容或文件路径
- 校验：清单提供 SHA-256 时，下载完成后按该值校验权重文件（内置清单的权重均提供 SHA-256）；远端清单条目缺少 SHA-256 时不会校验
- 说明：内置清单中的模型权重直接从 GitHub / Hugging Face 下载，不经过 download.jiaqi.im；远端模型清单没有签名校验，其内容会决定后续下载地址与校验值，缓存后可能指向其他主机；GitHub 与 Hugging Face 自身的访问日志按各自政策处理


## 六、其他说明

- Inkpoint 不会读取或上传你的文档、笔记、图片等任何本地文件
- Inkpoint 不会追踪你的编辑行为、打开记录或搜索历史
- Inkpoint 不包含广告、用户追踪脚本或行为分析 SDK
- MDX 组件在本地沙箱中渲染，不会向外部发送请求
- 本地 AI 模式的推理在本机回环地址（127.0.0.1）上的 llama-server 进程中完成，推理过程不产生网络请求；该模式所需的运行时归档固定来自 download.jiaqi.im，模型权重地址由模型清单给出（当前内置清单位于 GitHub 与 Hugging Face），这些地址不取决于你配置的 AI 服务提供商
- 云端 AI 模式（启用后）的 AI 请求发送到你配置的 AI 服务提供商（OpenAI、Anthropic、Google Gemini，或自定义 Base URL 的兼容服务），请求地址与数据处理取决于该提供商，不在本文讨论范围


## 七、数据存储位置

- 你的文档：本地设备
- 本地 AI 运行时与模型文件：本地设备（应用数据目录下的 ai/runtime 与 ai/models）
- 错误上报数据：Sentry 服务器（美国）
- 下载统计数据：Cloudflare D1（全球边缘数据库，仅含聚合统计，不含个人数据）
- 安装包文件：Cloudflare R2 对象存储 + GitHub Releases


## 八、联系我们

如果你对 Inkpoint 的隐私实践有任何疑问，可以在 GitHub 仓库提交 issue：
https://github.com/wmasfoe/md-editor/issues
