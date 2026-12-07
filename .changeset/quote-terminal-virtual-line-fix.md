---
"@md-editor/editor": patch
---

Fix terminal quote/list editing freeze and IME composition stall: keep Enter/Backspace/Delete working on the real empty last line below a terminal quote or list, stop ArrowLeft/ArrowUp from selecting the whole quote there, align block-marker protected ranges with the projected marker during IME composition so candidate updates are no longer rejected, and disarm the virtual trailing line activation when switching to source mode.
