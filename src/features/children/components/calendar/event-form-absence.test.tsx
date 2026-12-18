import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { parseIsoDate } from "@/lib/dates";
import { describeInEachTimeZone } from "../../../../../tests/time-zones";

// The sick-day form of the week calendar's create popover (#398). It starts on
// the date of the column it was opened for: weekStart is a calendar date (UTC
// midnight of the Monday), on every device.

const saveAbsence = vi.hoisted(() =>
  vi.fn<
    (input: {
      childId: string;
      date: string;
      note: string | null;
    }) => Promise<ActionResult<{ success: true }>>
  >(),
);
vi.mock("../../actions", () => ({ saveAbsenceAction: saveAbsence }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { EventFormAbsence } from "./event-form-absence";

beforeEach(() => {
  vi.clearAllMocks();
  saveAbsence.mockResolvedValue({ ok: true, data: { success: true } });
});

describeInEachTimeZone("EventFormAbsence", () => {
  it.each([
    [0, "2026-10-26"],
    [6, "2026-11-01"],
  ])(
    "starts on the column's date (weekday %i of the week of 26 Oct 2026) and saves it",
    async (weekday, date) => {
      const onSaved = vi.fn();
      const user = userEvent.setup();
      render(
        <EventFormAbsence
          childId="child-1"
          weekStart={parseIsoDate("2026-10-26")}
          weekday={weekday}
          subtitle="Ganzer Tag"
          onSaved={onSaved}
          onCancel={() => {}}
        />,
      );

      expect(screen.getByLabelText("Datum")).toHaveValue(date);
      await user.click(screen.getByRole("button", { name: "Anlegen" }));

      expect(saveAbsence).toHaveBeenCalledWith({
        childId: "child-1",
        date,
        note: null,
      });
      expect(onSaved).toHaveBeenCalled();
    },
  );
});
