import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  emptyAssignmentsByWeekday,
  type AssignmentsByWeekday,
} from "../weekday";
import type { ChildOption } from "./children-filter";
import { NewEntrySheet } from "./new-entry-sheet";

// The Server Actions the form calls (through runAction), replaced by mocks the
// tests control. The date field tests never save; the saving tests set what
// they return, an ActionResult like the real ones.
const save = vi.hoisted(() => ({
  createEvent: vi.fn(),
  createIndirectEventByName: vi.fn(),
  createPoolWorkEvent: vi.fn(),
  createVertretungRequest: vi.fn(),
  lookupVertretungPrefill: vi.fn(),
  reportChildSick: vi.fn(),
}));
vi.mock("../actions", () => ({
  createEventAction: save.createEvent,
  createIndirectEventByNameAction: save.createIndirectEventByName,
  createPoolWorkEventAction: save.createPoolWorkEvent,
}));
vi.mock("@/features/children/actions", () => ({
  reportChildSickAction: save.reportChildSick,
}));
vi.mock("@/features/vertretung-requests/actions", () => ({
  createVertretungRequestAction: save.createVertretungRequest,
  lookupVertretungPrefillAction: save.lookupVertretungPrefill,
}));
// The messages the form shows on saving.
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The real signature pad draws on a canvas, which jsdom does not have. A
// button stands in for signing. It is outside the sheet, which hides the rest
// of the page from assistive technology (so the tests find it by its text)
// and puts `pointer-events: none` on it (so the button opts out).
vi.mock("./signature-pad-dialog", () => ({
  SignaturePadDialog: ({
    open,
    onConfirm,
  }: {
    open: boolean;
    onConfirm: (png: string) => void;
  }) =>
    open ? (
      <button
        type="button"
        style={{ pointerEvents: "auto" }}
        // Like the real dialog on top of the sheet: a tap on it does not
        // count as a tap outside the sheet, which would close the sheet.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onConfirm(`data:image/png;base64,${"A".repeat(120)}`)}
      >
        Unterschrift bestätigen
      </button>
    ) : null,
}));

const FUTURE_DATE_ERROR =
  "Für einen Tag in der Zukunft kannst du nur Krankmeldungen eintragen.";

/** Opens the form at `now` (UTC) with `defaultDate` preselected, as the shell does. */
function openForm(now: string, defaultDate: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <NewEntrySheet
      open
      onOpenChange={() => {}}
      defaultDate={new Date(`${defaultDate}T00:00:00.000Z`)}
      assignedChildren={[]}
      assignmentsByWeekday={emptyAssignmentsByWeekday()}
      currentUserName="Testperson Eins"
      schedules={[]}
    />,
  );
  return screen.getByLabelText("Datum");
}

describe("NewEntrySheet date field", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Berlin is UTC+1 in winter: 23:30 UTC on 30 November is 00:30 on
  // 1 December in Berlin, while UTC still has 30 November.
  it("allows today's Berlin date at 00:30 in Berlin, but not tomorrow", () => {
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-01");

    expect(date).toHaveAttribute("max", "2026-12-01");
    expect(date).toHaveValue("2026-12-01");
  });

  it("keeps a future date at 00:30 in Berlin and says that work can't be entered for it", () => {
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-02");

    expect(date).toHaveValue("2026-12-02");
    expect(date).toHaveAttribute("max", "2026-12-01");
    expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);
  });

  it("allows today's Berlin date at 00:30 in Berlin in summer time", () => {
    // UTC+2: 22:30 UTC on 30 June is 00:30 on 1 July in Berlin.
    const date = openForm("2026-06-30T22:30:00.000Z", "2026-07-01");

    expect(date).toHaveAttribute("max", "2026-07-01");
    expect(date).toHaveValue("2026-07-01");
  });

  it("allows today's Berlin date at 00:30 on New Year's Day", () => {
    const date = openForm("2026-12-31T23:30:00.000Z", "2027-01-01");

    expect(date).toHaveAttribute("max", "2027-01-01");
    expect(date).toHaveValue("2027-01-01");
  });

  it("keeps the previous day as today until midnight in Berlin", () => {
    // 22:30 UTC is 23:30 on 30 November in Berlin.
    const date = openForm("2026-11-30T22:30:00.000Z", "2026-12-01");

    expect(date).toHaveAttribute("max", "2026-11-30");
    expect(date).toHaveValue("2026-12-01");
    expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);
  });

  it("allows a future date for an own sick report, and not for work", async () => {
    const user = userEvent.setup();
    const date = openForm("2026-11-30T23:30:00.000Z", "2026-12-01");

    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(date).not.toHaveAttribute("max");

    await user.click(screen.getByRole("button", { name: "Arbeit" }));
    expect(date).toHaveAttribute("max", "2026-12-01");
  });
});

// Saving from "Neuer Eintrag" (issue #391): work is entered once it has
// happened, sick reports (own and a child's) may be announced ahead. The form
// always shows the day picked in the main view.

