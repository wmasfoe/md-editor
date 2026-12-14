---
"@md-editor/shared": minor
"@md-editor/editor": minor
---

Render safe inline HTML in prose and apply the GFM tagfilter plus the existing HTML allowlist to every raw HTML token in the static HTML export.

`@md-editor/shared/html-safety` becomes the only home of the D5 allowlist and protocol rules (moved out of `@md-editor/editor`, which now imports it and no longer keeps a copy). `kbd` and `del` join the tag list with the same attribute policy as every other non-`a`/`img` tag (`title` only); denied attributes (`class`, `id`, `style`, `data-*`, `on*`, `srcdoc`, `width`, `height`) and unsafe schemes stay rejected. `decideSafeUrlAttribute` follows the same rules the editor already enforced through `sanitize-html`/`launder`: decode the value the way a browser does, drop control characters and HTML comments, require a whitelisted scheme, reject protocol-relative URLs, and drop the whole tag for `data:image/svg+xml` payloads.

`@md-editor/compiler` now rewrites raw HTML instead of passing it through. Inline tags (`A<br>B`, `<kbd>Cmd</kbd>`, `<u>under</u>`, `<sup>`, `<sub>`, `<del>`, `<span title>`) render as real HTML, and block-level raw HTML gets the same treatment, so `<script>`, `<iframe>`, `<style>`, `<xmp>` and the rest of the GFM tagfilter list are escaped to text (GFM 0.29 §6.11, example 657) and attributes are filtered by the allowlist. Comments are dropped from the visible output, and the whole path stays DOM-free so Node, workers and Quick Look keep working.

In the editor, inline HTML tags without attributes in the allowlist are projected as their semantic result (real `<br>`, `kbd`/`u`/`del`/`sup`/`sub` styling) and reveal their source as soon as the caret or selection touches them. Tags with attributes, tags outside the allowlist and dangerous tags are left as visible source and never executed; the table-cell rule (unconditional `<br>` only) is unchanged.
