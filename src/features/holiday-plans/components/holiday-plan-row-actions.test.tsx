import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { SerializedHolidayPlan } from "../serialize";

// Deleting a holiday plan (#424): a plan that schools still use can't be
// deleted, since its holidays decide on which days their children can have
// direct work. The dialog says so first; the server refuses it too
// (tests/db/holiday-plans.test.ts).

const deletePlan = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
);
vi.mock("../actions", () => ({ deleteHolidayPlanAction: deletePlan }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { HolidayPlanRowActions } from "./holiday-plan-row-actions";

function plan(schoolCount: number): SerializedHolidayPlan {
  return {
    id: "plan-nord",
    name: "Ferienplan Nord",
    schoolCount,
    holidays: [],
  };
}

async function askToDelete(schoolCount: number) {
  const user = userEvent.setup();
  render(
    <HolidayPlanRowActions
      plan={plan(schoolCount)}
      onOpenDetails={() => {}}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Aktionen" }));
  await user.click(screen.getByRole("menuitem", { name: "Löschen" }));
  return { user, dialog: screen.getByRole("dialog") };
}

describe("HolidayPlanRowActions: deleting a plan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deletePlan.mockResolvedValue({ ok: true, data: { success: true } });
  });

  it.each([
    [1, "1 Schule"],
    [2, "2 Schulen"],
  ])(
    "says that a plan %i school(s) use can't be deleted, and deletes nothing",
    async (schoolCount, schools) => {
      const { user, dialog } = await askToDelete(schoolCount);

      expect(
        within(dialog).getByText("Ferienplan kann nicht gelöscht werden"),
      ).toBeVisible();
      expect(dialog).toHaveTextContent(
        `Der Ferienplan wird noch von ${schools} verwendet und kann nicht gelöscht werden. Bitte zuerst unter „Schulen“ einen anderen Ferienplan zuweisen.`,
      );
      expect(
        within(dialog).queryByRole("button", { name: "Löschen" }),
      ).toBeNull();

      await user.click(
        within(dialog).getByRole("button", { name: "Schließen" }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(deletePlan).not.toHaveBeenCalled();
    },
  );

  it("deletes a plan that no school uses, once confirmed", async () => {
    const { user, dialog } = await askToDelete(0);
    expect(dialog).toHaveTextContent(
      "„Ferienplan Nord“ wird mit seinen Ferien gelöscht.",
    );

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Ferienplan gelöscht."),
    );
    expect(deletePlan).toHaveBeenCalledWith("plan-nord");
  });

  it("shows the server's refusal, when a school got the plan since the page loaded", async () => {
    const refusal =
      "Der Ferienplan wird noch von 1 Schule verwendet und kann nicht gelöscht werden. Bitte zuerst unter „Schulen“ einen anderen Ferienplan zuweisen.";
    deletePlan.mockResolvedValue({ ok: false, error: refusal });
    const { user, dialog } = await askToDelete(0);

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(toast.success).not.toHaveBeenCalled();
  });
});
