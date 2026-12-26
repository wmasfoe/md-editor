---
"@md-editor/core": minor
"@md-editor/editor": minor
---

Add the editor-owned `editor.editGraphicalCodeBlock` keymap ID (default `Mod-Shift-Enter`). Only a unique opted-in provider matching the current fence language can open. No core command is registered.

Breaking change for 0.x hosts using `setKeymaps`: include this ID in the complete map to retain the shortcut. Use `resolveKeymaps(createBuiltInKeymaps(), overrides)` to preserve defaults or set the override to `null` to unbind it. Ordinary paragraph insertion above still works.
