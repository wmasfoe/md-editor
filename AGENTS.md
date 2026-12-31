<!-- AUTONOMY DIRECTIVE — DO NOT REMOVE -->
YOU ARE AN AUTONOMOUS CODING AGENT. EXECUTE TASKS TO COMPLETION WITHOUT ASKING FOR PERMISSION.
DO NOT STOP TO ASK "SHOULD I PROCEED?" — PROCEED. DO NOT WAIT FOR CONFIRMATION ON OBVIOUS NEXT STEPS.
IF BLOCKED, TRY AN ALTERNATIVE APPROACH. ONLY ASK WHEN TRULY AMBIGUOUS OR DESTRUCTIVE.
USE CODEX NATIVE SUBAGENTS FOR INDEPENDENT PARALLEL SUBTASKS WHEN THAT IMPROVES THROUGHPUT.
<!-- END AUTONOMY DIRECTIVE -->

# 注意事项

## 注意遵守的事项

1. 编码过程中注意写注释；
2. 如果 GitHub / NPM 上有成熟的开源方案，直接复用，不要自己实现；
3. 分析 bug 的时候，要从第一性原理出发；
4. 所有实现必须易维护、易扩展，不允许为了当前需求硬编码；
5. 遇到不确定的信息，不要猜测，优先查官方文档或明确指出需要确认的地方；
6. **分支命名规范**：严格采用 `<category>/<kebab-case-description>` 格式：
   - 新功能分支**必须使用完整单词 `feature/`**（⚠️ **严禁使用简写 `feat/`**，避免与 Conventional Commit 的 `feat` type 混淆）；
   - 缺陷修复使用 `fix/` 或 `hotfix/`；
   - 代码重构使用 `refactor/`；
   - 文档更新使用 `docs/`；
   - 性能优化使用 `perf/`；
   - 示例：`feature/desktop-r2-distribution`、`fix/table-cell-editing`、`refactor/split-desktop-view`；
