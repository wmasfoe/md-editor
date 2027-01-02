<!-- docs-archive: historical -->

# 仓库加固的阶段取舍

## 结构守卫的上线顺序

历史方案把体量阈值、导入和测试镜像放入第一阶段。随后再启用源目录无测试、域归属、渲染协作者体量及包依赖边界。基线先自检，再要求迁移 PR 满足新增的全仓断言。体量区分警告与失败，既有豁免用稳定标识并限制目录搬迁时的余量。完整阶段和规则范围见[结构规范](../../architecture/repo_structure_and_naming_conventions.md#7-规则分批上线ruleset-rollout与基线自检铁律)。

跨包调用使用明确导出的入口。迁移内部文件时逐个修改调用方，清理旧入口的兼容转发。目录内用于组织模块的聚合入口属于另一层边界。历史判断与例外记录见[导入规则](../../architecture/repo_structure_and_naming_conventions.md#4-导入规则)。

## 公式首屏与包体预算

O1 原拟取消启动预加载并延后 KaTeX 样式。试做发现首次公式从占位变为排版时可见跳动，动态设置面板的样式 chunk 也改变了样式到达顺序，因而撤回这组改动。保留下来的变更是让入口确实引入样式的应用显式声明依赖，并增加依赖契约测试。P0 记录将 Mermaid 数学图回归列为版本收敛前的要求。P1 已完成收敛，在 `pnpm-workspace.yaml` 中加入 `mermaid>katex` 覆盖，并补充 KaTeX 调用契约测试和 Mermaid 数学图浏览器回归。依据见 [O1 实施记录](../../architecture/repo_optimization_plan.md#o1-katex-运行时收敛)。

更早的 Mermaid 与 LaTeX 插件选型方案比较默认启用、配置开关和按需加载。评审同时考虑语法入口、渲染、就地编辑，以及桌面离线与网页加载的取舍。该比较未记录首屏耗时、包体预算或最终结果。 后续公开架构记录了[KaTeX 的样式与加载取舍](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/docs/agent/architecture/markdown_syntax_plugin_architecture.md#L145-L147)和[Mermaid 的语法入口及按需加载](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/docs/agent/architecture/markdown_syntax_plugin_architecture.md#L191-L195)。

O4 将实际产物探针和包体预算纳入门禁讨论，区分了本地命令、PR 验证及发布 tag 的覆盖范围。探针可运行与在相关入口持续执行分别取证，旧计划中的工作流替代方案留在 [O4 审查记录](../../architecture/repo_optimization_plan.md#o4-工程门禁与包体预算)。

## 守卫在合法基线与反例上的自检

第一轮镜像规则用过过宽的全称判断，合法的测试辅助目录在源目录没有同名项，尚未搬迁的基线因此也报错。规则改为检查顶层职责域的对应关系，允许域内扁平测试，辅助目录和夹具独立处理。随后为镜像破裂、跨包深导入及多余回退路径设反例。检查顶层目录集合只够发现缺目录，无法识别放错域的单个文件。自检先确认合法基线通过，再故意把实现放入错误职责域并要求守卫拒绝。测试移出源码后，反例还要覆盖只留下空测试目录的情况。构建和浏览器命令引用的路径各自另验。

评审也比较过取消镜像、只查测试位置的做法。它会减少误报，同时失去顶层职责域校验，因此讨论保留职责域镜像并豁免辅助目录。此处保留取舍，执行结果另验。 现行要求另见[测试位置规范](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/docs/agent/architecture/repo_structure_and_naming_conventions.md#L43-L46)。

豁免最初考虑逐字节冻结，合法搬迁也会被拦。最终以稳定 id 和基线子集控制扩张。新增条目、无效路径和超过现有预算分别应失败，削减或删除已有预算应通过；搬迁只允许有限余量。每批上线先在未迁移基线上验证预期，再在实施分支检查新增规则。表格和 Widget 分域后，同步更新域清单及测试镜像。公共包入口和构建引用也要用加载或行为断言复核。上述红灯大多是主动构造反例的通过标准，早期辅助目录让合法基线误红属于另一类实测失败。见[结构规范](../../architecture/repo_structure_and_naming_conventions.md)。

## 目录职责、回滚与复审结论

目录重排计划把编辑器领域目录作为职责分类，而不是额外的依赖层级。机械搬迁先更新直接使用方和测试镜像，再删旧入口，避免以转发模块长期保留两套结构。测试夹具和宿主运行入口分开迁移，使单一职责轴能够独立回滚。复审通过时只确认计划具备可执行的检查和命名，遗漏的枚举或未更新的公开入口仍须结合后续实施逐项校正。脱敏交接观察记载，早期搬迁清单漏算了源码和测试里的导入点，不同清点的文件数口径也不同。复审要求按目录集合和实际实现职责归类，逐一核对使用方。Callout 的头尾组件继承 `WidgetType`，因此按 Widget 职责归类。 [Callout Widget 实现](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/editor/src/wysiwyg/widgets/callout-widget.ts#L12-L97)
