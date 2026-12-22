# npm 子包 Changesets 自动化发版指南

用途：记录基于 Changesets 的 npm 公开子包自动化版本管理、变更意图声明（Changeset）、CI 聚合发版与 GitHub Actions 凭证配置规范。

## 1. 方案背景与发布边界

针对此前手动修改 `package.json`、手动撰写中英文 Changelog 并通过本地终端执行 `pnpm publish` 繁琐且易出错的问题，仓库采用 **Changesets (`@changesets/cli` v3 + `changesets/action@v2.2.0`)** 实现自动化版本管理。

> **版本配套约束**：Changesets CLI v3 必须搭配 `changesets/action` v2（本仓库固定 `v2.2.0`）。`changesets/action@v1` 通过解析 publish 命令 stdout 中的旧版 `New tag: @pkg@version` 行判断已发布包，而 Changesets v3 不再输出该行，改为把 `git-tag` 等事件以 NDJSON 写入 `CHANGESETS_OUTPUT` 文件；继续使用 v1 会导致 action 认为没有发布任何包，不推送 git tag，且 `published` 输出恒为 `false`。

### 适用包范围
Changesets 仅接管对外发布的 **6 个公开核心子包**：
* `@md-editor/core`
* `@md-editor/editor`
* `@md-editor/plugin-sdk`
* `@md-editor/shared`
* `@md-editor/markdown-fidelity`
* `@md-editor/plugin-host`

### 忽略包范围（通过 `.changeset/config.json` 严格隔离）
* **终端应用**（拥有独立的构建发布与分发流水线）：`@md-editor/desktop`、`@md-editor/web`、`@md-editor/site`、`@md-editor/utools`、`@md-editor/distribution-worker`、`@md-editor/mobile-core`。
* **私有内部包**：`@md-editor/ai`、`@md-editor/app-ui`、`@md-editor/changelog`、`@md-editor/file-system`、`@md-editor/i18n`、`@md-editor/mdx-plugins`。
* **暂缓发布公开包**：`@md-editor/compiler`、`@md-editor/syntax-plugins`。

---

## 2. 版本界定与最大值汇总机制

Changesets 采用 **「变更意图声明（Intent-based）」** 机制，**不是「一个 PR 一个版本」**：

1. **PR 阶段（只声明，不改版本号）**：
   * 开发者或 Agent 在 PR 中只记录受影响的包与变动级别（`patch` / `minor` / `major`），生成 `.changeset/*.md`；
   * `package.json` 的版本号保持不动，各 PR 之间不会产生 Git 版本号冲突。
2. **多 PR 智能取最大级别（Max Bump）**：
   * 当多次 PR 陆续合入 `main` 后，Changesets 自动计算提升幅度的最大值：
     * 例如一个包积累了两次 `patch` 和一次 `minor`，最终版本只会升一次 `minor`（如 `0.1.0` -> `0.2.0`），避免版本号虚高与碎片化；
     * 期间所有 PR 的改动描述会自动汇聚到该包的 `CHANGELOG.md` 中。
3. **依赖级联（Cascading Bumps）**：
   * 当底层包（如 `plugin-sdk`）升级时，上层依赖包（如 `editor`）会自动联动递增内部依赖版本约束。

---

## 3. 开发者与 Agent 操作指引

当你在 PR 中修改了上述 6 个公开包之一的代码时：

1. **生成变更集**：
   在工作区根目录执行：
   ```bash
   pnpm changeset
   ```
   * 勾选本次修改涉及的包；
   * 选择变更级别（`patch`：向下兼容缺陷修复；`minor`：向下兼容新功能或扩展 API；`major`：破坏性改动）；
   * 编写简明的英文改动说明（1~2 句话）。
2. **提交文件**：
   将生成的 `.changeset/<random-name>.md` 文件提交并推送到当前 PR 分支。
3. **CI 守卫提示**：
   PR 的 CI 流水线包含 `Check Changeset` 步骤（`node scripts/packages/check-changeset.mjs`）。若检测到公开包有改动却未附带变更集，CI 会给出提醒。
4. **严禁事项**：
   * **严禁在 PR 中直接手动修改 `packages/*/package.json` 中的 `version` 字段**；
   * 严禁为 ignored 内部包（如 `ai`、`app-ui` 等）或应用生成 changeset。

