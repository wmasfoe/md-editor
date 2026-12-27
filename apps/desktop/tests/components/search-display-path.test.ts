import { expect, it } from "vitest";
import {
  searchRelativePath,
  shortestSearchPaths,
} from "../../src/components/WorkspaceSearch/search-display-path";

it("keeps POSIX backslashes and finds the shortest unique suffix", () => {
  expect(searchRelativePath("/notes", "/notes/a\\b.md")).toBe("a\\b.md");
  const labels = shortestSearchPaths([
    "one/shared.md",
    "two/shared.md",
    "three/unique.md",
    "two/shared.md",
  ]);
  expect(labels.get("one/shared.md")).toBe("one/shared.md");
  expect(labels.get("two/shared.md")).toBe("two/shared.md");
  expect(labels.get("three/unique.md")).toBe("unique.md");
});
