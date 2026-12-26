# 公开 API 评审要求

新增或扩充公开 API 时，PR 必须给出以下证据。即使导出名和数量不变，新增字段、改变可选性、扩展联合分支、修改参数、返回值或回调也适用。已有能力能满足需求时，直接组合使用。无法证明缺口时，暂不扩大公开接口。

1. **说明具体需求。** 谁在什么输入和状态下需要什么结果？给出一个脱离 Inkpoint 的宿主用例，用领域通用名称说明操作、输入与结果。
2. **复现现有方案的局限。** 先尝试宿主或 `app-ui` 编排、命令与快捷键注册、插件或已有端口。贴出最小公开 API 调用或组合、复现步骤、期望与实际结果。指出哪一步编译失败、写错了什么，或漏掉了哪次通知。
3. **解释职责归属。** 哪些实时状态或事务边界只有这一层掌握？宿主或插件为什么无法独立保证所需行为？只公开补齐缺口所需的能力，产品流程、文案和反馈留在宿主。
4. **评估兼容性。** 核对旧调用、第三方实现、联合穷举和回调时序。说明现有用法是否仍然有效。如有破坏性变更，给出替代调用和迁移示例。附上可复跑的测试命令。

## 示例：在引用中插入表格

第三方笔记应用要把任务表插入原选区。宿主注册命令，在打开选择器前用 `const target = ports.getSelectionSnapshot()` 捕获目标。确认原请求仍有效后，宿主按所选行列数和转义规则把表头与空行写成 Markdown 字符串，调用 `ports.insertBlock(markdown, target)`。旧调用传入的表格对象改由宿主序列化。换模板无需新增联合分支。见[无 React 宿主示例](./packages/editor/USAGE.md#register-a-host-command-without-react)。

用正文 `> left right` 对照两种写法。每次从原文开始，先用 `ports.setSelection(6, 6)` 定位到 `left` 后，再捕获快照。令 `markdown` 为 `"| A | B |\n| --- | --- |\n| a | b |"`。

- `ports.applySelectionReplacement({ ...target, originalText: target.text, replacement: markdown })` 返回 `applied`，首行却变成 `> left| A | B |`，后续行缺少引用前缀。
- `ports.insertBlock(markdown, target)` 依据实时语法处理引用或列表容器。此例中表格独立成块，每行保留 `>`，一次 `ports.undo()` 恢复原文。编辑器在提交时校验实例、文档代际、版本与原文，把正文和光标变更放入同一事务。若确认前同一编辑器实例已替换文档，使用原快照会返回 `stale`，不写入、不增加撤销记录。

## 验证与审阅

CI 比对正式入口的声明签名和导出清单，检查依赖方向，并验证示例和打包消费者。**评审人判断需求是否成立、能力应归哪一层**。产品词黑名单、引用次数或 CI 通过都不能代替该判断。涉及回调时，核实成功、取消、失败、重试和延迟结算的调用次数与实例隔离。

```sh
pnpm --filter @md-editor/editor exec vitest run tests/wysiwyg/block-insertion.test.ts
pnpm test:docs && pnpm verify:packages
pnpm lint:structure && pnpm test:structure && pnpm test:packages
```

确认契约变更符合预期后再更新快照。逐项对照需求审阅差异，检查是否意外暴露了其他成员，按[公开 API 矩阵](./docs/agent/architecture/public_api_extensibility_matrix.md)核对入口预算，再重跑包测试。

```sh
node scripts/packages/public-surface.mjs
git diff HEAD -- scripts/packages/public-surface.snapshot.json scripts/packages/public-contracts.snap
# 评审已提交的 PR 时，用实际目标分支替换 main
git diff main...HEAD -- scripts/packages/public-surface.snapshot.json scripts/packages/public-contracts.snap
pnpm test:packages
```