---

## 4. 维护者发版流程与凭证配置

### 第一步：在 npmjs.com 配置 Trusted Publisher（一次性配置）
npm 自动发布使用 **Trusted Publishing（OIDC）**，不再需要长期有效的 `NPM_TOKEN`。需要对以下 6 个公开包**逐个**在 npmjs.com 配置 Trusted Publisher：

1. 打开 **npmjs.com → Packages → 对应的包 → Settings → Trusted publishing**；
2. 点击 **Add trusted publisher**，选择 **GitHub Actions**；
3. 填写以下字段（所有字段区分大小写，必须与 workflow 完全一致）：
   * **Organization or user**: `wmasfoe`
   * **Repository**: `md-editor`
   * **Workflow filename**: `release-npm-packages.yml`（只填文件名，含 `.yml` 后缀）
   * **Environment name**: 留空（本 workflow 未使用 GitHub Environment）
   * **Allowed actions**: 勾选允许 `npm publish`（如需在 workflow 中通过 `npm dist-tag` 管理 dist-tag，再额外开启 `npm dist-tag`；本仓库 Changesets 通过 `pnpm publish --tag` 发布，保持发布权限即可）
4. 对以下 6 个公开包重复上述配置：
   * `@md-editor/core`
   * `@md-editor/editor`
   * `@md-editor/plugin-sdk`
   * `@md-editor/shared`
   * `@md-editor/markdown-fidelity`
   * `@md-editor/plugin-host`

注意事项：
* 新建的 Trusted Publisher 配置必须在 **2 天**内完成首次成功发布，否则配置会过期失效，需要删除后重新创建并尽快完成首次发布；请优先配置本轮即将发布（存在未发布 changeset）的包，其余包可在各自下次发版前再配置（若提前配置后超过 2 天未发布，删除后重建即可）；
* 不再需要仓库 Secret `NPM_TOKEN`（旧 Secret 可在 **Settings → Secrets and variables → Actions** 中删除）；workflow 通过 job 级 `id-token: write` 权限与 GitHub Actions OIDC 自动换取短时 token 发布（本地或非 OIDC 环境仍可用 `NPM_TOKEN` / `NODE_AUTH_TOKEN` 走 token 发布）；
* Trusted Publishing 要求 Node >= 22.14 且 npm CLI >= 11.5.1；本仓库 Changesets v3 的发布工具实际调用 `pnpm publish`（不经过全局 npm CLI），`pnpm >= 11.1.3` 原生支持 OIDC，workflow 已固定 `pnpm@11.6.0`。通过 `npm dist-tag` 命令使用 OIDC 需要 npm CLI >= 11.21.0（当前发布流程不调用该命令）；
* provenance 由 GitHub Actions + OIDC 自动生成，无需手动传 `--provenance`；
* 6 个公开包 `package.json` 的 `repository.url` 均指向 `https://github.com/wmasfoe/md-editor.git`，需与上述 Trusted Publisher 配置的 GitHub 仓库保持一致；
* OIDC 发布跳过 `npm whoami` 预检；若某个包的 Trusted Publisher 漏配、workflow 文件名写错或配置过期，token 交换会在构建之后才失败，且 Changesets 并行发布多个包时可能部分成功、部分失败。此时修正配置后重新运行 workflow 可补发尚未发布的版本（已发布版本会被自动跳过）；但已成功发布版本的 tag 推送如果失败，重跑不会补建，需按下方「手工回填 Git Tag」处理。

### 第二步：自动化汇总与正式发布
1. **自动生成版本 PR**：
   日常 PR 合并到 `main` 后，`.github/workflows/release-npm-packages.yml` 自动触发。若存在未发布的 changeset，Changesets 机器人会自动创建或更新一个名为 **"chore(release): version npm packages"** 的 PR。
