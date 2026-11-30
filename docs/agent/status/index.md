# 状态与历史记录

用途：记录阶段性实施状态和历史技术验证。旧记录中的 branch、工作树、Tauri/Web parity、WASM 或 pnpm 命令都属于当时快照，不是当前 Beta 指引。

## 仍可参考的记录

- [编辑器 P0/P1 交付与手工验收清单](./editor-p0-p1-acceptance.md)：P0（高亮、文件树、多标签、自动保存、拖放）与 P1（行内公式、frontmatter、HTML 块、最近文件、缩放、跨文件搜索、文案、表格）的落地范围、自动化证据、手工步骤与主动放弃项。
- [GPUI 编辑器迁移交接记录](./gpui-tauri-editor-parity-handoff.md)：2026-11-20 的 GPUI 编辑器状态快照。其迁移前提和工作树信息已经过期；当前 crate 结构、功能和验证以 Rust 代码与 [GPUI 架构文档](../architecture/gpui_beta_architecture.md)为准。
- [G004 实机验收 B 类清单](./g004-manual-acceptance-checklist.md)：把「需要人工」的 7 项写成可照做的步骤，每项的预期文案从源码取出，附两条已试过不可用的自动取证路径。
- [GPUI Beta 交互修复证据](./gpui-beta-interaction-fixes-evidence.md)：审计矩阵各项的修复位置、判别力实测、收尾自查修掉的 29 项缺陷（22 应用 + 3 性能 + 4 验收脚本）、性能现状与已知限制。方案类内容标注为未实现。
- [本地模型生命周期记录](./local_ai_model_multi_tier_and_lifecycle_status.md)：旧版多档位模型方案的历史记录；当前实现以 `apps/desktop/src/local_ai.rs` 为准。

其他历史迁移和 spike 记录不作为当前代码说明；需要追溯时查看 Git 历史。
