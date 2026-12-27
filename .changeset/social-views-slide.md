---
"@md-editor/editor": patch
---

Keep keyboard input inside native media viewers, skip unavailable controls and preserve existing inert state across mounts. Nested viewers restore focus to their openers and respect host dialogs after widget teardown. With `takeFocus: false` the browser chooses initial focus inside the modal.

Localize the accessible name of original text in replacement suggestions through `translateEditorMessage`. React now uses the latest translator when the language changes, preserving pending suggestions even in read-only mode.
