# 仓库结构与命名规范

> 状态：2026-10-16 起生效（PR1 引入）。**唯一事实来源**：机器可读部分以 `scripts/structure/check.mjs` 中的常量为准，本文件解释其意图与判据；改规则必须同时改「检查器 + 本文件 + 反例测试（`scripts/structure/*.test.mjs`）」。

## 用途（何时必须读）

- 新增/移动**文件或目录**、新增 workspace 包或应用之前；
- 改动 `packages/editor` 的 `wysiwyg/` 结构、测试位置、或任何"整行块级 widget"之前；
- 调整体量阈值、豁免清单、或 `scripts/structure/**` 检查规则之前；
- 出现以下任一提示时：`lint:structure` 失败、需要登记豁免、或需要给某文件放行超过 1200 行。

---

## 1. 目录职责表

| 路径 | 职责 | 说明 |
| --- | --- | --- |
| `apps/*` | 宿主应用（desktop / web / utools / tui / mobile） | 只做平台适配与 UI 集成，不复制编辑器核心语义 |
| `packages/*` | 可复用库（core / editor / app-ui / compiler / ai / i18n / shared / file-system / mdx-* / markdown-fidelity / syntax-plugins） | 包内 `src/` 是源码，`tests/` 是测试，`exports` 是对外唯一入口 |
| `infra/*` | 基础设施（如 Cloudflare Worker） | 同样纳入体量阈值域 |
| `scripts/*` | 仓库级脚本（release / git / mobile / site / structure …） | 每个子目录自带 `*.test.mjs`（Node `node:test`） |
| `docs/agent/*` | Agent 文档（见 `docs/agent/index.md` 的分类判据） | 新增子目录必须同步更新该 index |
| `docs/human/*` | 面向人类的使用/发布文档 | 与 agent 文档分离 |
| `apps/site` | 官网（Next.js） | **2026-10-16 由根 `site/` 迁入**；Vercel 项目 Root Directory 必须同步设为 `apps/site` |
| `scratch/` | 本地产物目录（`releases.json` 等） | 已在 `.gitignore`，**不入库**、不参与结构检查 |

## 2. 命名与后缀语义

- 文件名一律 `kebab-case.ts`；React 组件文件与 hook 例外：组件 `PascalCase.tsx`、hook `use-*.ts`。
- 后缀语义（同一后缀必须表达同一职责）：

| 后缀 | 含义 |
| --- | --- |
| `*-projection` | 把 Markdown 语法记录投影为装饰/widget（`table-projection`、`html-projection`） |
| `*-editing` | 编辑操作与回写（`table-editing`） |
| `*-commands` | 命令/按键绑定集合（`code-block-commands`、`markdown-commands`） |
| `*-selection` | 选区语义（`atom-selection`、`code-block-selection`） |
| `*-widget` / `widgets/` | DOM widget 定义（`table-widget`、`callout-widget`） |
| `*-state` / `state/` | 投影状态与 effects 的持有者（见 §6） |
| `*.test.ts` | 测试（位置规则见 §3） |

## 3. 测试位置规则

1. **所有测试位于 `<pkg>/tests/**`**；`src/**` 内不允许任何 `*.test.ts*`，也不允许残留 `<pkg>/src/tests/` 或 `<pkg>/src/**/__tests__/` 目录（空目录同样不允许）。
2. **顶层目录镜像**：`<pkg>/tests/<top>` 必须有对应 `<pkg>/src/<top>`，**域内允许扁平**（不要求文件级镜像）。
3. **辅助目录豁免**：`support/`、`fixtures/`、`helpers/`、`__fixtures__/` 不参与镜像检查（存量合法反例：`packages/core/tests/support/`）。
4. **非 TS 宿主测试不入范围**：如 `apps/mobile/ios/Tests/InkpointContractTests/`（Xcode 测试，无 `src/` 兄弟目录）。
5. 各包 `vitest.config.ts` 的 `include` 只允许 `tests/**/*.test.ts(x)`（迁出 colocated 后不得保留 `src/**` 条目）。

## 4. 导入规则

