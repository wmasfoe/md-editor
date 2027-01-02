<!-- docs-archive: historical -->

# 长文编辑探针的文末插入样本

交接样本记录了在长文档末尾插入文本的探针操作。

脱敏交接还记载了一项独立的历史长文验收观察。2,000 段文档在优化构建中的 p95 约为 72 ms，未达到该次 ≤ 45 ms 的目标。未有同次公开运行记录可供复核，此项仍未关闭。该观察只对应当次验收，不用于判断现行要求、当前性能、标题或表格命中、解析回退或局部解析收益。

独立标题探针的脱敏交接观察显示，源码模式的纯文本投影没有标题，同源 Markdown 解析可以识别标题。直接从投影读取会漏掉大纲条目。围栏用例需先确认编辑点落在围栏内，再验证其中的井号不进入大纲。这项探针单独记录结构识别，不提供延迟或局部解析收益结论。 公开的[源码模式投影](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/editor/src/wysiwyg/state/projection-field.ts#L175-L184)、[大纲提取入口](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/markdown-fidelity/src/index.ts#L242-L257)和[围栏语料用例](https://github.com/wmasone/md-editor/blob/a29d8e0ed74116fb0a2b4fca06e9b9d6444f2535/packages/markdown-fidelity/tests/outline-fence-parity.test.ts#L15-L45)仅提供相邻实现与测试依据。

后续公开的[编辑器性能测量记录](../../status/editor_performance_metrics.md)采用自身的夹具、输入位置和计时口径。