const CHILD: ChildOption = {
  id: "child-1",
  firstName: "Lina",
  lastName: "Beispielkind",
  vorviertelstunde: false,
  nachviertelstunde: false,
};
// Assigned on every school day.
const ASSIGNMENTS: AssignmentsByWeekday = {
  ...emptyAssignmentsByWeekday(),
  mon: [CHILD.id],
  tue: [CHILD.id],
  wed: [CHILD.id],
  thu: [CHILD.id],
  fri: [CHILD.id],
};

// The time recording keeps one Date per selected day.
const days = new Map<string, Date>();
function day(iso: string) {
  if (!days.has(iso)) days.set(iso, new Date(`${iso}T00:00:00.000Z`));
  return days.get(iso)!;
}

/**
 * Mounts the sheet closed, as the time recording does: it stays mounted and
 * keeps its state between openings. `now` is UTC.
 */
function mountSheet(now: string, { inPool = false } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const onOpenChange = vi.fn();
  const sheet = (open: boolean, defaultDate: string) => (
    <NewEntrySheet
      open={open}
      onOpenChange={onOpenChange}
      defaultDate={day(defaultDate)}
      assignedChildren={[CHILD]}
      assignmentsByWeekday={ASSIGNMENTS}
      currentUserName="Testperson Eins"
      schedules={[]}
      inPool={inPool}
    />
  );
  let current = now.slice(0, 10);
  const view = render(sheet(false, current));
  return {
    onOpenChange,
    /** Picks `iso` in the main view and taps "Eintrag hinzufügen". */
    openOn(iso: string) {
      current = iso;
      view.rerender(sheet(true, iso));
      return screen.getByLabelText("Datum");
    },
    close() {
      view.rerender(sheet(false, current));
    },
  };
}

/** The Server Actions that save something. */
const saveActions = [
  save.createEvent,
  save.createIndirectEventByName,
  save.createPoolWorkEvent,
  save.createVertretungRequest,
  save.reportChildSick,
];

describe("NewEntrySheet saving", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
    save.reportChildSick.mockResolvedValue({
      ok: true,
      data: { success: true },
    });
    save.lookupVertretungPrefill.mockResolvedValue({
      ok: true,
      data: { matched: false },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The bug #362 fixes: after an own sick report the next opening showed
  // today instead of the picked day, so a run of sick reports landed on today.
  it("keeps the picked day after own sick reports for future days", async () => {
    const user = userEvent.setup();
    // Tuesday 1 December 2026, 10:00 in Berlin.
    const sheet = mountSheet("2026-12-01T09:00:00.000Z");

    for (const [i, picked] of [
      "2026-12-03",
      "2026-12-04",
      "2026-12-07",
    ].entries()) {
      const date = sheet.openOn(picked);
      expect(date).toHaveValue(picked);

      await user.click(screen.getByRole("button", { name: "Krank" }));
      await user.click(
        screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
      );
      await user.click(
        screen.getByRole("button", { name: "Speichern & signieren" }),
      );
      await user.click(screen.getByText("Unterschrift bestätigen"));

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledTimes(i + 1),
      );
      expect(sheet.onOpenChange).toHaveBeenLastCalledWith(false);
      expect(save.createEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "SICK", date: picked, childIds: [] }),
      );
      sheet.close();
    }
    expect(save.createEvent).toHaveBeenCalledTimes(3);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "Direkt",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Direkt" }));
      },
    },
    {
      kind: "Vertretung",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        await user.type(screen.getByLabelText("Name des Kindes"), "Max Muster");
      },
    },
    {
      kind: "Indirekt",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Indirekt" }));
        await user.type(
          screen.getByLabelText("Notiz (Pflicht)"),
          "Elterngespräch",
        );
      },
    },
    {
      kind: "pool work",
      inPool: true,
      fill: async () => {},
    },
  ])(
    "refuses $kind for a future day on saving, with a hint, and sends nothing",
    async ({ inPool, fill }) => {
      const user = userEvent.setup();
      const sheet = mountSheet("2026-12-01T09:00:00.000Z", { inPool });

      const date = sheet.openOn("2026-12-03");
      await fill(user);

      expect(date).toHaveValue("2026-12-03");
      expect(date).toHaveAttribute("aria-invalid", "true");
      expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);
      const save = screen.getByRole("button", {
        name: "Speichern & signieren",
      });
      expect(save).toBeEnabled();

      await user.click(save);

      expect(toast.error).toHaveBeenCalledWith(FUTURE_DATE_ERROR);
      expect(
        screen.queryByText("Unterschrift bestätigen"),
      ).not.toBeInTheDocument();
      for (const action of saveActions) expect(action).not.toHaveBeenCalled();
      expect(date).toHaveValue("2026-12-03");
      expect(sheet.onOpenChange).not.toHaveBeenCalled();
    },
  );

  it("limits the date field to today for work only, and reports a sick child for a future day", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet("2026-12-01T09:00:00.000Z");
    const date = sheet.openOn("2026-12-03");

    for (const kind of ["Direkt", "Vertretung", "Indirekt"]) {
      await user.click(screen.getByRole("button", { name: kind }));
      expect(date).toHaveAttribute("max", "2026-12-01");
    }

    await user.click(screen.getByRole("button", { name: "Krank" }));
    expect(date).not.toHaveAttribute("max");
    expect(date).not.toHaveAccessibleDescription();
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(date).not.toHaveAttribute("max");

    await user.click(screen.getByRole("button", { name: "Arbeit" }));
    expect(date).toHaveAttribute("max", "2026-12-01");

    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(screen.getByRole("button", { name: "Lina Beispielkind" }));
    expect(date).not.toHaveAttribute("max");
    expect(date).toHaveValue("2026-12-03");

    await user.click(screen.getByRole("button", { name: "Krank melden" }));

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.reportChildSick).toHaveBeenCalledWith({
      childId: CHILD.id,
      date: "2026-12-03",
      note: undefined,
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  // The hint and the save check use the Berlin date, as the server does.
  it.each([
    ["winter time", "2026-11-30T23:30:00.000Z", "2026-12-01", "2026-12-02"],
    ["summer time", "2026-06-30T22:30:00.000Z", "2026-07-01", "2026-07-02"],
  ])(
    "counts the 1st as today at 00:30 in Berlin (%s), while UTC still has the 30th",
    async (_, now, today, tomorrow) => {
      const user = userEvent.setup();
      const sheet = mountSheet(now);
      const date = sheet.openOn(today);

      expect(date).toHaveAttribute("max", today);
      expect(date).not.toHaveAccessibleDescription();

      fireEvent.change(date, { target: { value: tomorrow } });
      expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);

      fireEvent.change(date, { target: { value: today } });
      expect(date).not.toHaveAccessibleDescription();
      await user.click(
        screen.getByRole("button", { name: "Speichern & signieren" }),
      );
      await user.click(screen.getByText("Unterschrift bestätigen"));

      await waitFor(() =>
        expect(save.createEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "WORK",
            date: today,
            childIds: [CHILD.id],
          }),
        ),
      );
      expect(toast.error).not.toHaveBeenCalled();
    },
  );
});

