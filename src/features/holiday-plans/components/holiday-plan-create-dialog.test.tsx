import { fireEvent, screen } from "@testing-library/react";
import { renderWithConfig } from "../../../../tests/config";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// The dialog saves through a Server Action; these tests never save.
vi.mock("../actions", () => ({ createHolidayPlanAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { HolidayPlanCreateDialog } from "./holiday-plan-create-dialog";

function renderDialog() {
  const user = userEvent.setup();
  renderWithConfig(
    <HolidayPlanCreateDialog
      open
      onOpenChange={() => {}}
      onCreated={() => {}}
    />,
  );
  // The start and end of the range to add (native date inputs).
  const [start, end] = Array.from(
    document.body.querySelectorAll<HTMLInputElement>('input[type="date"]'),
  );
  const add = () =>
    user.click(screen.getByRole("button", { name: "Hinzufügen" }));
  return { user, start, end, add };
}

describe("HolidayPlanCreateDialog: adding a holiday range", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists the range with its dates", async () => {
    const { user, start, end, add } = renderDialog();
    fireEvent.change(start, { target: { value: "2026-12-21" } });
    fireEvent.change(end, { target: { value: "2027-01-02" } });
    await user.type(
      screen.getByPlaceholderText(/^Bezeichnung/),
      "Weihnachtsferien",
    );

    await add();

    expect(screen.getByText("Weihnachtsferien")).toBeVisible();
    expect(screen.getByText("21.12.2026 – 02.01.2027")).toBeVisible();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks for a range when the end is missing", async () => {
    const { start, add } = renderDialog();
    fireEvent.change(start, { target: { value: "2026-12-21" } });

    await add();

    expect(toast.error).toHaveBeenCalledWith("Bitte einen Zeitraum wählen.");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });
});
