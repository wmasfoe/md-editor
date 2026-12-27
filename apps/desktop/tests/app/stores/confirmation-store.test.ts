import { expect, it } from "vitest";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";

it("preserves the visible confirmation, rejects a second request and accepts a later request", async () => {
  const { requestConfirmation, resolveConfirmation } = useConfirmationStore.getState();
  const first = requestConfirmation({
    title: "First",
    description: "Synthetic",
    confirmLabel: "Confirm",
  });
  const second = requestConfirmation({
    title: "Second",
    description: "Synthetic",
    confirmLabel: "Confirm",
  });
  await expect(second).resolves.toBe("cancel");
  expect(useConfirmationStore.getState().confirmation?.title).toBe("First");
  resolveConfirmation("secondary");
  await expect(first).resolves.toBe("secondary");
  const third = requestConfirmation({
    title: "Third",
    description: "Synthetic",
    confirmLabel: "Confirm",
  });
  expect(useConfirmationStore.getState().confirmation?.title).toBe("Third");
  resolveConfirmation("confirm");
  await expect(third).resolves.toBe("confirm");
});
