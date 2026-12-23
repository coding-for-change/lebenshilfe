import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import type { SerializedSchool } from "../serialize";

// Deleting a school (#417): a school that children attend or a pool uses
// can't be deleted. The children would lose their school and its holiday
// plan, and a pool can't be without a school. The dialog says so first; the
// server refuses it too (tests/db/schools.test.ts).

const deleteSchool = vi.hoisted(() =>
  vi.fn<(id: string) => Promise<ActionResult<{ success: true }>>>(),
);
vi.mock("../actions", () => ({ deleteSchoolAction: deleteSchool }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { SchoolRowActions } from "./school-row-actions";

function school(childrenCount: number, poolNames: string[]): SerializedSchool {
  return {
    id: "school-park",
    name: "Schule am Park",
    address: null,
    placeId: null,
    lat: null,
    lng: null,
    childrenCount,
    poolNames,
    holidayPlan: null,
  };
}

async function askToDelete(childrenCount: number, poolNames: string[] = []) {
  const user = userEvent.setup();
  render(
    <SchoolRowActions
      school={school(childrenCount, poolNames)}
      onOpenDetails={() => {}}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Aktionen" }));
  await user.click(screen.getByRole("menuitem", { name: "Löschen" }));
  return { user, dialog: screen.getByRole("dialog") };
}

describe("SchoolRowActions: deleting a school", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deleteSchool.mockResolvedValue({ ok: true, data: { success: true } });
  });

  it.each<[string, number, string[], string]>([
    [
      "children attend",
      2,
      [],
      "Diese Schule wird noch von 2 Kindern besucht. Bitte zuerst den Kindern eine andere Schule zuweisen.",
    ],
    [
      "a pool uses",
      0,
      ["Pool Nord"],
      "Diese Schule wird noch vom Pool „Pool Nord“ verwendet. Bitte zuerst den Pool ändern oder löschen.",
    ],
    [
      "a child attends and pools use",
      1,
      ["Pool Nord", "Pool Süd"],
      "Diese Schule wird noch von 1 Kind besucht. Außerdem wird sie noch von den Pools „Pool Nord“ und „Pool Süd“ verwendet. Bitte zuerst dem Kind eine andere Schule zuweisen und die Pools ändern oder löschen.",
    ],
  ])(
    "says that a school %s can't be deleted, and deletes nothing",
    async (_, childrenCount, poolNames, reason) => {
      const { user, dialog } = await askToDelete(childrenCount, poolNames);

      expect(
        within(dialog).getByText("Schule kann nicht gelöscht werden"),
      ).toBeVisible();
      expect(dialog).toHaveTextContent(reason);
      expect(
        within(dialog).queryByRole("button", { name: "Löschen" }),
      ).toBeNull();

      await user.click(
        within(dialog).getByRole("button", { name: "Schließen" }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(deleteSchool).not.toHaveBeenCalled();
    },
  );

  it("deletes a school that no child attends and no pool uses, once confirmed", async () => {
    const { user, dialog } = await askToDelete(0);
    expect(dialog).toHaveTextContent("„Schule am Park“ wird gelöscht.");
    expect(dialog).not.toHaveTextContent("Schulzuordnung");

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Schule gelöscht."),
    );
    expect(deleteSchool).toHaveBeenCalledWith("school-park");
  });

  it("shows the server's refusal, when a child got the school since the page loaded", async () => {
    const refusal =
      "Diese Schule wird noch von 1 Kind besucht. Bitte zuerst dem Kind eine andere Schule zuweisen.";
    deleteSchool.mockResolvedValue({ ok: false, error: refusal });
    const { user, dialog } = await askToDelete(0);

    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
  });
});