1. **禁止冗余回退段**：`a/b/../c.ts` 必须写成 `a/c.ts`（合法的前导 `../../` 不受影响）。
2. **禁止跨包深导入**：不得 `import ... from "@md-editor/<pkg>/src/..."`；跨包只使用各包 `exports` 中**显式声明**的子路径（如 `@md-editor/app-ui/hooks`）。
3. **必须声明跨包依赖**：`src/**` 里 import 了 `@md-editor/<pkg>` 就必须写进 `package.json`，不得只靠 pnpm 解析器运气。
   - **值导入**（普通 `import`、副作用导入、动态 `import()`、`require()`）→ 必须出现在 `dependencies` 或 `peerDependencies`；
   - **纯类型导入**（`import type {...}`，或 `import { type A, type B }` 全部具名带 `type`）→ 允许只出现在 `devDependencies`（编译期擦除，不进运行期产物）；
   - **混合具名**（同时含值与类型，如 `import { type A, b }`）按**值导入**校验；
   - `tests/**` 的导入 → 任一依赖字段即可；
   - 自引用（包 import 自己）不校验。

   理由：monorepo 里只靠解析器能跑通，但切换 linker 模式、调整 hoisting、或将来单包发包时会在消费方运行期解析失败。声明即契约。
4. **依赖方向**：`src/**` 不得引用 `tests/**`。
5. **不留兼容 re-export**：移动文件后直接改所有调用方（AGENTS.md 第 10 条）；组件内部聚合用的 `index.ts` 属模块边界，不算兼容转发。
6. **语法插件不得依赖插件宿主**：`packages/syntax-plugins/src/**` 不得 import
   `@md-editor/editor`（`tests/**` 除外，测试需要渲染器夹具）。

   两者在架构图里是**并列兄弟**（都只消费 `@md-editor/plugin-sdk` 的语法契约，见
   [Markdown 语法插件架构](./markdown_syntax_plugin_architecture.md) §1）。插件依赖宿主会让
   第三方插件作者跟着学坏，也让渲染器无法独立演进。

   两类历史成因与对应出路：

   | 成因 | 出路 |
   | :--- | :--- |
   | **纯函数 / 纯数据**（`defaultCalloutTitle`、CJK flanking） | 上移至 `@md-editor/plugin-sdk/syntax` |
   | **宿主能力**（媒体查看器、Callout widget 工厂） | 走 `SyntaxPluginHostPorts` 端口注入（facet），插件从 `state.facet(...)` 取值 |

   为什么 CJK flanking 必须进 SDK 而不能端口注入：语法插件在 **Lezer 解析期** 运行，
   `InlineContext` 只暴露 `parser`/`text`/`offset`/`char()`/`end`/`slice()`/`addDelimiter()`，
   **不暴露 `EditorState`**，因此读不到 facet。该包在 SDK 中是 optional peer。

7. **库模块不得在顶层产生副作用**：`import` 一个库不得改动宿主环境。顶层只允许
   `import` / `export` / 声明（`const`/`function`/`class`/`type`/`interface`/`enum`）、注释与空行。

   历史缺陷：`@md-editor/i18n` 在模块顶层调用 `ensureI18nInitialized()`。后果是任何
   `import` 一个编辑器组件的外部宿主都会无条件拉入 i18next + react-i18next + 四份语言包，
   并悄悄改写 `document.documentElement.lang`。

   正确做法：**惰性初始化**（首次调用 `useTranslation` / `changeLanguage` / `t` 时才 init，
   幂等），宿主行为通过显式配置开启——如 `configureI18n({ syncDocumentLang: true })`。
   需要自有 i18n 的宿主可用 `configureI18n({ instance })` 完全接管。

   Markdown lint 的语言由 editor 实例状态持有，宿主通过 `language` / `setLanguage` 注入。
   未提供时才回退到 `document.documentElement.lang`；应用同步页面语言属于宿主的显式选择。

8. **Tailwind 扫描源只在共享入口维护**：引入 `tailwindcss` 的 app 必须写
   `@import "@md-editor/app-ui/tailwind-sources.css";`，**不得**在自己的 CSS 里直接写 `@source`
   （`@source inline(...)` safelist 除外）。新增需要扫描的 workspace 包时，改
   `packages/app-ui/styles/tailwind-sources.css` 一处即可。

   背景：Tailwind v4 默认不扫描 `node_modules`，而 workspace 包经 pnpm 链接后位于各 app 的
   `node_modules/@md-editor/*`。`@source` 路径**相对包含它的样式表**解析，所以共享文件里写一次
   `@source "../src"` 就对所有 import 它的 app 生效。

   历史缺陷：四个 app 各自手抄一行相对路径，`apps/site` 漏抄——当时 site 只用纯 CSS 类组件，
   样式缺失被掩盖；一旦它引入任何带工具类的组件就会静默丢样式。手抄仪式本身才是根因。

