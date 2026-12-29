import { afterEach, expect, it } from "vitest";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";

afterEach(() => useConfirmationStore.getState().resolveConfirmation("cancel"));

it("does not replace the resolver of an already visible confirmation", async () => {
  const store = useConfirmationStore.getState();
  const first = store.requestConfirmation({ title: "first", description: "first" });
  const second = store.requestConfirmation({ title: "second", description: "second" });
  expect(await second).toBe("cancel");
  expect(useConfirmationStore.getState().confirmation?.title).toBe("first");
  useConfirmationStore.getState().resolveConfirmation("secondary");
  expect(await first).toBe("secondary");
});