2. **正式发版（一键合入）**：
   * 当准备对外发版时，维护者只需**审核并合并该 Version PR**；
   * 合并后，流水线将自动执行：
     1. 产物构建与独立消费者打包验证（`pnpm verify:packages`）；
     2. 执行发布（`changeset publish` 通过 `pnpm publish` 上传至 npm registry，使用 OIDC Trusted Publishing，自动化脚本在 OIDC 环境下跳过 `npm whoami` 预检）；
     3. Changesets v3 在本地创建 `@md-editor/<包>@<版本>` **annotated git tag**，`changesets/action` v2 读取 `CHANGESETS_OUTPUT` 事件后推送这些 tag；GitHub Release 自动创建已显式禁用（GitHub Releases 仅用于桌面端等正式发布，避免 npm 包发布创建 Release 抢占 Latest）；
     4. 上述行为依赖 workflow 显式配置 `create-github-releases: "false"`、`push-git-tags: true` 与 `push-with-git-cli: true`：`create-github-releases` 在 action v2 中默认为 `true`，显式传入字符串 `"false"` 关闭 Release 创建但保留 `push-git-tags` 的 tag 推送；v1 默认通过 Git CLI 推送，v2 默认改用 GitHub API（只创建 lightweight ref，不保留 annotated tag），因此本仓库显式开启 `push-with-git-cli` 以保持既有行为与 annotated tag 语义。

> **自定义 publish script 与 `CHANGESETS_OUTPUT`**：`changesets/action` v2 会为自定义 `publish-script`（本仓库为 `pnpm release:packages` → `scripts/packages/publish.mjs`）注入 `CHANGESETS_OUTPUT` 环境变量。脚本调用 `changeset publish` 时必须原样透传该变量（`scripts/packages/publish.mjs` 通过 `env: process.env` 继承全部环境变量），否则 Changesets v3 不会写出 `git-tag` 事件，action 只能告警且无法推送 tag。没有待发布版本时，脚本会在提前返回前创建空的 `CHANGESETS_OUTPUT` 文件，避免 action v2 在每次非发版 push / 重跑时输出「读取不到 changesets output」的误导性告警。

> **手工回填 Git Tag**：Changesets v3 只为本轮实际发布的版本写出 `git-tag` 事件，`changesets/action` v2 也只处理这些事件；且 `scripts/packages/publish.mjs` 发现 npm 上已存在对应版本时会跳过发布。因此如果 npm publish 已成功但后续 tag 推送失败，单纯重跑 workflow 不会补建缺失的 tag。此时需对相应发布提交手工补建 annotated tag：
>
> ```bash
> git tag -a "@md-editor/<包>@<版本>" <发布提交> -m "@md-editor/<包>@<版本>"
> git push origin "@md-editor/<包>@<版本>"
> ```
>
> 工作流已禁用 npm 包发布自动创建 GitHub Release；如维护者确需基于某个 npm 版本创建 GitHub Release，可在补建 tag 后基于对应版本 `CHANGELOG.md` 条目手工创建。

> **凭证与输入名对照（v1 → v2）**：v2 通过 `github-token` 输入读取 token（未显式传入时默认 `${{ github.token }}`），不再从 workflow 的 `GITHUB_TOKEN` 环境变量读取；若 env 与输入值不一致会直接报错，因此本仓库在 `with` 中显式传 `github-token: ${{ secrets.GITHUB_TOKEN }}` 而不设置旧 env block。action 内部会把该 token 注入 version / publish 脚本的执行环境，并用它创建 Version PR、推送 tag（以及在该输入开启时创建 Release）；本仓库通过 `create-github-releases: "false"` 关闭 Release 创建。其余输入名改为 `version-script`（原 `version`）、`publish-script`（原 `publish`）、`pr-title`（原 `title`）、`commit-message`（原 `commit`）、`create-github-releases`（原 `createGithubReleases`）；继续使用 v1 输入名会被 v2 直接拒绝。npm 发布仍走 OIDC Trusted Publishing，不配置 `NPM_TOKEN` / `NODE_AUTH_TOKEN`。

---

## 5. 相关脚本与文件清单

* 配置：[`.changeset/config.json`](../../../.changeset/config.json)
* CI 流水线：[`.github/workflows/release-npm-packages.yml`](../../../.github/workflows/release-npm-packages.yml)
* 预发布验证与发布包装脚本：[`scripts/packages/publish.mjs`](../../../scripts/packages/publish.mjs)
* PR 变更集守卫检查：[`scripts/packages/check-changeset.mjs`](../../../scripts/packages/check-changeset.mjs)