## 5. 体量阈值与豁免机制

- **阈值**：单文件 > **800 行** 警告；> **1200 行** 失败。
- **适用域**：`packages/*/src/**`、`apps/*/src/**`、`infra/*/src/**` 的 `.ts`/`.tsx`。
- **不纳入**：`tests/**`、`e2e/**`、`*.css`（理由：测试文件是聚合断言；CSS 拆分风险是层叠与视觉，测试看不见）。
- **豁免清单**：`structure-exceptions.json`（仓库根），条目 `{ id, path, maxLines, reason }`；
  - `id` 是**跨搬迁稳定**的逻辑键（文件搬家时只改 `path`）；
  - 现行 `id` 集合必须是 `scripts/structure/exceptions.baseline.json` 的**子集**（禁止新增）；
  - 同 `id` 的 `maxLines` 不得高于基线（**搬迁 PR 允许 ≤ +5 行 headroom**）；
  - 允许删除条目（拆分完成后必须缩减清单）；
  - 豁免指向的文件不存在即失败（防僵尸条目）；
  - 被豁免文件的实际行数不得超过其 `maxLines`（豁免只允许缩小）。
- **变更流程**：调整豁免必须**同 commit** 修改 `structure-exceptions.json` 与 `exceptions.baseline.json` —— 这会让变更成为显式的双文件 diff（评审信号）。真正的硬阻断需 CODEOWNERS 覆盖 `exceptions*.json` 或受保护分支校验（见 follow-up）。
- **当前豁免（全量，1 条）**：`infra-router-module`(2097，本任务域外、登记冻结)。PR3 已拆分 renderer 与 projection-state，并同步删除两份清单中的对应豁免。
- **可接受的警告**：域内 800–1200 行存量文件（`UtoolsApp.tsx` 1139、`web-file-system.ts` 841、`useDesktopEditorController.ts` 847）产生 warn 但不豁免；`tests/` 内的 2 个 >1000 行测试文件不在适用域。

## 6. 域是职责标签（taxonomy），不是分层（layering）

`packages/editor/src/wysiwyg/` 分为 6 个职责域：`state/`、`blocks/`、`projections/`、`editing/`、`input/`、`view/`（外加既有 `widgets/`）。

**不要**据此施加"低层不得依赖高层"的护栏 —— 实测跨域依赖是向外的单向边，例如：

- `state/decorations.ts` / `state/ranges.ts` / `state/projection-field.ts` → `projections/inline-heading`、`projections/link-projection`、`input/plain-text-input`
- `state/change-protection.ts` → `projections/code-block-projection`
- `blocks/atom-selection.ts` → `state/change-authorization`
- `editing/table-editing.ts` → `projections/table-projection`
- `editing/block-insertion.ts` 负责由选区规划局部块插入，复用表格序列化与语法保护。

域只回答"文件放哪"，不承诺依赖方向。

PR3 的 `state/` 成员固定为 `types.ts`、`projection-field.ts`、`decorations.ts`、`ranges.ts`、`atoms.ts`、`visible-marks.ts`、`inline-marker-reveal.ts`、`change-authorization.ts`、`change-protection.ts`。
`types.ts` 持有 Facet/Effect 唯一实例，`projection-field.ts` 持有 StateField 唯一实例以及依赖该字段的配置/查询入口；装饰、范围与 atom 计算按职责拆出，禁止为旧路径保留兼容转发。
`widgets/table/index.ts` 是表格 widget 的目录聚合边界，DOM、提交与焦点行为在同目录协作。
可复用属性编辑由 `editing/property-editing.ts` 持有提交校验，`widgets/property-input.ts` 持有输入交互。Frontmatter 的折叠和属性布局分别由 `widgets/frontmatter-properties-widget.ts` 与 `widgets/frontmatter-properties-panel.ts` 持有。

## 6.1 协作者（collaborator）模式与 cluster 级体量契约

把巨型文件拆成"入口 + 协作者"时，遵守以下约定（PR3 拆分 `renderer.ts` / `projection-state.ts` / `table-widget.ts` 时确立）：

