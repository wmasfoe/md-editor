---
"@md-editor/core": patch
---

Sort `listAvailable` palette entries with a fixed `en-US` collator instead of the process-default collation, so group order no longer drifts with the host `LANG` (`zh_CN` used to put Han groups before Latin ones, contradicting the palette contract hosts rely on).