// A cleared or half-typed date ("12.__.2026") leaves the date field's value
// empty. The form has `noValidate`, so the browser no longer stops it. The
// form refuses it before the signature, so nobody signs only to read
// "Ungültiges Datum." from the server afterwards (finding on #362).
describe("NewEntrySheet with an incomplete date", () => {
  const INVALID_DATE_ERROR = "Ungültiges Datum.";

  beforeEach(() => {
    vi.clearAllMocks();
    save.lookupVertretungPrefill.mockResolvedValue({
      ok: true,
      data: { matched: false },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      kind: "a Vertretung",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        await user.type(screen.getByLabelText("Name des Kindes"), "Max Muster");
      },
    },
    {
      kind: "an Indirekt entry",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Indirekt" }));
        await user.type(screen.getByLabelText("Name des Kindes"), "Max Muster");
        await user.type(
          screen.getByLabelText("Notiz (Pflicht)"),
          "Elterngespräch",
        );
      },
    },
    {
      kind: "pool work",
      inPool: true,
      fill: async () => {},
    },
    {
      kind: "an own sick report",
      inPool: false,
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole("button", { name: "Krank" }));
        await user.click(
          screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
        );
      },
    },
  ])(
    "refuses $kind before the signature, with a hint, and sends nothing",
    async ({ inPool, fill }) => {
      const user = userEvent.setup();
      // Tuesday 1 December 2026, 10:00 in Berlin.
      const sheet = mountSheet("2026-12-01T09:00:00.000Z", { inPool });
      const date = sheet.openOn("2026-12-01");
      expect(date).not.toHaveAccessibleDescription();

      fireEvent.change(date, { target: { value: "" } });
      await fill(user);

      expect(date).toHaveValue("");
      expect(date).toHaveAttribute("aria-invalid", "true");
      expect(date).toHaveAccessibleDescription(INVALID_DATE_ERROR);
      const saveButton = screen.getByRole("button", {
        name: "Speichern & signieren",
      });
      expect(saveButton).toBeEnabled();

      await user.click(saveButton);

      expect(toast.error).toHaveBeenCalledWith(INVALID_DATE_ERROR);
      expect(
        screen.queryByText("Unterschrift bestätigen"),
      ).not.toBeInTheDocument();
      for (const action of saveActions) expect(action).not.toHaveBeenCalled();
      expect(sheet.onOpenChange).not.toHaveBeenCalled();

      // Completing the date again removes the hint and leads to the signature.
      fireEvent.change(date, { target: { value: "2026-12-01" } });
      expect(date).not.toHaveAccessibleDescription();
      expect(date).not.toHaveAttribute("aria-invalid");
      await user.click(saveButton);
      expect(screen.getByText("Unterschrift bestätigen")).toBeInTheDocument();
    },
  );
});