1. **状态归属单一**：可变状态由**入口模块**（owner，如 `CodeMirrorRendererController`、`TableGridWidget`、`wysiwygProjectionField`）持有；协作者是**叶子模块**，只能通过显式参数或窄 context 对象读写 owner 的状态，不得自行持有可变状态。
2. **例外须登记**：确需共持有的状态必须在**代码注释**与本节各写一处，说明为何不能收敛到 owner。当前登记的例外只有一类——**弱键生命周期元数据**（以 DOM 节点或索引实例为弱键的 `WeakMap` / `WeakSet` 侧表），因为它们必须随键对象回收而消失，写进 owner 实例反而会延长生命周期：
   - `wysiwyg/widgets/table/cell-history.ts` 的 `historyByEditor`：单元格编辑器的撤销/组字状态，随编辑器元素回收；owner 仍是 `TableGridWidget`。
   - `wysiwyg/widgets/table/cell-dom.ts` 的 `breakSourceByElement`、`fillerBreaks`：`<br>` 原始标签写法与填充节点标记，随节点回收；写进 `dataset` 会污染内容并被外部 DOM 复制带走。
   - `markdown/reference-definition-sync.ts` 的 `referenceStates`：范围索引实例的引用快照，随索引实例回收，且不能给索引类增加结构字段。
   - `wysiwyg/widgets/frontmatter-properties-widget.ts` 的 `panels`：CodeMirror 可用新 widget 实例更新既有折叠区，更新回调随折叠区 DOM 回收。
   以上侧表均为模块私有、不导出、不跨文档共享，重置条件与回收方式写在紧邻代码的注释里。
3. **依赖单向**：协作者之间只允许单向依赖；跨模块共享类型用 `import type`，不得引入运行期双向 import 或求值环。
4. **cluster 级体量契约（机器强制）**：`CLUSTER_STRICT_PACKAGES`（当前 `packages/editor`）内**任何** `.ts/.tsx` 超过 800 行即**失败**——防止"把巨型文件拆成巨型协作者"。其它包仍为 >800 警告 / >1200 失败。
5. **命名**：协作者名以其**职责角色**命名（`mode-viewport`、`document-protocol`、`host-visibility`、`transaction-ledger`、`view-operations`、`probe`、`composition`、`selection`、`validation` 等），不得用 `helpers`、`utils`、`misc` 等无语义名。
6. **登记义务（pr3 起机器强制）**：新增/重命名协作者必须同步登记：`wysiwyg/**` 与 `widgets/**` 走 `WYSIWYG_DOMAIN_MEMBERS`；`renderer/**` 走 `RENDERER_CLUSTER_MEMBERS`（顶层与 `controller/` 两个作用域）。未登记成员会被判为"多出未登记的簇成员"而失败；已登记但缺失同样失败。
7. **不留副本**：抽取后必须删除原位置实现；禁止保留兼容 re-export（`index.ts` 仅作目录聚合）。

`renderer/graphical-code-editor.ts` 承担图形代码块弹窗、草稿与局部事务校验；文档版本与生命周期仍由 controller 通过窄 context 提供。

---

## 7. 规则分批上线（ruleset rollout）与基线自检铁律

护栏只在"**自身 PR 完成后为真**"时才启用，否则护栏测的是历史欠债而非本次改动。

| 阶段 | 启用规则 |
| --- | --- |
| `--phase pr1` | 体量阈值+豁免、冗余回退段路径、跨包深导入、测试镜像 |
| `--phase pr2` | 追加：`src/**` 无测试文件/目录、`wysiwyg/` 顶层集合相等、逐文件域归属 |
| `--phase pr3` | 追加：renderer/index、renderer/controller、state/projection-field、widgets/table/table-widget 均 ≤800 行；`renderer/**` 簇成员枚举（`RENDERER_CLUSTER_MEMBERS`）；跨包依赖声明（`declaredWorkspaceDeps`）；Tailwind 扫描源单一入口（`tailwindSourceEntry`）；语法插件独立性（`syntaxPluginsIndependence`）；编辑器独立性（`editorIndependence`）、包依赖方向（`packageBoundaries`）；库模块顶层无副作用（`noTopLevelSideEffects`） |

**铁律**：任何形如"全部/精确/不得/零命中"的新判据，必须先在**未迁移的当前 main** 上跑绿再进入验收。

## 8. 检查器用法

