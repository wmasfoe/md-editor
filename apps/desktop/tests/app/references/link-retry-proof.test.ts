import { expect, it } from "vitest";
import {
  extractReferenceSource,
  referenceRetryDigest,
} from "../../../src/app/references/reference-extraction";
import { inspectRetainedReference } from "../../../src/app/references/link-retry-proof";
import type { LinkUpdateEdit } from "../../../src/app/references/link-update-plan";

const root = "/ws";
const source = "/ws/notes/a.md";

async function inspect(original: string, current: string, destination = "next.md?q=1#part") {
  const before = extractReferenceSource(original);
  const reference = before.references[0]!;
  const edit: LinkUpdateEdit = {
    sourcePath: source,
    kind: reference.kind,
    targetRange: reference.targetRange,
    rawTarget: reference.rawTarget,
    newRawTarget: destination,
    line: 1,
    occurrence: before.occurrences[0]!,
    oldAbsolute: "/ws/notes/old.md",
    newAbsolute: `/ws/notes/${destination.split("?")[0]}`,
    retrySourceDigest: referenceRetryDigest(original),
  };
  return inspectRetainedReference(edit, current, extractReferenceSource(current), root);
}

it("proves a relative link in the original occurrence, including its query and fragment", async () => {
  expect(await inspect("[guide](old.md?q=1#part)", "[guide](./next.md?q=1#part)")).toEqual({
    status: "compliant",
  });
  expect(await inspect("[guide](old.md?q=1#part)", "[guide](next.md?q=2#part)")).toEqual({
    status: "edited",
  });
  expect(await inspect("[guide](<old.md?q=1#part>)", "[guide](next.md?q=1#part)")).toEqual({
    status: "unverified",
  });
});

it("does not adopt an existing same-label target or a shifted identical old occurrence", async () => {
  expect(
    await inspect(
      "[guide](old.md?q=1#part)\n\n[guide](next.md?q=1#part)",
      "[guide](next.md?q=1#part)",
    ),
  ).toEqual({ status: "unverified" });
  expect(
    await inspect(
      "[guide](old.md?q=1#part)\n\n[guide](old.md?q=1#part)",
      "[guide](next.md?q=1#part)\n\n[guide](old.md?q=1#part)",
    ),
  ).toEqual({ status: "unverified" });
});

it("recognizes the existing target when a rename returns to its original path", async () => {
  const markdown = "[guide](old.md?q=1#part)";
  expect(await inspect(markdown, markdown, "old.md?q=1#part")).toEqual({ status: "compliant" });
});