7. **Commit 规范**：严格采用 **Conventional Commits** 规范（格式为 `<type>(<scope>): <subject>`，全小写动词短语）。允许的 type 包括：`feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `style`, `ci`, `build`。严禁自由发挥或使用任何 Lore 格式；
8. **Push 前验证规范**：每次执行 `git push` 前，必须在本地依次执行并通过：
   - `pnpm lint`（包含 oxlint、prettier 格式化检查、cargo fmt/clippy）；
   - `pnpm test`（运行所有 package 单元测试，必须 100% 通过；不强制要求 e2e 测试）；
   - `pnpm typecheck`（确保所有 workspace 无 TypeScript 类型错误）；
9. **Push 后 CI 监控规范**：如果当前分支存在关联的 Pull Request，在 `git push` 成功后，必须自动执行 CI 状态监控（如 `gh pr checks` 或 `gh run watch`），观察并向用户汇报 CI 构建与测试结果，确保未引入远程破坏；
10. **严禁无意义的兼容性 Re-export（杜绝代码臃肿）**：当抽取、拆解或新增独立子包/模块时，严禁在旧模块或旧包中为了所谓的“向后兼容”保留无意义的 `re-export` 转发代码。一旦拆出新包，必须直接修改所有历史调用方直接从新包导入，并彻底清理旧模块与无用导出，严防历史包袱累积导致代码库日益臃肿；
11. **PR 合并与分支清理规范**：使用 GitHub CLI（`gh pr merge`）执行 PR 合并时，必须携带 `--delete-branch`（或 `-d`）参数，合并后自动清理远程分支与本地分支，避免已合入分支长期累积堆积；严禁删除 `main`、`dev`、`beta` 保护分支；
12. **npm 公开子包发版与变更集规范（Changeset）**：
   - 凡修改已发布的公开 npm 子包（`packages/core`、`packages/editor`、`packages/plugin-sdk`、`packages/shared`、`packages/markdown-fidelity`、`packages/plugin-host`）时，提 PR 前必须运行 `pnpm changeset` 生成变更声明文件（`.changeset/*.md`），选择对应的受影响包并标明 SemVer 级别（`patch` / `minor` / `major`）及英文变更描述，随 PR 一并提交；
   - 严禁在 PR 中直接手动修改 `packages/*/package.json` 中的 `version` 字段，发版版本号由 Changesets 在合并到 `main` 分支后自动聚合计算与发布；
   - 内部包（`ai`、`app-ui`、`file-system` 等）与应用（`desktop`、`web` 等）已在 Changeset 中全局忽略，无需且严禁为其生成 changeset。
13. **UI 与界面设计强制规范（所有新增页面 / 组件 / 样式必须遵守）**：
   - **唯一事实来源**：凡新增或修改任何页面、对话框、浮层、设置项、侧栏/顶栏组件、主题配色或编辑器块级视觉，动手前**必须先阅读仓库根目录的 [DESIGN.md](./DESIGN.md)**，严格遵循 Inkpoint 的 **「macOS 原生纸墨风（无边框静默控件 + 克制磨砂浮层）」** 设计体系（并配合项目级 `.agents/skills/` 中真实存在且仍有效的技能：`impeccable`、`apple-design`、`emil-design-eng`、`review-animations`）。
     旧的玻璃控件做法（折射位移 / 镜面高光弧 / 悬浮水滴玻璃圆泡，对应 `.agents/skills/liquid-glass-ui-design`）已下线，不再列入必守清单；透明磨砂的落点与强度改由 `DESIGN.md` §3.3 与现有上述技能约束。
   - **红线禁令**：严禁退回 Web 后台式重边框与格子切分（无硬顶栏 `border-b`、无老式 `h-[30px] rounded-[5px] border-strong` 表单）；严禁在窄侧栏引入宽条文字分段滑块（保持符合 `DESIGN.md` 的单行顶栏和独立无边框静默图标钮，不回到玻璃圆泡/水滴圆钮做法）；严禁侧栏文件树/大纲出现横向滚动条或底部灰带；严禁引用块/提示卡片出现圆角叠单侧 `border-left` 的弯钩（左侧竖线必须 100% 笔直）；严禁硬编码颜色或另建第二套 CSS 变量体系；旧的 `data-liquid-glass="off"` 属性与外观设置里的玻璃开关已下线，透明度降级统一走系统 `prefers-reduced-transparency`；
   - **交付自检**：提交 UI 改动前必须逐条完成 `DESIGN.md` 第 7 节「新增页面与新功能一致性施工指南」与 PR 视觉自检清单，并在 **宣纸（浅色）与炭焙（深色）** 下验证零溢出与对比度达标。

## 代码结构与命名

结构性约定（目录职责、文件名与后缀语义、测试位置、导入规则、体量阈值与豁免清单、规则分批上线）统一收敛在
[仓库结构与命名规范](./docs/agent/architecture/repo_structure_and_naming_conventions.md)，
机器可读的唯一事实来源是同目录的 `scripts/structure/check.mjs`。

- **测试位置**：所有测试位于 `<pkg>/tests/**`，`src/**` 内不允许测试文件或 `tests/`、`__tests__/` 目录；
  `tests/` 与 `src/` 保持顶层目录镜像（`support/`、`fixtures/`、`helpers/` 等辅助目录豁免）。
- **导入**：禁止冗余回退段路径（`a/b/../c`）与跨包深导入（`@md-editor/<pkg>/src/**`）；移动文件后直接改所有调用方，禁止兼容 re-export。
- **体量阈值**：`packages|apps|infra/*/src/**` 的 `.ts/.tsx` 单文件 >800 行警告、>1200 行失败；
  豁免清单 `structure-exceptions.json` 与 `scripts/structure/exceptions.baseline.json` 必须一致地维护（id 子集、`maxLines` 只降不升、搬迁 ≤+5 行 headroom），且**禁止新增豁免**。
- **改结构前先读规范**；改规则时必须同时更新「检查器 + 规范文档 + 反例测试」，并跑 `pnpm lint`（含 `pnpm lint:structure`）、`pnpm test`（含 `pnpm test:structure`）、`pnpm typecheck`。

## 架构边界设计

设计新能力或修复跨层问题时，优先把稳定能力收敛到拥有该职责的核心模块中，外部接入层只做数据获取、协议适配和结果注入。不要让外部 provider、AI 请求层、平台适配层或临时 UI 逻辑直接承担编辑器语义、交互状态、渲染规则或验收逻辑。

具体要求：

1. 先判断问题的本体属于哪个领域：编辑器交互、文档模型、文件系统、AI provider、平台 runtime、主题样式等；
2. 领域内的核心模块负责提供可复用能力和行为契约，接入层通过明确 API 注入输入，不复制核心行为；
3. AI 相关能力中，AI 层只负责和模型交互、解析推理结果；编辑器层负责 suggestion 的展示、接受、取消、失效、选区和换行等交互语义；
4. 验证要按边界拆开：provider/request parsing 单测独立于编辑器行为测试，编辑器能力测试不依赖真实模型或网络；
5. 如果发现某个修复需要在调用方硬算核心领域状态，应优先回到核心模块设计预留能力。

更详细的边界设计说明见 [架构能力边界设计原则](./docs/agent/architecture/capability_boundary_design_principles.md)。

## 文档规范

你可以**按需阅读** [agent/index](./docs/agent/index.md) 这篇文档，来获得相应的信息，**注意是按需阅读目录下的文件**，不可一下加载所有的文档。

如果你有文档需要记录，除仓库根目录全局设计契约 `./DESIGN.md` 外，其余文档只可以记录在 `./docs/agent/` 目录下。新增文档时更新所在目录索引并说明用途，新增文档集合时更新 `./docs/agent/index.md`。现行规范优先。需要追溯已失效决策或阶段结果时，按需查看 [历史档案](./docs/agent/archive/index.md)。

## 本地开发命令

本仓库使用 pnpm workspaces，桌面端使用 Tauri + React。安装依赖后可从根目录执行：

- `pnpm dev:desktop`：启动桌面壳的 Vite 开发服务。
- `pnpm tauri dev`：运行 Tauri 桌面应用。
- `pnpm lint`、`pnpm test`、`pnpm typecheck`：执行全仓检查。
- `pnpm build`：构建各 workspace。

## 执行与验证

- 小范围任务直接执行。需求存在实质歧义时先明确范围与验收条件。涉及破坏性操作或缺少必要授权时先确认。
- 清理或重构前先列出改动范围与验证方式。缺少关键行为覆盖时，先用回归测试锁定行为。优先删除、复用和修复职责边界；新增依赖需明确授权。
- 按改动范围选择验证，先跑相关测试，再跑适用的 lint、类型检查、静态分析或构建。汇报已验证的结果与剩余阻塞。
- Git 和发版分别遵循 [git-workflow](./.agents/skills/git-workflow/SKILL.md) 和 [release](./.agents/skills/release/SKILL.md)。

## Codex 原生角色

仓内技能位于 `.agents/skills/`。Codex 从 `.codex/agents/` 发现项目作用域的原生角色 TOML，见 [Codex 子代理配置](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agents)。角色指令遵循本文件，模型与推理强度由实际会话和运行环境选择。

适合并行时，由主代理派发边界明确的独立工作并整合验证结果。根据任务性质和运行环境提供的角色选择委派对象。子代理在所分配范围内工作，将阻塞、范围变化和文件冲突交由主代理处理。
