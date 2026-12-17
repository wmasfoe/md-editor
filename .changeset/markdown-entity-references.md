---
"@md-editor/shared": minor
"@md-editor/editor": minor
---

Decode HTML character references once, in the semantic layer, and stop double-escaping them in the static HTML export (CommonMark 0.31.2 §2.5, examples 25–30 and 32/37).

`@md-editor/shared/html-entities` is the new single implementation: a named/numeric reference must end with a semicolon, decimal references are limited to 7 digits and hex references to 6, unknown references stay literal, and every reference is decoded exactly once (`&amp;amp;` becomes the text `&amp;`). The decoder uses the full HTML5 entity table through a dedicated subpath entry, so packages that only need `ok`/`err` or `slugifyHeading` do not pay for it.

`@md-editor/compiler` now decodes text tokens before escaping (so `A&amp;B` renders as `A&B`, not `A&amp;amp;B`; heading visible text is decoded the same way while its id stays source-spelled), and decodes link destinations and titles from the raw source slice in a single left-to-right pass, so backslash escapes still win over references (`[x](a\&amp;b)` keeps the literal `&amp;`) and an entity-built `javascript:` scheme is still rejected by the URL policy instead of becoming a clickable link.

`@md-editor/editor` shows decoded character references as their literal character in WYSIWYG and restores the source text (`&amp;`, `&#65;`) as soon as the caret or selection touches the reference, so the bytes on disk are never rewritten. Source mode keeps showing the raw spelling.

Two compatibility notes:

- **Heading anchors are unchanged.** CommonMark does not specify heading ids, so the id, the legacy alias and the `-1`/`-2` de-duplication still follow the *source spelling* exactly as in the previous release: `# A&amp;B` keeps `id="aampb"` and the `a-amp-b` alias, and only the rendered visible text shows the decoded `&`. Existing deep links therefore keep working; no new slug rule was introduced and `data-heading-text` stays on the same basis as the id so the export template's anchor fallback cannot drift.
- Markdown link destinations and image sources keep the standard CommonMark/GFM URL surface (`https`, `ftp`, `mailto`, `xmpp`, `tel`, `sms`, protocol-relative `//`, relative and POSIX paths, and Windows drive paths such as `C:/...` / `C:\...` still reach `resolveImageDataUrl`). Only script/data schemes are dropped (`javascript:`, `vbscript:`, non-image `data:` and `data:image/svg+xml` on images), including the entity-obfuscated forms that decoding can now surface (`&#106;avascript:`). Raw HTML attributes keep the stricter D5 allowlist unchanged.
