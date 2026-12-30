# 桌面下载中心 SDK 切换手册

本文面向维护桌面发版 workflow 与下载中心的人员。SDK 写入使用发布到 npm 的固定版本 `@jiaqili/downloads@0.2.0`，其契约包也锁定为 `0.2.0`。带 `v*` 或 `desktop-v*` tag 的桌面 workflow 仍负责各平台构建、GitHub Release、稳定版 Homebrew tap 和官网更新。beta 分支上的独立 GitHub 构建、AppImage 的 GitHub zsync 地址以及本地 AI 运行时的发版各有自己的入口。

## CI 配置

| 位置 | 名称 | 约定 |
| --- | --- | --- |
| 仓库变量 | `DESKTOP_DOWNLOAD_PUBLISH_MODE` | 留空或设置 `legacy` 使用现网 R2 直写。切换时明确设置 `sdk`。其他值使 workflow 失败。 |
| 仓库变量 | `DOWNLOAD_CENTER_URL` | 生产必须为 `https://downloads.jiaqi.im`，用于校验公共下载域与目录；它不是 SDK 写入入口。生产 SDK 经独立发布服务 `https://downloads-publish.lijq1103.workers.dev` 写入。 |
| 仓库 Secret | `DOWNLOAD_CENTER_TOKEN` | 只签发给生产 `inkpoint`，且只发送给独立发布服务 `https://downloads-publish.lijq1103.workers.dev`。SDK 步骤只有下载中心发布凭据。 |
| 发布环境 | `REQUIRED_UPDATER_PLATFORMS` | 新版 SDK、legacy R2 和 tap 生成步骤在已有必备键中加入 `windows-aarch64,windows-aarch64-nsis`。 |
| `downloads-staging` 环境变量 | `DOWNLOAD_CENTER_STAGING_URL` | 固定为 `https://downloads-staging.lijq1103.workers.dev`。 |
| `downloads-staging` 环境 Secret | `DOWNLOAD_CENTER_STAGING_TOKEN` | 只签发给隔离应用 `inkpoint-staging`。保护环境并按需限制所允许运行的分支。 |

SDK 写入按 `inkpoint/desktop/{version}` 登记。正式版本用 `stable`，预发行版本用 `beta`。旧下载域继续提供 `/inkpoint/desktop/updater.json`、`install.sh`、`install.ps1`、版本化文件和已有下载入口。SDK 生成的更新清单及安装脚本也继续使用旧域的版本化直链。稳定版 tap 收到与下载入口相同的安装脚本字节。beta 的同名文件只属于该 beta 版本，旧域的三个稳定入口须继续指向稳定版。

