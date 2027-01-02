<!-- docs-archive: historical -->

# 桌面下载历史截断复盘

2026-10-17，下载中心只显示桌面端 0.13.1，历史安装包仍可定位。旧发布路径把发行列表拉取失败当成空结果，随后更新了下载清单。于是页面只剩独立补出的最新版本。现象、原因链及当时的证据入口保留在[发布流程的事故复盘](../../release/release_workflow.md#事故复盘2026-10-17下载中心-desktop-只剩最新版)。

修复方向有三层。同步时恢复正常的发行列表读取，降级时合并线上与仓库已知历史，写入前比较去重版本数并拒绝意外收缩。该事件说明历史包是否存在与下载清单是否完整要分别验证。后来引入的下载中心 SDK 和恢复边界见 [SDK 切换手册](../../release/desktop_downloads_sdk.md)。本条只保存旧路径的故障和修复依据。

## 发布入口与产物

历史发布记录区分桌面版本标签、Web 应用部署和官网部署。桌面标签驱动安装包及更新产物，Web 和官网经各自的预构建入口部署。现行发布路由和 SDK 切换手册能说明新的校验点及撤回路径，历史平台流程和安装验收仍须按原版本另行取证。公开依据见[发布路由](../../release/release_workflow.md#目标与路由契约)及 [SDK 演练矩阵](../../release/desktop_downloads_sdk.md#演练与测试矩阵)。

## 版本说明与更新窗口的验收提案

早期提案将更新说明、关于面板和更新页状态分别列入验收。方案比较扩充原生关于面板与增设应用内关于及版本历史，并提出正式构建应校验发布说明和版本是否一致。自动提醒、手动检查、取消及进度展示各需实际宿主操作。

## 官网部署与迁移边界

官网通过 `pnpm release:site` 部署，关闭 Git 自动部署，承载下载中心及更新日志。见[发布流程的官网部署条目](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/docs/agent/release/release_workflow.md#L32-L35)。

桌面发布作业成功执行到官网联动步骤时，只有版本未标记为预发行才会运行 `pnpm release:site`。发布作业接受匹配 `v*` 或 `desktop-v*` 的标签推送，且依赖作业的结果均须为成功。手动续发仅限工作流条件中指定的仓库、`main` 分支及 `v0.32.3`。见[发布流程的桌面联动条目](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/docs/agent/release/release_workflow.md#L13)及工作流的[触发事件](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/.github/workflows/release-desktop.yml#L3-L13)、[发布作业条件](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/.github/workflows/release-desktop.yml#L294-L312)和[官网联动步骤](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/.github/workflows/release-desktop.yml#L731-L737)。

早期官网部署草案拟让 CLI 输出站点地址，并区分官网与应用的部署步骤，Git 直连不在前置条件内。这些是方案约定。制品预检、签名、安装和实际部署分别需要执行记录。

## 产物、安装与真实宿主分别验收

桌面下载中心采用 SDK 发布时，SDK 在远端写入前校验 tag、版本、安装制品和签名，并向发布服务发起生产预检。发布服务检查下载目录、更新清单及候选公开文件。更新清单的平台键、签名和版本化包链接须对应。见[下载中心 SDK 的切换顺序](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/docs/agent/release/desktop_downloads_sdk.md#L22-L27)和[发布流程的更新清单契约](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/docs/agent/release/release_workflow.md#L99-L119)。

历史安装验收提案要求在目标系统启动应用，并核对版本、更新提示、升级后的配置保留及回退路径。这些条目仍待目标宿主的实际验收记录。

## 网站目录迁移前后的发布范围

官网目录迁移时，托管平台的项目根目录必须同步设为 `apps/site`。见[仓库目录职责表](https://github.com/wmasone/md-editor/blob/5e8063cce4291fe3aede715b999eaa31b0a9a143/docs/agent/architecture/repo_structure_and_naming_conventions.md#L24)。

脱敏交接观察记载，当时的文档身份规则仍扫描旧站点根目录，也漏了英文 README。计划列出的两处工作目录或缓存字段在当时的配置中没有对应项，需再核对相关步骤的触发条件。审查记录说明的是规则和计划的缺口，实际部署结果另行取证。
