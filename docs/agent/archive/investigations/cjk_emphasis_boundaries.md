<!-- docs-archive: historical -->

# CJK 强调记号的边界问题

## 问题与边界

CommonMark 根据记号两侧的空白和标点判断强调开闭。CJK 排版常不靠空格分词，全角标点又参与判定，邻接的强调记号可能因此无法成对。历史排查把它列为跨编辑器和静态渲染的解析问题。规则、对照样本和适用范围见 [CJK 强调规范](../../specs/cjk_friendly_emphasis_spec.md)。

后续验收把参考实现的边界矩阵和跨引擎对照分开。公开迁移摘要记录前者无分歧，后者仍有表意文字变体序列邻接下划线的未指定边界。原来需要复核的问题与后来的测试结论可分别从[公开规则](../../specs/cjk_friendly_emphasis_spec.md)和[迁移状态](../../status/codemirror_renderer_migration_status.md#当前结论)追溯。
