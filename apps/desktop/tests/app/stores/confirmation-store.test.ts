import { expect, it } from "vitest";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";

it("settles a displaced confirmation without deciding the active request", async () => {
  const { requestConfirmation, resolveConfirmation } = useConfirmationStore.getState();
  const previous = requestConfirmation({
    title: "Previous",
    description: "Synthetic",
    confirmLabel: "Confirm",
  });
  const current = requestConfirmation({
    title: "Current",
    description: "Synthetic",
    confirmLabel: "Confirm",
  });
  await expect(previous).resolves.toBe("cancel");
  expect(useConfirmationStore.getState().confirmation?.title).toBe("Current");
  resolveConfirmation("secondary");
  await expect(current).resolves.toBe("secondary");
});
