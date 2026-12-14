---
"@md-editor/shared": minor
"@md-editor/editor": minor
---

Decode HTML character references once, in the semantic layer, and stop double-escaping them in the static HTML export (CommonMark 0.31.2 §2.5, examples 25–30 and 32/37).

`@md-editor/shared/html-entities` is the new single implementation: a named/numeric reference must end with a semicolon, decimal references are limited to 7 digits and hex references to 6, unknown references stay literal, and every reference is decoded exactly once (`&amp;amp;` becomes the text `&amp;`). The decoder uses the full HTML5 entity table through a dedicated subpath entry, so packages that only need `ok`/`err` or `slugifyHeading` do not pay for it.

`@md-editor/compiler` now decodes text tokens and heading text before escaping (so `A&amp;B` renders as `A&B`, not `A&amp;amp;B`), and decodes link destinations and titles from the raw source slice in a single left-to-right pass, so backslash escapes still win over references (`[x](a\&amp;b)` keeps the literal `&amp;`) and an entity-built `javascript:` scheme is still rejected by the URL policy instead of becoming a clickable link.

`@md-editor/editor` shows decoded character references as their literal character in WYSIWYG and restores the source text (`&amp;`, `&#65;`) as soon as the caret or selection touches the reference, so the bytes on disk are never rewritten. Source mode keeps showing the raw spelling.

Two compatibility notes:

- Heading anchors for headings containing character references now follow the decoded visible text (`# A&amp;B` yields `ab` instead of `aampb`, and its legacy alias `a-b` instead of `a-amp-b`). Existing deep links using the old alias will not resolve.
- Markdown link destinations and image sources keep the standard CommonMark/GFM URL surface (`https`, `ftp`, `mailto`, `xmpp`, `tel`, `sms`, protocol-relative `//`, relative and POSIX paths, and Windows drive paths such as `C:/...` / `C:\...` still reach `resolveImageDataUrl`). Only script/data schemes are dropped (`javascript:`, `vbscript:`, non-image `data:` and `data:image/svg+xml` on images), including the entity-obfuscated forms that decoding can now surface (`&#106;avascript:`). Raw HTML attributes keep the stricter D5 allowlist unchanged.
