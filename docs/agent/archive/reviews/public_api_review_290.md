<!-- docs-archive: historical -->

# PR #290 合并后公开 API 评审

[原评审](../../review/pr290-public-api-review.md)以 `f9a6be16` 为基准，分别记录已复现的问题、源码审查结果和修复后的验收条件。该轮三组既有用例共 15 项通过，临时探针和严格类型编译仍找到了覆盖缺口。

| 评审项 | 当时要求保留的判别证据 |
| --- | --- |
| 插件注册与释放 | 整批注册失败时保持现有状态。以同一对象重注册，验证旧句柄只能释放自己的注册。 |
| Lint 启用与引擎 | 同时提交开关和引擎，覆盖引擎晚到、撤出、重复注入与官方类型。 |
| 可选模块刷新 | 用两个真实视图观察投影升级和索引更新，覆盖单一监听器异常后的继续通知。 |
| 标题锚点 | 同时断言导出的全部 ID 唯一，以及链接命中预期标题。覆盖数字后缀、旧别名、代码围栏和嵌套。 |

表中记录的是当时评审要求。实际修复与测试入口看[公开 API 能力矩阵](../../architecture/public_api_extensibility_matrix.md)，测试区分力看[编辑器测试规范](../../specs/editor_interaction_test_discriminating_power_spec.md)。原评审保留探针结果与运行范围。

后续的全篇回归枚举导出标题 ID，逐个用片段回查 ID 与标题层级。标题原文的公开断言覆盖单标题夹具，全文逐个校对原文仍是验收方案。旧别名与任何真实标题 ID 冲突时应省略，公开反例记录去掉冲突检查会生成重复 ID。这些回归限于导出和标题解析。后续方案拟由大纲与导出共用标题 ID，保留下划线、重复编号及空 ID 回退，排除了会删除下划线的旧分词。超出初始包范围的接入需另行确认。现有测试另有标题规则和导出、大纲一致性的对照。 [回查与别名用例](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/compiler/tests/heading-anchor-contract.test.ts#L46-L91)、[去掉冲突检查的反例](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/docs/agent/architecture/public_api_extensibility_matrix.md#L163)、[共用分配规则](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/shared/tests/heading-slug.test.ts#L30-L67)和[导出与大纲对照](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/compiler/tests/outline-export-parity.test.ts#L69-L124)

## 桥接、可选入口与真实宿主

包职责规划把文档及命令协议放在无界面 core，渲染器拥有投影、选择和历史，桌面或 Web 宿主注入文件系统、窗口和菜单能力。曾讨论过直接搬运 React hooks 或让 Provider 代管编辑状态，这会把框架生命周期变成文档契约，使无界面消费者和多个宿主更难独立运行。实际桥接选择独立的 React 入口。挂载、订阅和释放是桥的职责，平台回调由应用组装。

以下另记相关桥接方案及其验收设计。PR #290 的评审发现见上表。桥接方案拟把确认与通知、文件动作和文件树各自归入对应状态服务。导航命令的版本同步以拆出 Provider 中的桥接 hooks 为前提，由控制器组合桥与挂载、卸载副作用，方案未引入全局初始化或空回调。

早期显隐命名提案拟把布尔开关改为触及、常显和常隐三种状态。CodeMirror 由包携带还是由消费者提供，计划通过安装实际打包产物验证。工作区导入只能证明仓内解析。 公开基线可对照[包依赖声明](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/editor/package.json#L25-L43)和[实际打包验证脚本](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/scripts/packages/verify.mjs#L264-L296)。

分层验收既检查依赖声明、公开导出和真实包加载，也验证运行行为。无框架测试可观察文档请求和快照；DOM 夹具检查插件注册、替换、卸载和样式清理；浏览器及原生宿主分别核对桥接、导航和窗口命令。可选 DOM 模块缺席时，基础公开入口仍应可加载。快照导出一致只能锁定输出面，不能独立证明插件生命周期、宿主注入、样式隔离或不支持的路径。按[编辑器包边界](../../architecture/editor_package_boundaries.md)和[公开 API 能力矩阵](../../architecture/public_api_extensibility_matrix.md)复查当前契约。

字号方案先记录基线。React 层计划核对宿主自定义属性和内联字号是否移除，浏览器再测设置后的计算字号，并在省略属性时验证继承父容器的非默认值。夹具若总是传入字号，只能覆盖显式设置。

格式命令方案拟核对切换两次后恢复原文、代码块确实写入围栏，以及段落无需改动时返回未处理。通用计数也可能由其他插入增加，验收需有针对目标行为的断言，并确认故意引入错误时失败、恢复后通过。

公开包的检查计划分别核对导出键集、依赖闭包及 README 中提取的 TypeScript 示例能否编译。实际加载只覆盖模块入口，编辑行为、样式继承和插件生命周期另行验证。
