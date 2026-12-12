---
"@md-editor/core": patch
---

Sort `listAvailable` palette entries with a fixed `en-US` collator instead of the process-default collation, so the group order is the same on every machine. Previously the order followed the host `LANG` (under `zh_CN` the Han groups sorted before the Latin `AI` group), which contradicts the ordering hosts rely on and made the palette reorder per user locale. Han group names now keep a single, stable order (`AI`, `文件`, `视图`, `设置`) everywhere.
