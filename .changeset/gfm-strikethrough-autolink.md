---
"@md-editor/plugin-sdk": patch
"@md-editor/editor": patch
---

Align strikethrough and extended autolinks with GFM 0.29-gfm: the CJK-friendly Lezer parser now accepts single-tilde `~text~` pairs (matching lengths only, three or more tildes stay literal) and no longer pairs the inner `~~` of `~~~text~~~`; the Marked lexer emits the real tilde run in strikethrough markers and recognizes bare `mailto:` / `xmpp:` protocol autolinks with their full range and destination.
