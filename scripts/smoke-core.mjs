import assert from "node:assert/strict";

import {
  RawFragmentRangeError,
  collectRawFragments,
  createDocumentState,
  createEditorContent,
  markSaved,
  serializeEditorContent,
  serializeWithRawFragments,
  updateRawMarkdown,
} from "../packages/core/src/index.ts";

// A Markdown hard break is a real edit, even when the line endings normalize to LF.
const document = createDocumentState({ markdown: "# Heading\r\n\r\nFirst\r\nSecond\r\n" });
const edit = document.applyEditorChange("# Heading\r\n\r\nFirst  \r\nSecond\r\n", {
  kind: "renderer",
  clientId: "core-smoke",
  sequence: 1,
});
assert.equal(edit.status, "applied");
assert.equal(document.getSnapshot().isDirty, true);
const saved = document.beginSave({ kind: "prompt" }).markdownLf;
assert.equal(saved, "# Heading\n\nFirst  \nSecond\n");
assert.equal(createDocumentState({ markdown: saved }).getSnapshot().markdown, saved);

const content = createEditorContent({
  rawMarkdown: "# Current\n",
  savedRawMarkdown: "# Saved\n",
});
assert.equal(content.dirty, true);
assert.deepEqual(serializeEditorContent(content), {
  rawMarkdown: "# Current\n",
  rawFragments: [],
  dirty: true,
  saveAuthority: "rawMarkdown",
});
assert.equal(markSaved(updateRawMarkdown(content, "# Current\n\nNew\n")).dirty, false);

const rawMarkdown = [
  "---\r\n",
  'title:  "Spacing"\r\n',
  "---\r\n",
  "\r\n",
  '<Callout type="info">Keep **this**.</Callout>\r\n',
  "\r\n",
  '<UnknownCard prop="x" />\r\n',
].join("");
const rawResult = collectRawFragments(rawMarkdown);
assert.equal(serializeWithRawFragments(rawMarkdown, rawResult.rawFragments), rawMarkdown);
assert.deepEqual(
  rawResult.rawFragments.map((fragment) => fragment.kind),
  ["frontmatter", "unknownMdxFlow", "unknownMdxFlow"],
);

assert.throws(
  () => serializeWithRawFragments(`Inserted\n${rawMarkdown}`, rawResult.rawFragments),
  RawFragmentRangeError,
);

console.log("core smoke passed");