客户端优先查询 `downloads.jiaqi.im` 的稳定 updater 清单，保留 `download.jiaqi.im` 同路径和 GitHub raw tap 作为后续清单来源。发布端仍默认走 `legacy`。两域须持续提供同一稳定版本和对应签名产物，需在切换前及每次稳定版发布后核对。有效但过期的主清单会挡住备用源，包下载与验签也各自使用所选清单。详情见 [应用内更新 manifest 契约](./release_workflow.md#应用内更新-manifest-契约全平台)。

## 切换顺序

1. 保持 `legacy`，先在独立 staging workflow 验证新服务的登记、预签名上传、提交和按渠道读取。分别演练 stable 与 beta，核实 beta 提交后 staging 的 stable updater 和安装脚本仍指向上一稳定版。
2. 与下载中心维护者确认生产账号、桶和 `inkpoint` 命名空间，核对旧域兼容交接。重点验证历史版本与移动端条目、`download.jiaqi.im` 和 `download.justdev.cn` 两旧域、新双架构版本的十二个 updater 键、版本化文件的 Range 下载、稳定安装脚本、缓存失效及 AI 文件。确认两个下载中心环境都已部署只读预检接口，且独立发布服务 `https://downloads-publish.lijq1103.workers.dev` 已部署 `POST /api/publish/<app>/desktop-preflight` 并配置内部 downloads binding（调用现有 GET preflight、读取两域目录与旧域 updater、对候选文件发起 HEAD）；服务端可在登记时原子拦截现网上已经存在的版本，并具备已演练的撤回能力。
3. 选择尚未写入下载中心的新版本。在所有本次远端写入前，SDK 步骤校验 tag 与三处版本、新双架构版本的七组包和对应签名、两个 AppImage 的 zsync、DMG 与两种安装脚本。随后凭应用发布 token 向独立发布服务发起生产预检：`POST /api/publish/<app>/desktop-preflight`，请求体为 `{ version, channel, probes }`，其中 `probes` 为 DMG、x64 安装器和已签名 updater payload 的原始文件名，按首次出现去重并保留字面 `+`。发布服务通过内部 downloads binding 读取两域目录、旧域 updater 清单，并对候选公开文件发起 HEAD（仅 HTTP 200 的文件进入 `visibleFiles`，404 表示不存在，其他状态使预检失败），响应包含应用、类别、版本、渠道、状态及 `catalog`、`legacyCatalog`、`updater`、`visibleFiles`，仅接受元数据一致的 `available` 或 `draft`。staging 分支仍使用原 `GET /api/publish/<app>/preflight` 契约，携带类别、版本和渠道并只读取 staging 目录。旧域 updater 已是该版、任何查询请求异常或响应结构错误都会停止。两域 `/api/inkpoint/releases` 与旧域候选 DMG、安装器和 updater payload 直链用于识别已经可见的版本。在公开端看到同版时，还须从 GitHub Release API 核实同 tag 和对应文件 SHA-256。仅 GitHub 回源的同一批资产可以继续，下载中心 token 只用于下载中心。预检通过后以一次 SDK `publish` 执行登记、直传和提交，登记仍由服务端原子校验。
4. 交接和预检条件全部满足后，才将 `DESKTOP_DOWNLOAD_PUBLISH_MODE` 设为 `sdk` 并走正常的桌面发版流程。发布完成后核对两个下载域的稳定 updater 清单及签名产物，从旧域验证两个安装脚本和各平台二进制，并核对公开历史、GitHub Release 和稳定版 tap 的更新结果。

历史十个键来自 Darwin ARM64、Windows x64 与 Linux 双架构。新版本的 `windows-aarch64` 和 `windows-aarch64-nsis` 同时指向独立的 `Inkpoint_<version>_arm64-setup.exe`，其旁置签名为 `Inkpoint_<version>_arm64-setup.exe.sig`。SDK 分别将 x64 与 ARM64 安装包登记为 `windows-x64`、`windows-arm64`，安装脚本使用对应的 URL 与 SHA-256。x64 仍兼容旧 NSIS ZIP。每个架构的 Linux 裸键和 `-appimage` 指向对应 AppImage，`-deb` 指向对应 deb。SDK 模式要求 Linux ARM64 产物齐全，即使平台构建 job 按 legacy 策略标记为允许失败。SDK 会用桌面 Tauri 公钥验证签名包，原样上传 `.sig`，只在将签名写入 updater JSON 时去掉首尾空白。

SDK 分发的 `updater.json` 由 `@jiaqili/downloads/tauri` 的 `createTauriManifest` 根据已验签文件和平台键生成。SDK 的清单、安装脚本和 cask 下载 URL 均按路径段编码，发布文件保留原名，例如文件名中的 `+` 在直链中写作 `%2B`。常规发布清单保留原 JSON 字段顺序，tap 恢复仍逐字节核对原 tag 生成的文件。legacy 清单和 tap 备用清单各自使用现有生成器。

## 停止、撤回与回滚

- 同版或预检报错时保留失败记录，先查两域目录、稳定 updater、候选对象和服务端发布记录。SDK 模式不会在失败后运行 R2 直写。不要通过更改 workflow 模式重跑同一个 tag 来绕过防重。
- 如果 SDK 已登记草稿或部分上传后失败，用同一 tag 和原构建产物重跑失败的发布 job。服务端返回 `draft` 后允许恢复原草稿。若 GitHub Release 已存在，重跑前需核实原资产 SHA-256，重新构建导致的签名或包字节变化会拒绝继续。若状态异常，交由下载中心维护者核对草稿与对象。若 SDK 已提交、GitHub 或 tap 后续失败，以服务端记录为准，由维护者核对并只修复缺失的下游发布，重跑 SDK 会被同版预检拦住。
- 如需撤回已提交的 SDK 版本，由获授权的下载中心维护者核对应用、类别、渠道和 release ID，再通过 SDK 的 `yankRelease(app, releaseId)` 撤回。读取旧域三个稳定入口，确认指针回到前一可用稳定版，同时核对 GitHub Release、tap 及客户端实际可见版本。各系统的写入依次发生，撤回下载中心版本后需单独处理已更新的 GitHub 或 tap 指针。已安装客户端按其自身更新语义处理，撤回不会自动降级。
- 回到 legacy 前先恢复旧域与 legacy 存储、目录和缓存的交接状态，再将 `DESKTOP_DOWNLOAD_PUBLISH_MODE` 设为 `legacy`，由下一个获批的新版本验证直写。同步检查 SDK 端稳定指针，避免两个写入方控制同一版本。

### SDK 已提交后的 tap 恢复

先从生产下载中心确认原稳定版已提交，并核对它仍是要恢复的稳定版。取原 workflow run 的全套签名构建产物及同名签名。历史仅 x64 版使用原四组，Windows 双架构版还需要 Windows ARM64 构建组。若 tap 的 GitHub Release 还缺资产，按原 workflow 的 Homebrew asset 步骤用同一批构建产物恢复，保留原 tag 与资产名。

从包含恢复工具的 md-editor 工作树执行以下命令，替换 tag 和原 workflow run ID。临时 worktree 使用原 tag 的锁文件、生成器、更新说明和 Tauri 公钥。比较的是生产已提交的三个**版本化**对象，固定的 latest 入口用于核对稳定指针。

```sh
set -eu
tag='vX.Y.Z'
run_id='原 workflow run ID'
version="${tag#desktop-}"
version="${version#v}"
recovery_tool="$(git rev-parse --show-toplevel)/scripts/release/recover-desktop-tap.mjs"
recovery="$(mktemp -d)"

git worktree add --detach "$recovery/source" "$tag"
gh run download "$run_id" --repo wmasfoe/md-editor --pattern 'artifacts-*' --dir "$recovery/release-artifacts"
mkdir "$recovery/committed"
for file in updater.json install.sh install.ps1; do
  curl --proto '=https' --fail --silent --show-error \
    -o "$recovery/committed/$file" "https://download.jiaqi.im/inkpoint/desktop/$version/$file"
done

cd "$recovery/source"
pnpm install --frozen-lockfile
node "$recovery_tool" "$tag" "$recovery/release-artifacts" "$recovery/committed" "$recovery/tap-files"
```

只有三个对象都通过逐字节比较才会生成 `tap-files`。在干净的 Homebrew tap clone 中检查当前稳定版本和 tap GitHub Release，再复制输出并审阅差异。确认这些文件引用的原资产可下载后，按既有 tap 提交流程恢复。

```sh
tap_checkout='/path/to/clean/homebrew-tap'
cp "$recovery/tap-files/Casks/md-editor.rb" "$tap_checkout/Casks/md-editor.rb"
cp "$recovery/tap-files/install-md-editor.sh" "$recovery/tap-files/install-md-editor.ps1" \
  "$recovery/tap-files/md-editor-latest.json" "$tap_checkout/"
git -C "$tap_checkout" diff --check
git -C "$tap_checkout" diff
```

恢复只准备已核对的下游文件。SDK 已提交的同一个 tag 不应再次运行完整发布 job。

## 演练与测试矩阵

`Rehearse Desktop Downloads (Staging)` 通过独立的手动 workflow 运行。选择要验证的渠道。每次运行用 run number 和 attempt 派生合成版本，现场生成桌面产物及临时 Tauri 签名，临时私钥用完即删除。它只接通 staging 下载中心，权限为读取代码，没有生产构建产物输入，也没有 tag、GitHub Release、tap 或官网步骤。

| 路径 | 验证 |
| --- | --- |
| SDK stable | Windows 双架构七个签名包、十二个槽位、文件原字节、DMG 和两个脚本，登记及提交各一次。历史 x64 版本保留十个槽位。 |
| SDK beta | 兼容 NSIS ZIP，beta 提交保留 stable 指针，版本直链仍限定在该版本。 |
| staging | 独立 origin、应用和对象路径，使用真实 Tauri 临时签名与合成文件。 |
| 中断重跑 | 公开目录已有同 tag 的 GitHub 镜像时，验摘要后允许首次上传和恢复草稿。提交后的同版再次预检返回冲突。 |
| tap 恢复 | 原 tag 在干净工作树重新生成三个文件并比对生产已提交字节，校验通过后才生成 tap cask、安装脚本和备用 updater 清单。 |
| 拒绝路径 | 缺 token、错域、重定向、版本不符、缺包或签名、签名不符、缺 zsync、历史或现网同版、目录异常、预检鉴权失败、GitHub 摘要不符、服务端冲突、PUT 失败。 |
| legacy | 执行实际 R2 workflow 命令并验证四个 Linux AppImage/deb 签名同名且逐字节一致。GitHub Release、tap、zsync 和 AI 工作流路径经配置审查。 |

本地模拟端点测试只监听 loopback，使用合成 token；它运行真实的 npm SDK，核对登记 JSON、PUT 内容和提交顺序。

```sh
pnpm install --frozen-lockfile
node --test scripts/release/publish-desktop-downloads.test.mjs
pnpm lint
pnpm test
pnpm typecheck
actionlint .github/workflows/release-desktop.yml .github/workflows/rehearse-desktop-downloads.yml
```