```bash
pnpm lint:structure                 # 等同于 node scripts/structure/check.mjs --phase pr3（已串入 pnpm lint）
node scripts/structure/check.mjs --phase pr2 --json     # 指定阶段 + JSON 输出
node scripts/structure/check.mjs --root <fixture-dir>   # 在 fixture 根上运行（反例测试用）
pnpm test:structure                   # 结构与依赖方向反例（已串入 pnpm test）
```

失败信息格式：`FAIL [<规则>] <相对路径>: <原因>`；警告不阻塞。

## 9. 变更本规范的流程

1. 改 `scripts/structure/check.mjs` 的常量/规则（并保持阶段门控）；
2. 在 `scripts/structure/*.test.mjs` 增加或更新反例（证明会拦人、且不误伤存量）；
3. 更新本文件对应章节（含初始豁免清单）；
4. 若涉及新增/移动目录，同步更新 `docs/agent/index.md` 与 `AGENTS.md` 的相关引用；
5. 跑 `pnpm lint`（含 `lint:structure`）、`pnpm test`（含 `test:structure`）、`pnpm typecheck`。

## 编辑器包边界

`app-ui → editor → core`：`core` 保持无 DOM、无 React、无 CodeMirror；`editor` 持有浏览器编辑与事务语义；`editor/react` 是 `editor` 包内的可选子入口（`src/react/`），仅做 React 挂载和订阅，主入口不得反向导入或导出 React 组件与类型；`app-ui` 负责应用接线与 UI。导入类型也必须指向拥有该契约的包，不在原包保留兼容转发。完整依赖与分发约定见 [编辑器包边界](./editor_package_boundaries.md)。

PR3 的 `editorIndependence` 检查 `packages/editor/src/**`（包含 `src/react/`）中可静态识别的模块依赖，禁止引用 `@md-editor/app-ui`、`@md-editor/i18n` 及其子路径。即使 manifest 声明了这些依赖也不能放行；`tests/**` 夹具不受该源码规则约束。`syntaxPluginsIndependence` 同样覆盖 `@md-editor/editor/react` 子路径。

### 生产依赖方向与正式 API 快照

`pnpm lint:structure` 在 pr3 阶段使用 TypeScript AST 检查导入、转导出和类型查询。动态 `import()` 与 `require()` 只在首个参数为字符串字面量或无插值模板字面量时记录依赖边。独立性规则同时核对原始包名和 TypeScript 按工作区 tsconfig 解析的目标，覆盖相对路径、目录入口和 `paths` 别名。`import(name)`、`require(value)`、插值和拼接路径由评审人核对可能加载的目标，必要时用覆盖实际分支的运行测试确认依赖方向。正负例见 `scripts/structure/dependency-boundaries.test.mjs`。

- `core` 的工作区依赖限于自身与 `shared`，`shared` 不得回引上层。两者均不得依赖 React、CodeMirror、Lezer。
- `editor` 可使用 SDK 契约，不能反向导入应用层、插件宿主或官方插件实现。只有 `src/react/` 可依赖 React，其他源码不得通过本地文件或包子路径引入该适配层。
- `plugin-sdk` 可以引用 CodeMirror 和 Lezer 的语法契约，不能反向依赖 core、编辑器、插件宿主、官方插件实现、应用 UI、i18n 或 React。
- 以上四包的源码不得依赖平台应用、Tauri、AI、文件系统或测试目录。`testing` 子入口可以复用测试辅助入口。`tests/**` 不受这些生产规则约束，仍须遵守依赖声明规则。

`pnpm test:packages` 比对六个已发布包的正式入口声明快照 `scripts/packages/public-contracts.snap`，包括通过重导出及类型引用可达的成员和签名。第三方类型保留引用。`/internals` 和 `/testing`（含 `/react/testing`）不作为正式签名快照的入口，其独有签名由对应调用方的类型检查和定向测试验证。从正式入口可达的声明仍会进入签名快照。独立的 `scripts/packages/public-surface.snapshot.json` 继续核对这些子入口的导出名称、种类和数量预算。预期调整公开接口时，运行 `node scripts/packages/public-surface.mjs`，一并审查声明和导出清单的差异。预算仍需人工调整。

声明快照无法验证函数体或运行时语义。仅改实现且声明不变时，快照保持一致。若实现改动改变了推断签名，仍会产生签名差异。用定向行为测试和 tarball 消费者验证补足运行时覆盖，核对返回结果、副作用及回调时序。
