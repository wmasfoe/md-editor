---
"@md-editor/plugin-sdk": patch
"@md-editor/editor": patch
---

Align strikethrough and extended autolinks with GFM 0.29-gfm: the CJK-friendly Lezer parser now accepts single-tilde `~text~` pairs (matching lengths only, three or more tildes stay literal), no longer pairs the inner `~~` of `~~~text~~~`, and ignores escaped tildes when detecting a run start; `toggleStrikethrough` unwraps single-tilde markers instead of producing `~~~text~~~`; editor autolink records now resolve `www.` to `http://` and bare emails to `mailto:`, and trim trailing dots on autolink ranges; the Marked lexer emits the real tilde run in strikethrough markers, recognizes bare `mailto:` / `xmpp:` protocol autolinks with their full range and destination, trims trailing dots, and keeps invalid protocol candidates (trailing `-` / `_`) literal instead of falling back to a truncated email autolink.
