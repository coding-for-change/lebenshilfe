import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { DatedBlock } from "@/lib/schedule";
import type { ComponentProps } from "react";
import { toast } from "sonner";
import { todayIsoBerlin } from "@/lib/dates";
import {
  describeInEachTimeZone,
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import { assignedOnWeekdays } from "../../../../tests/assigned-dates";
import { type AssignedChildIdsByDate } from "../weekday";
import type { ChildOption } from "./children-filter";
import { NewEntrySheet } from "./new-entry-sheet";
import type {
  ChildSchoolHolidayItem,
  PoolSchoolHolidayItem,
} from "./timesheet-shell";

// The Server Actions the form calls (through runAction), replaced by mocks the
// tests control. The date field tests never save; the saving tests set what
// they return, an ActionResult like the real ones.
const save = vi.hoisted(() => ({
  createEvent: vi.fn(),
  createIndirectEventByName: vi.fn(),
  createPoolWorkEvent: vi.fn(),
  createVertretungRequest: vi.fn(),
  reportChildSick: vi.fn(),
  getOwnChildrenInWeekOf: vi.fn(),
}));
vi.mock("../actions", () => ({
  createEventAction: save.createEvent,
  createIndirectEventByNameAction: save.createIndirectEventByName,
  createPoolWorkEventAction: save.createPoolWorkEvent,
  getOwnChildrenInWeekOfAction: save.getOwnChildrenInWeekOf,
}));
vi.mock("@/features/children/actions", () => ({
  reportChildSickAction: save.reportChildSick,
}));
// The form looks up no name: it fills in nothing for a typed one (decided
// 2026-12-23), so this is the only action it may call.
vi.mock("@/features/vertretung-requests/actions", () => ({
  createVertretungRequestAction: save.createVertretungRequest,
}));
// The messages the form shows on saving.
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The real signature pad draws on a canvas, which jsdom does not have. A
// button stands in for signing, next to the title, the line of what is signed
// and the signer the real dialog shows (the "signature-step" test id). It is
// outside the sheet, which hides the rest of the page from assistive
// technology (so the tests find it by its text and test id) and puts
// `pointer-events: none` on it (so the button opts out).
const SIGNATURE_PNG = vi.hoisted(
  () => `data:image/png;base64,${"A".repeat(120)}`,
);
vi.mock("./signature-pad-dialog", () => ({
  SignaturePadDialog: ({
    open,
    onConfirm,
    title,
    subtitle,
    signerLabel,
  }: {
    open: boolean;
    onConfirm: (png: string) => void;
    title: string;
    subtitle?: string;
    signerLabel: string;
  }) =>
    open ? (
      <div data-testid="signature-step">
        <p>{title}</p>
        <p>{subtitle}</p>
        <p>{signerLabel}</p>
        <button
          type="button"
          style={{ pointerEvents: "auto" }}
          // Like the real dialog on top of the sheet: a tap on it does not
          // count as a tap outside the sheet, which would close the sheet.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onConfirm(SIGNATURE_PNG)}
        >
          Unterschrift bestätigen
        </button>
      </div>
    ) : null,
}));

const FUTURE_DATE_ERROR =
  "Für einen Tag in der Zukunft können Sie nur Krankmeldungen eintragen.";

/** Opens the form at `now` (UTC) with `defaultDate` preselected, as the shell does. */
function openForm(now: string, defaultDate: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  render(
    <NewEntrySheet
      open
      onOpenChange={() => {}}
      todayIso={todayIsoBerlin(new Date(now))}
      defaultDate={new Date(`${defaultDate}T00:00:00.000Z`)}
      assignedChildren={[]}
      assignedChildIdsByDate={{}}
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

describe("NewEntrySheet on a device set to New York time", () => {
  // A calendar date is UTC midnight, which is still the evening before in New
  // York: read in the device's time zone, Saturday would be a Friday and
  // Monday a Sunday.
  beforeAll(() => {
    vi.stubEnv("TZ", "America/New_York");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WEEKEND_NOTE = /nur an Werktagen möglich/;

  it("says that work is not possible on a Saturday", () => {
    openForm("2027-02-08T12:00:00.000Z", "2027-02-06");

    expect(screen.getByText(WEEKEND_NOTE)).toBeInTheDocument();
  });

  it("allows work on a Monday", () => {
    openForm("2027-02-08T12:00:00.000Z", "2027-02-08");

    expect(screen.queryByText(WEEKEND_NOTE)).not.toBeInTheDocument();
  });
});

// The page's today is the later of the server's and the device's Berlin date
// (useBerlinToday). Here the server already has Monday 1 February, while the
// device clock still says Sunday 23:59:30 in Berlin. The form follows the
// page: it neither refuses the page's today nor changes a date the user picked.
describe("NewEntrySheet with a device clock behind the page's today", () => {
  const DEVICE_SUNDAY_235930_BERLIN = "2027-01-31T22:59:30.000Z";
  const PAGE_TODAY = "2027-02-01";

  function openFormBehind(defaultDate: string) {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(DEVICE_SUNDAY_235930_BERLIN),
    });
    render(
      <NewEntrySheet
        open
        onOpenChange={() => {}}
        todayIso={PAGE_TODAY}
        defaultDate={new Date(`${defaultDate}T00:00:00.000Z`)}
        assignedChildren={[]}
        assignedChildIdsByDate={{}}
        currentUserName="Testperson Eins"
        schedules={[]}
      />,
    );
    return screen.getByLabelText("Datum");
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows the page's today, not only the device's", () => {
    const date = openFormBehind(PAGE_TODAY);

    expect(date).toHaveAttribute("max", PAGE_TODAY);
    expect(date).toHaveValue(PAGE_TODAY);
    // The device's clock would call Monday a future day.
    expect(date).not.toHaveAttribute("aria-describedby");
  });

  it("keeps a future date and says that work can't be entered for it", () => {
    const date = openFormBehind("2027-02-03");

    expect(date).toHaveValue("2027-02-03");
    expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);
  });

  it("keeps a future own sick report's date when it becomes work, and says so", async () => {
    const user = userEvent.setup();
    const date = openFormBehind(PAGE_TODAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    fireEvent.change(date, { target: { value: "2027-02-05" } });
    expect(date).not.toHaveAttribute("aria-describedby");

    await user.click(screen.getByRole("button", { name: "Arbeit" }));

    expect(date).toHaveValue("2027-02-05");
    expect(date).toHaveAttribute("max", PAGE_TODAY);
    expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);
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
// The child is assigned from Monday to Friday.
const SCHOOL_WEEK = {
  mon: [CHILD.id],
  tue: [CHILD.id],
  wed: [CHILD.id],
  thu: [CHILD.id],
  fri: [CHILD.id],
};
const SCHOOL_DAYS: AssignedChildIdsByDate = assignedOnWeekdays(SCHOOL_WEEK);

// The time recording keeps one Date per selected day.
const days = new Map<string, Date>();
function day(iso: string) {
  if (!days.has(iso)) days.set(iso, new Date(`${iso}T00:00:00.000Z`));
  return days.get(iso)!;
}

/** What the time recording hands the sheet besides the day and the user. */
type SheetData = Pick<
  ComponentProps<typeof NewEntrySheet>,
  | "assignedChildren"
  | "assignedChildIdsByDate"
  | "schedules"
  | "substituteOn"
  | "events"
  | "inPool"
  | "childSchoolHolidays"
  | "poolSchoolHolidays"
>;

/**
 * Mounts the sheet closed, as the time recording does: it stays mounted and
 * keeps its state between openings. `now` is UTC. Without `initialData`, the
 * child is assigned on school days and has no Stundenplan.
 */
function mountSheet(now: string, initialData: Partial<SheetData> = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const onOpenChange = vi.fn();
  let data = initialData;
  let isOpen = false;
  const sheet = (open: boolean, defaultDate: string) => (
    <NewEntrySheet
      open={open}
      onOpenChange={onOpenChange}
      todayIso={todayIsoBerlin(new Date(now))}
      defaultDate={day(defaultDate)}
      assignedChildren={[CHILD]}
      assignedChildIdsByDate={SCHOOL_DAYS}
      currentUserName="Testperson Eins"
      schedules={[]}
      {...data}
    />
  );
  let current = now.slice(0, 10);
  const view = render(sheet(false, current));
  return {
    onOpenChange,
    /** Picks `iso` in the main view and taps "Eintrag hinzufügen". */
    openOn(iso: string) {
      current = iso;
      isOpen = true;
      view.rerender(sheet(true, iso));
      return screen.getByLabelText("Datum");
    },
    close() {
      isOpen = false;
      view.rerender(sheet(false, current));
    },
    /** The page loads its data again, as after a save: `next` replaces those parts. */
    reload(next: Partial<SheetData>) {
      data = { ...data, ...next };
      view.rerender(sheet(isOpen, current));
    },
    /**
     * The page loads its data again and nothing changed, as AutoRefresh does
     * every minute and when the user comes back: the same values, as new
     * objects.
     */
    refresh() {
      data = structuredClone(data);
      view.rerender(sheet(isOpen, current));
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
// Decided by the developer 2026-12-25: the Schulbegleiter is warned, not
// stopped, since they may have worked all the same.
describe("NewEntrySheet for work on a day the user is reported sick", () => {
  const NOW = "2026-12-03T09:00:00.000Z"; // a Thursday
  const sickOn = (iso: string, deleted = false) => ({
    id: `sick-${iso}`,
    type: "SICK" as const,
    date: day(iso),
    childId: null,
    startTime: null,
    endTime: null,
    deleted,
  });
  const warning = () =>
    screen.queryByText(/^Sie sind an diesem Tag krank gemeldet/);

  beforeEach(() => {
    vi.clearAllMocks();
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("warns at the date for every kind of work, and still saves", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(NOW, { events: [sickOn("2026-12-02")] });
    const date = sheet.openOn("2026-12-02");

    expect(date).toHaveAccessibleDescription(
      "Sie sind an diesem Tag krank gemeldet. Bitte prüfen Sie das Datum. Haben Sie trotzdem gearbeitet, können Sie den Eintrag speichern.",
    );
    for (const kind of ["Vertretung", "Indirekt", "Direkt"]) {
      await user.click(screen.getByRole("button", { name: kind }));
      expect(warning(), kind).toBeInTheDocument();
    }

    await user.click(
      screen.getByRole("button", { name: "Speichern & signieren" }),
    );
    await user.click(screen.getByText("Unterschrift bestätigen"));
    await waitFor(() =>
      expect(save.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: "WORK", date: "2026-12-02" }),
      ),
    );
  });

  it("warns in a pool too", () => {
    mountSheet(NOW, { inPool: true, events: [sickOn("2026-12-02")] }).openOn(
      "2026-12-02",
    );
    expect(warning()).toBeInTheDocument();
  });

  it("follows the date, and says nothing for a sick report or a deleted one", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(NOW, {
      events: [sickOn("2026-12-02"), sickOn("2026-12-01", true)],
    });
    const date = sheet.openOn("2026-12-03");
    expect(warning()).toBeNull();

    fireEvent.change(date, { target: { value: "2026-12-02" } });
    expect(warning()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Krank" }));
    expect(warning()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Arbeit" }));
    fireEvent.change(date, { target: { value: "2026-12-01" } });
    expect(warning()).toBeNull();
  });
});

describe("NewEntrySheet for an own sick report on a day with work", () => {
  const work = (
    id: string,
    startTime: string,
    endTime: string,
    over: { type?: "WORK" | "INDIRECT"; deleted?: boolean } = {},
  ) => ({
    id,
    type: "WORK" as const,
    date: day("2026-12-02"),
    childId: id,
    startTime,
    endTime,
    ...over,
  });
  const warning = () =>
    screen.queryByText(/^Sie haben an diesem Tag schon Arbeit eingetragen/);

  beforeEach(() => {
    vi.clearAllMocks();
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the recorded times once each, and still saves", async () => {
    const user = userEvent.setup();
    const date = mountSheet("2026-12-03T09:00:00.000Z", {
      events: [
        work("c", "13:00", "14:00", { type: "INDIRECT" }),
        work("a", "08:00", "12:00"),
        work("b", "08:00", "12:00"),
        work("d", "15:00", "16:00", { deleted: true }),
      ],
    }).openOn("2026-12-02");
    expect(warning()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Krank" }));
    // Not before the user says it is them: a child's sick report is no
    // contradiction.
    expect(warning()).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(date).toHaveAccessibleDescription(
      "Sie haben an diesem Tag schon Arbeit eingetragen (08:00–12:00, 13:00–14:00 Uhr). Bitte prüfen Sie das Datum. Stimmt beides, können Sie die Krankmeldung speichern.",
    );

    await user.click(
      screen.getByRole("button", { name: "Speichern & signieren" }),
    );
    await user.click(screen.getByText("Unterschrift bestätigen"));
    await waitFor(() =>
      expect(save.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: "SICK", date: "2026-12-02" }),
      ),
    );
  });

  it("says nothing for a child's sick report, or on a day without work", async () => {
    const user = userEvent.setup();
    const date = mountSheet("2026-12-03T09:00:00.000Z", {
      events: [work("a", "08:00", "12:00")],
    }).openOn("2026-12-02");
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(screen.getByRole("button", { name: "Lina Beispielkind" }));
    expect(warning()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Zurück" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(warning()).toBeInTheDocument();
    fireEvent.change(date, { target: { value: "2026-12-04" } });
    expect(warning()).toBeNull();
  });
});

describe("NewEntrySheet with an incomplete date", () => {
  const INVALID_DATE_ERROR = "Ungültiges Datum.";

  beforeEach(() => {
    vi.clearAllMocks();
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
/**
 * The form as the time recording shows it at `now` (UTC), with `defaultDate`
 * preselected. `todayIso` is the page's Berlin date, which moves on at
 * midnight on a page left open. With the child assigned on school days, a
 * work entry can be saved.
 */
function sheet(now: string, defaultDate: Date, open = true) {
  return (
    <NewEntrySheet
      open={open}
      onOpenChange={() => {}}
      todayIso={todayIsoBerlin(new Date(now))}
      defaultDate={defaultDate}
      assignedChildren={[CHILD]}
      assignedChildIdsByDate={SCHOOL_DAYS}
      currentUserName="Testperson Eins"
      schedules={[]}
    />
  );
}

/**
 * Opens the form at `now`; `moveTo` lets the clock and the page's today go on.
 * Like the shell, it hands the form the same Date object until the form is
 * opened for another day: a new one resets the form.
 */
function openFormAt(now: string, defaultDate: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  let shownDate = new Date(`${defaultDate}T00:00:00.000Z`);
  const { rerender } = render(sheet(now, shownDate));
  const moveTo = (later: string, { open = true, date = defaultDate } = {}) => {
    vi.setSystemTime(new Date(later));
    const next = new Date(`${date}T00:00:00.000Z`);
    if (next.getTime() !== shownDate.getTime()) shownDate = next;
    rerender(sheet(later, shownDate, open));
  };
  return { date: screen.getByLabelText("Datum"), moveTo };
}

const hint = () => screen.queryByText(/Inzwischen ist ein neuer Tag/);

// Berlin is UTC+1 in winter: 22:30 UTC is 23:30 in Berlin, 23:30 UTC is 00:30
// on the next day.
const TUESDAY_2330_BERLIN = "2027-02-02T22:30:00.000Z";
const WEDNESDAY_0030_BERLIN = "2027-02-02T23:30:00.000Z";

// A form left open overnight keeps its date, so nothing typed is lost. When
// that date is still the day the form was opened on, the form says so at the
// field. The day changes at midnight in Berlin; the tests run on devices in
// other time zones, so they don't pass by chance with the device's own date.
describe.each(["UTC", "America/New_York"])(
  "NewEntrySheet left open past midnight, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("says at the date field that the date is now yesterday, and keeps it", () => {
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(hint()).toBeVisible();
      expect(date).toHaveAccessibleDescription(
        "Inzwischen ist ein neuer Tag: Das Datum ist gestern. Bitte prüfen.",
      );
      // The date stays, and the entry can still be saved.
      expect(date).toHaveValue("2027-02-02");
      expect(
        screen.getByRole("button", { name: "Speichern & signieren" }),
      ).toBeEnabled();
    });

    it("says how many days back the date lies after a weekend", () => {
      // Friday 16:00 and Monday 08:00 in Berlin.
      const { date, moveTo } = openFormAt(
        "2027-02-05T15:00:00.000Z",
        "2027-02-05",
      );

      moveTo("2027-02-08T07:00:00.000Z");

      expect(date).toHaveAccessibleDescription(
        "Inzwischen ist ein neuer Tag: Das Datum liegt 3 Tage zurück. Bitte prüfen.",
      );
      expect(date).toHaveValue("2027-02-05");
    });

    it("gives no hint for an earlier day the user picked in the form", () => {
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      fireEvent.change(date, { target: { value: "2027-02-01" } });

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(date).toHaveValue("2027-02-01");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");
    });

    it("gives no hint for an earlier day the form was opened on", () => {
      // The user went back a day in the day view and pressed "+".
      const { date, moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-01");

      moveTo(WEDNESDAY_0030_BERLIN);

      expect(date).toHaveValue("2027-02-01");
      expect(hint()).toBeNull();
    });

    it("gives no hint on a form opened on the new day", () => {
      const { date } = openFormAt(WEDNESDAY_0030_BERLIN, "2027-02-03");

      expect(date).toHaveValue("2027-02-03");
      expect(hint()).toBeNull();
      expect(date).not.toHaveAttribute("aria-describedby");
    });

    it("gives no hint on a form reopened on the new day, also for the day before", () => {
      const { moveTo } = openFormAt(TUESDAY_2330_BERLIN, "2027-02-02");
      moveTo(TUESDAY_2330_BERLIN, { open: false });

      // Closed over midnight, then opened again for Tuesday on purpose.
      moveTo(WEDNESDAY_0030_BERLIN, { open: false });
      moveTo(WEDNESDAY_0030_BERLIN, { date: "2027-02-02" });

      expect(screen.getByLabelText("Datum")).toHaveValue("2027-02-02");
      expect(hint()).toBeNull();
    });

    // Sunday 31 January, 23:58 in Berlin; midnight brings Monday 1 February.
    const SUNDAY_2358_BERLIN = "2027-01-31T22:58:00.000Z";
    const MONDAY_0000_BERLIN = "2027-01-31T23:00:00.000Z";

    it("keeps an own sick report for a future day over midnight", async () => {
      const user = userEvent.setup();
      const { date, moveTo } = openFormAt(SUNDAY_2358_BERLIN, "2027-01-31");
      await user.click(screen.getByRole("button", { name: "Krank" }));
      await user.click(
        screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
      );
      fireEvent.change(date, { target: { value: "2027-02-05" } });

      moveTo(MONDAY_0000_BERLIN);

      // Still Friday, with no limit and nothing to refuse.
      expect(date).toHaveValue("2027-02-05");
      expect(date).not.toHaveAttribute("max");
      expect(date).not.toHaveAttribute("aria-describedby");
      expect(
        screen.getByRole("button", { name: "Speichern & signieren" }),
      ).toBeEnabled();
    });

    it("checks a work entry's date again when the day changes", () => {
      const { date, moveTo } = openFormAt(SUNDAY_2358_BERLIN, "2027-01-31");
      fireEvent.change(date, { target: { value: "2027-02-01" } });
      // Monday is tomorrow at 23:58 on Sunday.
      expect(date).toHaveAttribute("max", "2027-01-31");
      expect(date).toHaveAccessibleDescription(FUTURE_DATE_ERROR);

      moveTo(MONDAY_0000_BERLIN);

      // At midnight Monday is today: the same date may be saved now.
      expect(date).toHaveValue("2027-02-01");
      expect(date).toHaveAttribute("max", "2027-02-01");
      expect(date).not.toHaveAttribute("aria-invalid");
      expect(date).not.toHaveAttribute("aria-describedby");
    });
  },
);

// What the Schulbegleiter signs and what is sent, for each kind of entry. The
// signature step shows the day, the times and the duration that are signed;
// the action gets the same values and the signature.

// Tuesday 1 December 2026, 10:00 in Berlin.
const TUESDAY_1000_BERLIN = "2026-12-01T09:00:00.000Z";
const TUESDAY = "2026-12-01";
const GENERIC_ACTION_ERROR =
  "Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut. Wenn der Fehler bleibt, wenden Sie sich an den Support.";

const TOM: ChildOption = {
  id: "child-2",
  firstName: "Tom",
  lastName: "Testkind",
  vorviertelstunde: false,
  nachviertelstunde: false,
};

const signatureStep = () => within(screen.getByTestId("signature-step"));
const saveButton = () =>
  screen.getByRole("button", { name: "Speichern & signieren" });

/** Sets a time field as the phone's time picker does. */
function setTime(label: "Start" | "Ende", value: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), {
    target: { value },
  });
}

async function sign(user: ReturnType<typeof userEvent.setup>) {
  await user.click(saveButton());
  await user.click(signatureStep().getByText("Unterschrift bestätigen"));
}

describe("NewEntrySheet: what each kind of entry signs and sends", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
    save.createPoolWorkEvent.mockResolvedValue({
      ok: true,
      data: { signatureKey: "k" },
    });
    save.createVertretungRequest.mockResolvedValue({
      ok: true,
      data: { status: "QUEUED" },
    });
    save.reportChildSick.mockResolvedValue({
      ok: true,
      data: { success: true },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("signs and saves direct work for the day's child", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    expect(screen.getByText("Kind:").parentElement).toHaveTextContent(
      "Kind: Lina Beispielkind",
    );

    setTime("Start", "07:30");
    setTime("Ende", "12:15");
    await user.type(screen.getByLabelText("Notiz (optional)"), " Ausflug ");
    expect(screen.getByText("Dauer: 4h 45m")).toBeVisible();
    await user.click(saveButton());

    expect(signatureStep().getByText("Arbeitszeit bestätigen")).toBeVisible();
    expect(
      signatureStep().getByText("2026-12-01 · 07:30–12:15 · 4h 45m"),
    ).toBeVisible();
    expect(
      signatureStep().getByText("Testperson Eins (Mitarbeiter)"),
    ).toBeVisible();
    expect(save.createEvent).not.toHaveBeenCalled();

    await user.click(signatureStep().getByText("Unterschrift bestätigen"));

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createEvent).toHaveBeenCalledTimes(1);
    expect(save.createEvent).toHaveBeenCalledWith({
      type: "WORK",
      date: TUESDAY,
      childIds: [CHILD.id],
      startTime: "07:30",
      endTime: "12:15",
      note: "Ausflug",
      signaturePngBase64: SIGNATURE_PNG,
    });
    expect(toast.success).toHaveBeenCalledWith("Eintrag gespeichert (1 Kind)");
  });

  it("saves direct work for every child picked, with one signature", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, TOM],
      assignedChildIdsByDate: assignedOnWeekdays({
        tue: [CHILD.id, TOM.id],
      }),
    });
    sheet.openOn(TUESDAY);

    // Two children that day: none is picked for the Schulbegleiter.
    expect(saveButton()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Tom Testkind" }));
    await user.click(
      screen.getByRole("checkbox", { name: "Lina Beispielkind" }),
    );
    await user.type(screen.getByLabelText("Notiz (optional)"), "   ");
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createEvent).toHaveBeenCalledTimes(1);
    expect(save.createEvent).toHaveBeenCalledWith({
      type: "WORK",
      date: TUESDAY,
      childIds: [TOM.id, CHILD.id],
      startTime: "08:00",
      endTime: "17:00",
      note: undefined,
      signaturePngBase64: SIGNATURE_PNG,
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Eintrag gespeichert (2 Kinder)",
    );
  });

  it("saves pool work without a child", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, { inPool: true });
    sheet.openOn(TUESDAY);

    expect(screen.queryByRole("button", { name: "Direkt" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vertretung" })).toBeNull();
    expect(screen.queryByText(/Kind:/)).toBeNull();
    setTime("Start", "09:00");
    setTime("Ende", "13:00");
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createPoolWorkEvent).toHaveBeenCalledWith({
      date: TUESDAY,
      startTime: "09:00",
      endTime: "13:00",
      note: undefined,
      signaturePngBase64: SIGNATURE_PNG,
    });
    expect(save.createEvent).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Eintrag gespeichert");
  });

  it.each([
    ["CREATED", "Indirekte Leistung gespeichert"],
    ["QUEUED", "Erfasst, die Verwaltung prüft."],
  ])(
    "saves an indirect service for the named child, with a note (%s)",
    async (status, message) => {
      save.createIndirectEventByName.mockResolvedValue({
        ok: true,
        data: { status, requestId: "request-1" },
      });
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      sheet.openOn(TUESDAY);
      await user.click(screen.getByRole("button", { name: "Indirekt" }));

      // The day's child is filled in, picked from the user's own list, so
      // the form doesn't ask about it (decided 2026-12-24); the note is
      // required.
      expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
        "Lina Beispielkind",
      );
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(saveButton()).toBeDisabled();
      setTime("Start", "14:00");
      setTime("Ende", "15:30");
      await user.type(
        screen.getByLabelText("Notiz (Pflicht)"),
        "Elterngespräch",
      );
      await user.click(saveButton());
      expect(
        signatureStep().getByText("Indirekte Leistung bestätigen"),
      ).toBeVisible();
      expect(
        signatureStep().getByText("2026-12-01 · 14:00–15:30 · 1h 30m"),
      ).toBeVisible();
      await user.click(signatureStep().getByText("Unterschrift bestätigen"));

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createIndirectEventByName).toHaveBeenCalledWith({
        childNameText: "Lina Beispielkind",
        date: TUESDAY,
        startTime: "14:00",
        endTime: "15:30",
        note: "Elterngespräch",
        signaturePngBase64: SIGNATURE_PNG,
        ownChildAnswer: { answer: "yes", childId: CHILD.id },
      });
      expect(save.createEvent).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith(message);
    },
  );

  // Whether a typed name is the name of a child, the form shows the same for
  // it: no times, no quarter hours, and the same message (decided
  // 2026-12-23).
  it("fills in nothing for a typed name, saves the typed times, and says the admin checks it", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    const start = screen.getByLabelText(/^Start/);
    const end = screen.getByLabelText(/^Ende/);
    const before = [
      (start as HTMLInputElement).value,
      (end as HTMLInputElement).value,
    ];
    await user.type(screen.getByLabelText("Name des Kindes"), "Max Muster");
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));

    expect([
      (start as HTMLInputElement).value,
      (end as HTMLInputElement).value,
    ]).toEqual(before);
    expect(screen.queryByText(/genehmigt · Abrechnung/)).toBeNull();
    expect(screen.queryByText("(ohne ¼-Std.)")).toBeNull();
    expect(
      screen.getByText(/Jeden anderen Namen prüft die Verwaltung/),
    ).toBeVisible();
    setTime("Start", "08:15");
    setTime("Ende", "12:45");

    await user.click(saveButton());
    expect(signatureStep().getByText("Vertretung bestätigen")).toBeVisible();
    expect(
      signatureStep().getByText(
        "2026-12-01 · Vertretung · 08:15–12:45 · 4h 30m",
      ),
    ).toBeVisible();
    await user.click(signatureStep().getByText("Unterschrift bestätigen"));

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createVertretungRequest).toHaveBeenCalledWith({
      childNameText: "Max Muster",
      date: TUESDAY,
      startTime: "08:15",
      endTime: "12:45",
      signaturePngBase64: SIGNATURE_PNG,
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Erfasst, die Verwaltung prüft.",
    );
  });

  it("says that a Vertretung the server saved at once is saved", async () => {
    save.createVertretungRequest.mockResolvedValue({
      ok: true,
      data: { status: "CREATED" },
    });
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    await user.type(screen.getByLabelText("Name des Kindes"), "Max Muster");
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(toast.success).toHaveBeenCalledWith("Vertretung gespeichert.");
  });

  const MIA_VERTRETUNG = ["08:00", "10:00", "11:00", "12:00"] as const;
  const miaBlocks = (date: string) => [
    {
      id: "block-2",
      date,
      childId: "mia",
      childName: "Mia Vertretungskind",
      startTime: MIA_VERTRETUNG[2],
      endTime: MIA_VERTRETUNG[3],
      vorviertelstunde: true,
      nachviertelstunde: false,
    },
    {
      id: "block-1",
      date,
      childId: "mia",
      childName: "Mia Vertretungskind",
      startTime: MIA_VERTRETUNG[0],
      endTime: MIA_VERTRETUNG[1],
      vorviertelstunde: true,
      nachviertelstunde: false,
    },
  ];

  it("fills in the day's planned Vertretung, and offers its other block", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("10:00");
    // The block's hint comes with the block (#465).
    expect(
      screen.getByText(/Vorviertelstunde genehmigt · Abrechnung/),
    ).toHaveTextContent("Vorviertelstunde genehmigt · Abrechnung ab 07:45.");

    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("11:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("12:00");
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createVertretungRequest).toHaveBeenCalledWith({
      childNameText: "Mia Vertretungskind",
      date: TUESDAY,
      startTime: "11:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE_PNG,
    });
  });

  it("fills in only the name of a planned Vertretung whose time is not known, and saves the typed times", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        { ...miaBlocks(TUESDAY)[0], startTime: null, endTime: null },
      ],
    });
    sheet.openOn(TUESDAY);
    const start = (screen.getByLabelText(/^Start/) as HTMLInputElement).value;
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByLabelText(/^Start/)).toHaveValue(start);
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: "08:00" },
    });
    fireEvent.change(screen.getByLabelText(/^Ende/), {
      target: { value: "09:00" },
    });
    await sign(user);

    await waitFor(() =>
      expect(save.createVertretungRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          childNameText: "Mia Vertretungskind",
          startTime: "08:00",
          endTime: "09:00",
        }),
      ),
    );
  });

  type Entry = NonNullable<SheetData["events"]>[number];
  /** The Schulbegleiter's entry for Mia on Tuesday. */
  const miaEntry = (
    startTime: string | null,
    endTime: string | null,
    more: Partial<Entry> = {},
  ): Entry => ({
    id: `entry-${startTime}`,
    type: "WORK",
    date: day(TUESDAY),
    childId: "mia",
    startTime,
    endTime,
    ...more,
  });
  /** The times of the blocks of Mia's Vertretung the form offers. */
  const offeredMiaBlocks = () =>
    screen
      .queryAllByRole("button", { name: /Mia Vertretungskind/ })
      .map((b) => b.textContent?.match(/\d\d:\d\d–\d\d:\d\d/)?.[0]);

  // A Vertretung with two blocks is recorded as two entries, one per block
  // (#469): the form offers each block until it has an entry.
  it("offers a planned Vertretung's other block once one block has an entry, and saves it", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(offeredMiaBlocks()).toEqual(["08:00–10:00", "11:00–12:00"]);
    await sign(user);
    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createVertretungRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ startTime: "08:00", endTime: "10:00" }),
    );

    // The form closes, and the page loads the new entry.
    sheet.close();
    sheet.reload({ events: [miaEntry("08:00", "10:00")] });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(offeredMiaBlocks()).toEqual(["11:00–12:00"]);
    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByLabelText(/^Start/)).toHaveValue("11:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("12:00");
    await sign(user);

    await waitFor(() =>
      expect(save.createVertretungRequest).toHaveBeenCalledTimes(2),
    );
    expect(save.createVertretungRequest).toHaveBeenLastCalledWith({
      childNameText: "Mia Vertretungskind",
      date: TUESDAY,
      startTime: "11:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE_PNG,
    });
  });

  it("fills in the planned Vertretung again on a form closed on Vertretung and opened again", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    sheet.close();

    // It opens on "Direkt", as every time.
    sheet.openOn(TUESDAY);
    expect(screen.queryByLabelText("Name des Kindes")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("10:00");
  });

  // Start and End are shared by every kind of work, and "Direkt" fills in its
  // own times (here the fallback 08:00–17:00).
  it("keeps a Vertretung's block when the Schulbegleiter looks at another kind of work and comes back", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    await user.click(screen.getByRole("button", { name: "Direkt" }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("17:00");

    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("10:00");

    // A block picked by hand comes back too.
    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));
    await user.click(screen.getByRole("button", { name: "Indirekt" }));
    setTime("Start", "14:00");
    setTime("Ende", "15:00");
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("11:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("12:00");
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createVertretungRequest).toHaveBeenCalledWith({
      childNameText: "Mia Vertretungskind",
      date: TUESDAY,
      startTime: "11:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE_PNG,
    });
  });

  it("does not offer a planned Vertretung once each of its blocks has an entry that day", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
      events: [miaEntry("08:00", "10:00"), miaEntry("11:00", "12:00")],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText("Name des Kindes")).toHaveValue("");
    expect(
      screen.queryByRole("button", { name: /Mia Vertretungskind/ }),
    ).toBeNull();
  });

  it("offers a block again whose entry was withdrawn", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
      events: [miaEntry("08:00", "10:00", { deleted: true })],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(offeredMiaBlocks()).toEqual(["08:00–10:00", "11:00–12:00"]);
    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("10:00");
  });

  // An entry takes every block its time overlaps, as the server's check of
  // overlapping entries counts it (#478): it would refuse that block anyway.
  it.each<[string, Entry, string[]]>([
    [
      "an entry for part of a block",
      miaEntry("08:00", "09:30"),
      ["11:00–12:00"],
    ],
    [
      "an entry at times a little off the plan",
      miaEntry("08:10", "09:50"),
      ["11:00–12:00"],
    ],
    ["an entry across the break", miaEntry("09:30", "11:30"), []],
    [
      "an entry that only touches the blocks",
      miaEntry("10:00", "11:00"),
      ["08:00–10:00", "11:00–12:00"],
    ],
    ["an entry without times", miaEntry(null, null), []],
    [
      "indirect hours for the child",
      miaEntry("11:30", "12:30", { type: "INDIRECT" }),
      ["08:00–10:00"],
    ],
    [
      "an entry for another child",
      miaEntry("08:00", "10:00", { childId: CHILD.id }),
      ["08:00–10:00", "11:00–12:00"],
    ],
    [
      "an entry on another day",
      miaEntry("08:00", "10:00", { date: day("2026-11-30") }),
      ["08:00–10:00", "11:00–12:00"],
    ],
  ])("after %s, offers the blocks it leaves open", async (_, entry, open) => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: miaBlocks(TUESDAY),
      events: [entry],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(offeredMiaBlocks()).toEqual(open);
  });

  it("signs and saves the Schulbegleiter's own sick day, with a note", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    // At most 191 characters, like every other note (decided 2026-12-21).
    expect(screen.getByLabelText("Notiz (optional)")).toHaveAttribute(
      "maxLength",
      "191",
    );
    // Admins see it in the Schulbegleiter's sick days (decided 2026-12-21).
    expect(
      screen.getByLabelText("Notiz (optional)"),
    ).toHaveAccessibleDescription("Die Verwaltung kann diese Notiz sehen.");
    await user.type(screen.getByLabelText("Notiz (optional)"), "Arzttermin");
    await user.click(saveButton());

    expect(signatureStep().getByText("Krankheit bestätigen")).toBeVisible();
    expect(
      signatureStep().getByText("2026-12-01 · Krank · ganztägig"),
    ).toBeVisible();
    await user.click(signatureStep().getByText("Unterschrift bestätigen"));

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createEvent).toHaveBeenCalledWith({
      type: "SICK",
      date: TUESDAY,
      childIds: [],
      note: "Arzttermin",
      signaturePngBase64: SIGNATURE_PNG,
    });
    expect(toast.success).toHaveBeenCalledWith("Krankheit gespeichert");
  });

  it("says that the admins see the note only on the own sick report, not on work or indirect hours", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    const hint = () =>
      screen.queryByText("Die Verwaltung kann diese Notiz sehen.");

    await user.click(screen.getByRole("button", { name: "Direkt" }));
    expect(screen.getByLabelText("Notiz (optional)")).toBeVisible();
    expect(hint()).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Indirekt" }));
    expect(screen.getByLabelText("Notiz (Pflicht)")).toBeVisible();
    expect(hint()).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    expect(hint()).toBeVisible();
  });

  it("reports the day's child sick without a signature, and can go back", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(screen.getByRole("button", { name: "Lina Beispielkind" }));
    await user.type(screen.getByLabelText("Notiz (optional)"), "Fieber");
    // Only the own sick report says that the admins see its note.
    expect(
      screen.queryByText("Die Verwaltung kann diese Notiz sehen."),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Zurück" }));
    expect(screen.getByText("Wer ist krank?")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Lina Beispielkind" }));
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("");
    expect(
      screen.getByText("Kind krank melden").parentElement,
    ).toHaveTextContent("Lina Beispielkind · 01.12.2026");
    await user.type(
      screen.getByLabelText("Notiz (optional)"),
      "Eltern haben angerufen",
    );
    await user.click(screen.getByRole("button", { name: "Krank melden" }));

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.reportChildSick).toHaveBeenCalledTimes(1);
    expect(save.reportChildSick).toHaveBeenCalledWith({
      childId: CHILD.id,
      date: TUESDAY,
      note: "Eltern haben angerufen",
    });
    expect(screen.queryByTestId("signature-step")).toBeNull();
    expect(save.createEvent).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Lina wurde krank gemeldet.");
  });
});

describe("NewEntrySheet when saving is refused", () => {
  const LOCKED =
    "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the entry and the signature step open with the server's message", async () => {
    save.createEvent.mockResolvedValue({ ok: false, error: LOCKED });
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    setTime("Start", "07:30");

    await sign(user);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(LOCKED));
    expect(toast.success).not.toHaveBeenCalled();
    expect(sheet.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("signature-step")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Start/)).toHaveValue("07:30");
  });

  it("says that something went wrong when the request fails", async () => {
    save.createEvent.mockRejectedValue(new Error("fetch failed"));
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);

    await sign(user);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(GENERIC_ACTION_ERROR),
    );
    expect(sheet.onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps a child's sick report open with the server's message", async () => {
    save.reportChildSick.mockResolvedValue({
      ok: false,
      error: "Kind nicht gefunden.",
    });
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(screen.getByRole("button", { name: "Lina Beispielkind" }));

    await user.click(screen.getByRole("button", { name: "Krank melden" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Kind nicht gefunden."),
    );
    expect(sheet.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Krank melden" })).toBeEnabled();
  });
});

describe("NewEntrySheet: an end before the start", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { kind: "Direkt", inPool: false, name: null },
    { kind: "Vertretung", inPool: false, name: "Max Muster" },
    { kind: "Indirekt", inPool: false, name: null },
    { kind: "pool work", inPool: true, name: null },
  ])(
    "is refused for $kind before the signature",
    async ({ kind, inPool, name }) => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN, { inPool });
      sheet.openOn(TUESDAY);
      if (!inPool) await user.click(screen.getByRole("button", { name: kind }));
      if (name) await user.type(screen.getByLabelText("Name des Kindes"), name);
      if (kind === "Indirekt") {
        await user.type(
          screen.getByLabelText("Notiz (Pflicht)"),
          "Vorbereitung",
        );
      }
      expect(saveButton()).toBeEnabled();

      setTime("Start", "12:00");
      setTime("Ende", "08:00");

      expect(screen.getByText("Ende muss nach Start liegen")).toBeVisible();
      expect(saveButton()).toBeDisabled();
      await user.click(saveButton());
      expect(screen.queryByTestId("signature-step")).toBeNull();
      for (const action of saveActions) expect(action).not.toHaveBeenCalled();

      setTime("Ende", "13:30");
      expect(screen.getByText("Dauer: 1h 30m")).toBeVisible();
      expect(saveButton()).toBeEnabled();
    },
  );
});

// Saturday 28 November 2026; the page's today is Monday the 30th. The date is
// a calendar date: read in the device's time zone it would be Friday in Los
// Angeles.
describe.each(NON_BERLIN_TIME_ZONES)(
  "NewEntrySheet on a weekend day, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    beforeEach(() => {
      vi.clearAllMocks();
      save.createIndirectEventByName.mockResolvedValue({
        ok: true,
        data: { status: "CREATED" },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // Even with the child assigned on Saturdays, so that only the weekend
    // stops the entry.
    const EVERY_DAY: AssignedChildIdsByDate = assignedOnWeekdays({
      ...SCHOOL_WEEK,
      sat: [CHILD.id],
      sun: [CHILD.id],
    });

    it.each([
      { kind: "direct work", inPool: false },
      { kind: "pool work", inPool: true },
    ])("refuses $kind", async ({ inPool }) => {
      const user = userEvent.setup();
      const sheet = mountSheet("2026-11-30T09:00:00.000Z", {
        assignedChildIdsByDate: EVERY_DAY,
        inPool,
      });
      sheet.openOn("2026-11-28");

      expect(screen.getByText(/nur an Werktagen möglich/)).toHaveTextContent(
        "Diese Tätigkeit ist nur an Werktagen möglich. Für Wochenend-Tätigkeiten bitte „Indirekt“ wählen.",
      );
      expect(saveButton()).toBeDisabled();
      await user.click(saveButton());
      expect(screen.queryByTestId("signature-step")).toBeNull();

      // Friday is a working day.
      fireEvent.change(screen.getByLabelText("Datum"), {
        target: { value: "2026-11-27" },
      });
      expect(screen.queryByText(/nur an Werktagen möglich/)).toBeNull();
      expect(saveButton()).toBeEnabled();
    });

    it("lets the Schulbegleiter record an indirect service instead", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet("2026-11-30T09:00:00.000Z", {
        assignedChildIdsByDate: EVERY_DAY,
      });
      sheet.openOn("2026-11-28");
      expect(saveButton()).toBeDisabled();

      await user.click(screen.getByRole("button", { name: "Indirekt" }));
      expect(screen.queryByText(/nur an Werktagen möglich/)).toBeNull();
      await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Vorbereitung");
      await sign(user);

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createIndirectEventByName).toHaveBeenCalledWith(
        expect.objectContaining({
          childNameText: "Lina Beispielkind",
          date: "2026-11-28",
        }),
      );
      expect(save.createEvent).not.toHaveBeenCalled();
    });
  },
);

// #465: the quarter hours count once per day, before the child's earliest
// start and after its latest end. The hint of a filled-in or picked Vertretung
// block follows that, as for direct work.
describe("NewEntrySheet: the quarter-hour hint of a planned Vertretung's blocks", () => {
  const block = (id: string, startTime: string, endTime: string) => ({
    id,
    date: TUESDAY,
    childId: "mia",
    childName: "Mia Vertretungskind",
    startTime,
    endTime,
    vorviertelstunde: true,
    nachviertelstunde: true,
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows each quarter hour only on the block where the export adds it", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        block("block-1", "08:00", "10:00"),
        block("block-2", "11:00", "12:00"),
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(await screen.findByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Vorviertelstunde genehmigt · Abrechnung ab 07:45.",
    );

    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));

    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Nachviertelstunde genehmigt · Abrechnung bis 12:15.",
    );
    expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(1);
    expect(screen.getByText("(ohne ¼-Std.)").parentElement).toHaveTextContent(
      "Ende",
    );
  });

  // The export bills the day's entries, so the earlier block keeps the
  // quarter hour before once it has an entry and is no longer offered.
  it("gives the later block only the quarter hour after once the earlier block has an entry", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        block("block-1", "08:00", "10:00"),
        block("block-2", "11:00", "12:00"),
      ],
      events: [
        {
          id: "entry-1",
          type: "WORK",
          date: day(TUESDAY),
          childId: "mia",
          startTime: "08:00",
          endTime: "10:00",
        },
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText(/^Start/)).toHaveValue("11:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("12:00");
    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Nachviertelstunde genehmigt · Abrechnung bis 12:15.",
    );
    expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(1);
    expect(screen.getByText("(ohne ¼-Std.)").parentElement).toHaveTextContent(
      "Ende",
    );
  });

  it("gives both quarter hours to a Vertretung with a single block", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [block("block-1", "08:00", "12:00")],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Vor- & Nachviertelstunde genehmigt · Abrechnung 07:45–12:15.",
    );
    expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(2);
  });

  // A block's quarter hours belong to its child: another name typed in its
  // place gets none.
  it("drops the block's quarter hour when another name is typed", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        block("block-1", "08:00", "10:00"),
        block("block-2", "11:00", "12:00"),
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));
    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Nachviertelstunde genehmigt · Abrechnung bis 12:15.",
    );

    const name = screen.getByLabelText("Name des Kindes");
    await user.clear(name);
    await user.type(name, "Max Muster");

    expect(screen.queryByText(/genehmigt · Abrechnung/)).toBeNull();
    expect(screen.queryByText("(ohne ¼-Std.)")).toBeNull();
  });

  // The quarter hours go by each child's own day: another child's Vertretung
  // on the same day takes none of them, as in the export.
  it("gives each child's single block both quarter hours on a day with two children", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        block("mia-block", "08:00", "10:00"),
        {
          ...block("ben-block", "11:00", "12:00"),
          childId: "ben",
          childName: "Ben Vertretungskind",
        },
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    await user.click(screen.getByRole("button", { name: /08:00–10:00/ }));
    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Vor- & Nachviertelstunde genehmigt · Abrechnung 07:45–10:15.",
    );

    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));
    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Ben Vertretungskind",
    );
    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Vor- & Nachviertelstunde genehmigt · Abrechnung 10:45–12:15.",
    );
    expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(2);
  });

  // Only the date's blocks count. The page also holds the child's Vertretungen
  // on other days, here one a week later from 07:30 to 12:30.
  it("leaves out the child's Vertretung on another day", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        block("this-tuesday", "08:00", "12:00"),
        { ...block("next-tuesday", "07:30", "12:30"), date: "2026-12-08" },
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.getByLabelText(/^Ende/)).toHaveValue("12:00");
    expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
      "Vor- & Nachviertelstunde genehmigt · Abrechnung 07:45–12:15.",
    );
    expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(2);
  });

  it("gives no hint for a child whose quarter hours are both off", async () => {
    const noQuarterHours = (
      id: string,
      startTime: string,
      endTime: string,
    ) => ({
      ...block(id, startTime, endTime),
      vorviertelstunde: false,
      nachviertelstunde: false,
    });
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      substituteOn: [
        noQuarterHours("block-1", "08:00", "10:00"),
        noQuarterHours("block-2", "11:00", "12:00"),
      ],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
    expect(screen.queryByText(/genehmigt · Abrechnung/)).toBeNull();
    expect(screen.queryByText("(ohne ¼-Std.)")).toBeNull();

    await user.click(screen.getByRole("button", { name: /11:00–12:00/ }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue("11:00");
    expect(screen.queryByText(/genehmigt · Abrechnung/)).toBeNull();
    expect(screen.queryByText("(ohne ¼-Std.)")).toBeNull();
  });
});

// The Stundenplan fills in the time of direct work. The quarter hours are shown
// as a hint, for the child's earliest start and latest end of the day only, and
// never saved (they are billed in the export). Tuesday is weekday 1 (Mon = 0)
// of the calendar date, which a device in Los Angeles would read as Monday.
describe.each(NON_BERLIN_TIME_ZONES)(
  "NewEntrySheet with a Stundenplan, on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    const QUARTERS: ChildOption = {
      ...CHILD,
      vorviertelstunde: true,
      nachviertelstunde: true,
    };
    // The Stundenplan resolved per date (weekly plan in effect, or the
    // date's own), as the page hands it to the sheet.
    const block = (
      id: string,
      date: string,
      weekday: number,
      start: string,
      end: string,
    ): DatedBlock => ({
      id,
      childId: CHILD.id,
      date,
      weekday,
      startTime: start,
      endTime: end,
      source: "plan",
    });
    const SCHEDULES = [
      block("tue-afternoon", TUESDAY, 1, "13:00", "15:30"),
      block("tue-morning", TUESDAY, 1, "08:00", "11:00"),
      block("mon", "2026-11-30", 0, "07:00", "09:00"),
    ];

    beforeEach(() => {
      vi.clearAllMocks();
      save.createEvent.mockResolvedValue({
        ok: true,
        data: { createdCount: 1, signatureKey: "k" },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("fills in the day's first block and shows its quarter hour before", () => {
      const sheet = mountSheet(TUESDAY_1000_BERLIN, {
        assignedChildren: [QUARTERS],
        schedules: SCHEDULES,
      });
      sheet.openOn(TUESDAY);

      expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
      expect(screen.getByLabelText(/^Ende/)).toHaveValue("11:00");
      expect(screen.getByText("(ohne ¼-Std.)").parentElement).toHaveTextContent(
        "Start",
      );
      expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
        "Vorviertelstunde genehmigt · Abrechnung ab 07:45.",
      );
    });

    it("fills in the next block once the first has an entry, and saves its raw times", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN, {
        assignedChildren: [QUARTERS],
        schedules: SCHEDULES,
        events: [
          {
            id: "morning",
            type: "WORK",
            date: day(TUESDAY),
            childId: CHILD.id,
            startTime: "08:00",
            endTime: "11:00",
          },
        ],
      });
      sheet.openOn(TUESDAY);

      expect(screen.getByLabelText(/^Start/)).toHaveValue("13:00");
      expect(screen.getByLabelText(/^Ende/)).toHaveValue("15:30");
      expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
        "Nachviertelstunde genehmigt · Abrechnung bis 15:45.",
      );
      await sign(user);

      await waitFor(() =>
        expect(save.createEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            date: TUESDAY,
            childIds: [CHILD.id],
            startTime: "13:00",
            endTime: "15:30",
          }),
        ),
      );
    });

    it("gives no hint for a child without quarter hours", () => {
      const sheet = mountSheet(TUESDAY_1000_BERLIN, { schedules: SCHEDULES });
      sheet.openOn(TUESDAY);

      expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
      expect(screen.queryByText(/genehmigt · Abrechnung/)).toBeNull();
      expect(screen.queryByText("(ohne ¼-Std.)")).toBeNull();
    });

    // Each child's quarter hours go by that child's own day: another child's
    // later block that day doesn't take this child's quarter hour after.
    it("gives a child's block the quarter hours of that child's own day, with two children that day", () => {
      const OTHER: ChildOption = {
        ...QUARTERS,
        id: "child-2",
        firstName: "Ben",
      };
      const sheet = mountSheet(TUESDAY_1000_BERLIN, {
        assignedChildren: [QUARTERS, OTHER],
        assignedChildIdsByDate: { [TUESDAY]: [CHILD.id, OTHER.id] },
        schedules: [
          block("lina-tue", TUESDAY, 1, "08:00", "11:00"),
          {
            ...block("ben-tue", TUESDAY, 1, "11:30", "14:00"),
            childId: OTHER.id,
          },
        ],
      });
      sheet.openOn(TUESDAY);

      expect(screen.getByLabelText(/^Start/)).toHaveValue("08:00");
      expect(screen.getByLabelText(/^Ende/)).toHaveValue("11:00");
      expect(screen.getByText(/genehmigt · Abrechnung/)).toHaveTextContent(
        "Vor- & Nachviertelstunde genehmigt · Abrechnung 07:45–11:15.",
      );
      expect(screen.getAllByText("(ohne ¼-Std.)")).toHaveLength(2);
    });
  },
);

// No direct work on a day the child's school is off (#424): a public or
// school holiday of the plan of the child's school. The form shows the child
// as off, so nobody fills in and signs an entry the server refuses anyway.
// Indirect service stays possible.
describe("NewEntrySheet on a day the child's school is off", () => {
  const OFF = "Am 1. Dezember ist schulfrei (Pädagogischer Tag).";
  const dayOff = (childId: string): ChildSchoolHolidayItem => ({
    childId,
    name: "Pädagogischer Tag",
    startDate: "2026-12-01",
    endDate: "2026-12-01",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
    save.createIndirectEventByName.mockResolvedValue({
      ok: true,
      data: { status: "CREATED" },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the day's only child as off and takes no direct work for it", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      childSchoolHolidays: [dayOff(CHILD.id)],
    });

    sheet.openOn(TUESDAY);

    expect(screen.getByText(OFF)).toBeVisible();
    expect(screen.getByText("Kind:").parentElement).toHaveTextContent(
      "Kind: Lina Beispielkind",
    );
    expect(saveButton()).toBeDisabled();
  });

  it("takes direct work again on the day before", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      childSchoolHolidays: [dayOff(CHILD.id)],
    });

    sheet.openOn("2026-11-30");

    expect(screen.queryByText(/ist schulfrei/)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  it("shows another child as off, and saves direct work for the child with school", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, TOM],
      assignedChildIdsByDate: { [TUESDAY]: [CHILD.id, TOM.id] },
      childSchoolHolidays: [dayOff(TOM.id)],
    });
    sheet.openOn(TUESDAY);

    const tom = screen.getByRole("checkbox", { name: /Tom Testkind/ });
    expect(tom).toBeDisabled();
    expect(tom.closest("label")).toHaveTextContent(
      "Tom Testkindschulfrei (Pädagogischer Tag)",
    );
    expect(saveButton()).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", { name: "Lina Beispielkind" }),
    );
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ childIds: [CHILD.id] }),
    );
  });

  it("still takes indirect service for the child", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      childSchoolHolidays: [dayOff(CHILD.id)],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Indirekt" }));
    await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Förderplan");

    expect(screen.queryByText(OFF)).toBeNull();
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createIndirectEventByName).toHaveBeenCalledWith(
      expect.objectContaining({
        childNameText: "Lina Beispielkind",
        date: TUESDAY,
      }),
    );
  });

  it("shows the child of a planned Vertretung as off and takes no Vertretung for it", async () => {
    const user = userEvent.setup();
    const mia = {
      ...TOM,
      id: "mia",
      firstName: "Mia",
      lastName: "Vertretungskind",
    };
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, mia],
      substituteOn: [
        {
          id: "block-1",
          date: TUESDAY,
          childId: "mia",
          childName: "Mia Vertretungskind",
          startTime: "08:00",
          endTime: "12:00",
          vorviertelstunde: false,
          nachviertelstunde: false,
        },
      ],
      childSchoolHolidays: [dayOff("mia")],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));

    expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
      "Mia Vertretungskind",
    );
    expect(screen.getByText(OFF)).toBeVisible();
    expect(saveButton()).toBeDisabled();
  });

  it("shows the Schulbegleiter's own child as off when typed for a Vertretung", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      childSchoolHolidays: [dayOff(CHILD.id)],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    await user.type(
      screen.getByLabelText("Name des Kindes"),
      "Lina Beispielkind",
    );

    expect(screen.getByText(OFF)).toBeVisible();
    expect(saveButton()).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "Ja" }));
    expect(screen.getByText(OFF)).toBeVisible();
    expect(saveButton()).toBeDisabled();

    // Another child of that name: the admin's decision checks the day.
    await user.click(
      screen.getByRole("radio", { name: "Nein, ein anderes Kind" }),
    );
    expect(screen.queryByText(OFF)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });

  // The form knows nothing about any other child: whether the name is that of
  // a child whose school is off, the admin's decision finds out (decided
  // 2026-12-23).
  it("takes a Vertretung by any other name, whatever day it is", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      childSchoolHolidays: [dayOff(CHILD.id)],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Vertretung" }));
    await user.type(screen.getByLabelText("Name des Kindes"), "Ida Neu");

    expect(screen.queryByText(OFF)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });
});

// A name typed for a Vertretung or for indirect service that is the name of a
// child the Schulbegleiter sees anyway (a child of a Zuweisung, or one with a
// Vertretung planned for them that day): the form asks before it saves, and
// sends the answer (decided 2026-12-24). It holds nothing about any other
// child, so whether another child has the name changes nothing here. The
// day's children and their times come from the date, so on any device.
describeInEachTimeZone(
  "NewEntrySheet: the question for a name of the Schulbegleiter's own child",
  () => {
    const MIA: ChildOption = {
      ...TOM,
      id: "child-mia",
      firstName: "Mia",
      lastName: "Vertretungskind",
    };
    const LINA_TOO: ChildOption = { ...CHILD, id: "child-lina-2" };
    const linaTuesday: DatedBlock = {
      id: "lina-tue",
      childId: CHILD.id,
      date: TUESDAY,
      weekday: 1, // Tuesday (Mon = 0)
      startTime: "08:00",
      endTime: "12:00",
      source: "plan",
    };
    const miaBlock = {
      id: "block-mia",
      date: TUESDAY,
      childId: MIA.id,
      childName: "Mia Vertretungskind",
      startTime: "10:00",
      endTime: "12:00",
      vorviertelstunde: false,
      nachviertelstunde: false,
    };
    const SINGLE = "Meinen Sie das Kind Lina Beispielkind, das Sie begleiten?";
    const PLANNED =
      "Meinen Sie das Kind Mia Vertretungskind, für das Sie an diesem Tag als Vertretung eingetragen sind?";
    const question = (name: string) => screen.getByRole("radiogroup", { name });
    const anyQuestion = () => screen.queryByRole("radiogroup");

    beforeEach(() => {
      vi.clearAllMocks();
      save.createVertretungRequest.mockResolvedValue({
        ok: true,
        data: { status: "CREATED" },
      });
      save.createIndirectEventByName.mockResolvedValue({
        ok: true,
        data: { status: "QUEUED" },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function typeVertretung(
      user: ReturnType<typeof userEvent.setup>,
      name: string,
    ) {
      await user.click(screen.getByRole("button", { name: "Vertretung" }));
      const field = screen.getByLabelText("Name des Kindes");
      await user.clear(field);
      await user.type(field, name);
    }

    it("asks for the own child's name, with any capitalisation, and saves nothing until it is answered", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      sheet.openOn(TUESDAY);

      await typeVertretung(user, "lina beispielkind");

      const asked = question(SINGLE);
      expect(
        within(asked)
          .getAllByRole("radio")
          .map((radio) => radio.closest("label")?.textContent),
      ).toEqual(["Ja", "Nein, ein anderes Kind"]);
      expect(saveButton()).toBeDisabled();
      await user.click(saveButton());
      for (const action of saveActions) expect(action).not.toHaveBeenCalled();
    });

    it('saves the Vertretung for the own child on "Ja"', async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      sheet.openOn(TUESDAY);
      await typeVertretung(user, "Lina Beispielkind");

      await user.click(
        within(question(SINGLE)).getByRole("radio", { name: "Ja" }),
      );
      expect(saveButton()).toBeEnabled();
      await sign(user);

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createVertretungRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          childNameText: "Lina Beispielkind",
          ownChildAnswer: { answer: "yes", childId: CHILD.id },
        }),
      );
    });

    it('sends the Vertretung to the admins on "Nein, ein anderes Kind", and says so', async () => {
      const user = userEvent.setup();
      save.createVertretungRequest.mockResolvedValue({
        ok: true,
        data: { status: "QUEUED" },
      });
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      sheet.openOn(TUESDAY);
      await typeVertretung(user, "Lina Beispielkind");

      await user.click(
        screen.getByRole("radio", { name: "Nein, ein anderes Kind" }),
      );
      expect(
        screen.getByText(
          "Die Verwaltung prüft den Namen und ordnet den Eintrag dem richtigen Kind zu.",
        ),
      ).toBeVisible();
      await sign(user);

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createVertretungRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          childNameText: "Lina Beispielkind",
          ownChildAnswer: { answer: "no" },
        }),
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Erfasst, die Verwaltung prüft.",
      );
    });

    it("asks nothing for any other name, and sends no answer", async () => {
      const user = userEvent.setup();
      save.createVertretungRequest.mockResolvedValue({
        ok: true,
        data: { status: "QUEUED" },
      });
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      sheet.openOn(TUESDAY);

      // Only the first name, and a name of no child of theirs.
      await typeVertretung(user, "Lina");
      expect(anyQuestion()).toBeNull();
      await typeVertretung(user, "Ida Neu");
      expect(anyQuestion()).toBeNull();
      await sign(user);

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createVertretungRequest).toHaveBeenCalledWith(
        expect.not.objectContaining({ ownChildAnswer: expect.anything() }),
      );
    });

    it("asks again when the name or the day changes", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN);
      const date = sheet.openOn(TUESDAY);
      await typeVertretung(user, "Lina Beispielkind");
      await user.click(screen.getByRole("radio", { name: "Ja" }));
      expect(saveButton()).toBeEnabled();

      // Another day: the answer was for Tuesday.
      fireEvent.change(date, { target: { value: "2026-11-30" } });
      expect(screen.getByRole("radio", { name: "Ja" })).not.toBeChecked();
      expect(saveButton()).toBeDisabled();
      await user.click(screen.getByRole("radio", { name: "Ja" }));

      // Another name, then the same name again.
      await typeVertretung(user, "Ida Neu");
      expect(anyQuestion()).toBeNull();
      await typeVertretung(user, "Lina Beispielkind");
      expect(screen.getByRole("radio", { name: "Ja" })).toBeChecked();
    });

    it("asks about a child with a Vertretung planned for the Schulbegleiter that day only", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN, {
        assignedChildren: [CHILD, MIA],
        substituteOn: [miaBlock],
      });
      const date = sheet.openOn(TUESDAY);
      await typeVertretung(user, "Mia Vertretungskind");

      expect(question(PLANNED)).toBeVisible();

      // On Monday no Vertretung is planned for them: Mia is no child of theirs.
      fireEvent.change(date, { target: { value: "2026-11-30" } });
      expect(anyQuestion()).toBeNull();
    });

    it("offers each own child of the name, with its times that day, and saves for the one picked", async () => {
      const user = userEvent.setup();
      const sheet = mountSheet(TUESDAY_1000_BERLIN, {
        assignedChildren: [CHILD, LINA_TOO],
        assignedChildIdsByDate: assignedOnWeekdays({
          ...SCHOOL_WEEK,
          tue: [CHILD.id],
        }),
        substituteOn: [
          {
            ...miaBlock,
            childId: LINA_TOO.id,
            childName: "Lina Beispielkind",
          },
        ],
        schedules: [linaTuesday],
      });
      sheet.openOn(TUESDAY);
      await user.click(screen.getByRole("button", { name: "Indirekt" }));
      const field = screen.getByLabelText("Name des Kindes");
      await user.clear(field);
      await user.type(field, "Lina Beispielkind");

      const asked = question("Meinen Sie eines dieser Kinder?");
      expect(
        within(asked)
          .getAllByRole("radio")
          .map((radio) => radio.closest("label")?.textContent),
      ).toEqual([
        "Lina Beispielkind, das Sie begleiten (Stundenplan 08:00–12:00)",
        "Lina Beispielkind, für das Sie an diesem Tag als Vertretung eingetragen sind (10:00–12:00)",
        "Nein, ein anderes Kind",
      ]);
      await user.click(
        within(asked).getByRole("radio", { name: /als Vertretung/ }),
      );
      await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Förderplan");
      await sign(user);

      await waitFor(() =>
        expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(save.createIndirectEventByName).toHaveBeenCalledWith(
        expect.objectContaining({
          childNameText: "Lina Beispielkind",
          ownChildAnswer: { answer: "yes", childId: LINA_TOO.id },
        }),
      );
    });

    // A name the form filled in itself is the user's pick from their own
    // list (a planned Vertretung tapped or filled in, the day's child
    // pre-filled for indirect service): it is the answer, and the form
    // doesn't ask (decided 2026-12-24). Changed by hand, it counts as typed.
    describe("a name the form filled in", () => {
      const linaPlanned = {
        ...miaBlock,
        id: "block-lina",
        childId: LINA_TOO.id,
        childName: "Lina Beispielkind",
        startTime: "13:00",
        endTime: "14:00",
      };
      const miaPlanned = {
        assignedChildren: [CHILD, MIA],
        substituteOn: [miaBlock],
      };

      it("takes a tapped planned Vertretung as the answer, also when another child of the user has the name, and doesn't ask", async () => {
        const user = userEvent.setup();
        const sheet = mountSheet(TUESDAY_1000_BERLIN, {
          assignedChildren: [CHILD, MIA, LINA_TOO],
          substituteOn: [miaBlock, linaPlanned],
          schedules: [linaTuesday],
        });
        sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        // Two planned Vertretungen: nothing is filled in until one is tapped.
        expect(screen.getByLabelText("Name des Kindes")).toHaveValue("");

        await user.click(
          screen.getByRole("button", {
            name: /Lina Beispielkind\s*13:00–14:00/,
          }),
        );

        expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
          "Lina Beispielkind",
        );
        expect(anyQuestion()).toBeNull();
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createVertretungRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            childNameText: "Lina Beispielkind",
            startTime: "13:00",
            endTime: "14:00",
            ownChildAnswer: { answer: "yes", childId: LINA_TOO.id },
          }),
        );
      });

      it("takes the day's only planned Vertretung, filled in, as the answer and doesn't ask", async () => {
        const user = userEvent.setup();
        const sheet = mountSheet(TUESDAY_1000_BERLIN, miaPlanned);
        sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Vertretung" }));

        expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
          "Mia Vertretungskind",
        );
        expect(anyQuestion()).toBeNull();
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createVertretungRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            childNameText: "Mia Vertretungskind",
            ownChildAnswer: { answer: "yes", childId: MIA.id },
          }),
        );
      });

      it("takes the day's child, pre-filled for indirect service, as the answer and doesn't ask", async () => {
        const user = userEvent.setup();
        const sheet = mountSheet(TUESDAY_1000_BERLIN);
        sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Indirekt" }));

        expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
          "Lina Beispielkind",
        );
        expect(anyQuestion()).toBeNull();
        await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Förderplan");
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createIndirectEventByName).toHaveBeenCalledWith(
          expect.objectContaining({
            childNameText: "Lina Beispielkind",
            ownChildAnswer: { answer: "yes", childId: CHILD.id },
          }),
        );
      });

      it.each([
        { kind: "Vertretung", data: miaPlanned, asked: PLANNED },
        { kind: "Indirekt", data: {}, asked: SINGLE },
      ])(
        "asks again when the name filled in for $kind is changed by hand, also back to the same name",
        async ({ kind, data, asked }) => {
          const user = userEvent.setup();
          const sheet = mountSheet(TUESDAY_1000_BERLIN, data);
          sheet.openOn(TUESDAY);
          await user.click(screen.getByRole("button", { name: kind }));
          expect(anyQuestion()).toBeNull();

          const field = screen.getByLabelText("Name des Kindes");
          await user.type(field, "x{Backspace}");

          expect(question(asked)).toBeVisible();
          expect(saveButton()).toBeDisabled();
        },
      );

      // A name the user typed stays theirs: neither the indirect pre-fill
      // nor the planned Vertretung's fill-in replaces it, when the page loads
      // its data again (AutoRefresh) or the date changes, and nothing is
      // sent as picked.
      it("keeps a name typed for Indirekt when the page loads its data again and the date changes, and sends no answer", async () => {
        const user = userEvent.setup();
        save.createIndirectEventByName.mockResolvedValue({
          ok: true,
          data: { status: "QUEUED" },
        });
        const sheet = mountSheet(TUESDAY_1000_BERLIN);
        const date = sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Indirekt" }));
        const field = screen.getByLabelText("Name des Kindes");
        await user.clear(field);
        await user.type(field, "Ida Neu");

        sheet.refresh();
        expect(screen.getByLabelText("Name des Kindes")).toHaveValue("Ida Neu");
        fireEvent.change(date, { target: { value: "2026-11-30" } });
        sheet.refresh();
        expect(screen.getByLabelText("Name des Kindes")).toHaveValue("Ida Neu");

        expect(anyQuestion()).toBeNull();
        await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Förderplan");
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createIndirectEventByName).toHaveBeenCalledWith(
          expect.objectContaining({ childNameText: "Ida Neu" }),
        );
        expect(save.createIndirectEventByName).toHaveBeenCalledWith(
          expect.not.objectContaining({ ownChildAnswer: expect.anything() }),
        );
      });

      it("keeps a name typed for a Vertretung when the date changes to a day with one planned Vertretung, and sends no answer", async () => {
        const user = userEvent.setup();
        save.createVertretungRequest.mockResolvedValue({
          ok: true,
          data: { status: "QUEUED" },
        });
        const sheet = mountSheet(TUESDAY_1000_BERLIN, miaPlanned);
        // Monday: no Vertretung is planned, so nothing is filled in.
        const date = sheet.openOn("2026-11-30");
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        await user.type(screen.getByLabelText("Name des Kindes"), "Ida Neu");
        setTime("Start", "13:00");
        setTime("Ende", "14:00");

        // Tuesday, with Mia's planned Vertretung: it is offered, not filled in.
        fireEvent.change(date, { target: { value: TUESDAY } });
        sheet.refresh();
        expect(screen.getByLabelText("Name des Kindes")).toHaveValue("Ida Neu");
        expect(screen.getByLabelText(/^Start/)).toHaveValue("13:00");
        expect(screen.getByLabelText(/^Ende/)).toHaveValue("14:00");
        expect(
          screen.getByRole("button", { name: /Mia Vertretungskind/ }),
        ).toBeVisible();

        expect(anyQuestion()).toBeNull();
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createVertretungRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            childNameText: "Ida Neu",
            date: TUESDAY,
            startTime: "13:00",
            endTime: "14:00",
          }),
        );
        expect(save.createVertretungRequest).toHaveBeenCalledWith(
          expect.not.objectContaining({ ownChildAnswer: expect.anything() }),
        );
      });

      it("takes a pick on its date only: the tapped child, also theirs by a Zuweisung on another day, is asked about there", async () => {
        const user = userEvent.setup();
        const sheet = mountSheet(TUESDAY_1000_BERLIN, {
          assignedChildren: [CHILD, MIA],
          substituteOn: [
            miaBlock,
            {
              ...miaBlock,
              id: "block-lina-tue",
              childId: CHILD.id,
              childName: "Lina Beispielkind",
              startTime: "13:00",
              endTime: "14:00",
            },
          ],
        });
        const date = sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        await user.click(
          screen.getByRole("button", {
            name: /Lina Beispielkind\s*13:00–14:00/,
          }),
        );
        expect(anyQuestion()).toBeNull();

        // Monday: Lina is theirs by the Zuweisung, but the pick was Tuesday's.
        fireEvent.change(date, { target: { value: "2026-11-30" } });

        expect(question(SINGLE)).toBeVisible();
        expect(saveButton()).toBeDisabled();
      });

      it("takes a pick only on its day: on another day the name goes as typed", async () => {
        const user = userEvent.setup();
        const sheet = mountSheet(TUESDAY_1000_BERLIN, miaPlanned);
        const date = sheet.openOn(TUESDAY);
        await user.click(screen.getByRole("button", { name: "Vertretung" }));
        expect(screen.getByLabelText("Name des Kindes")).toHaveValue(
          "Mia Vertretungskind",
        );

        // On Monday no Vertretung is planned for the user: Mia is no child
        // of theirs that day, so there is nothing to ask and no answer.
        fireEvent.change(date, { target: { value: "2026-11-30" } });
        expect(anyQuestion()).toBeNull();
        await sign(user);
        await waitFor(() =>
          expect(sheet.onOpenChange).toHaveBeenCalledWith(false),
        );
        expect(save.createVertretungRequest).toHaveBeenCalledWith(
          expect.not.objectContaining({ ownChildAnswer: expect.anything() }),
        );
      });
    });
  },
);

// Pool work follows the plan of the pool's school, as direct work for a child
// follows the plan of the child's school (decided 2026-12-21). The form shows
// the day as off before anything is signed; the server refuses it too.
describe("NewEntrySheet for pool work on a day the pool's school is off", () => {
  const OFF = "Am 1. Dezember ist schulfrei (Pädagogischer Tag).";
  const DAY_OFF: PoolSchoolHolidayItem = {
    name: "Pädagogischer Tag",
    startDate: "2026-12-01",
    endDate: "2026-12-01",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    save.createPoolWorkEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says that the day is off and takes no pool work", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      inPool: true,
      poolSchoolHolidays: [DAY_OFF],
    });

    sheet.openOn(TUESDAY);

    expect(screen.getByText(OFF)).toBeVisible();
    expect(saveButton()).toBeDisabled();
  });

  it("takes pool work on the day before", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      inPool: true,
      poolSchoolHolidays: [DAY_OFF],
    });
    sheet.openOn("2026-11-30");

    expect(screen.queryByText(/ist schulfrei/)).toBeNull();
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createPoolWorkEvent).toHaveBeenCalledWith(
      expect.objectContaining({ date: "2026-11-30" }),
    );
  });

  it("still takes the Schulbegleiter's own sick day", async () => {
    save.createEvent.mockResolvedValue({
      ok: true,
      data: { createdCount: 1, signatureKey: "k" },
    });
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      inPool: true,
      poolSchoolHolidays: [DAY_OFF],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );

    expect(screen.queryByText(OFF)).toBeNull();
    await sign(user);

    await waitFor(() => expect(sheet.onOpenChange).toHaveBeenCalledWith(false));
    expect(save.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SICK", date: TUESDAY }),
    );
  });

  it("leaves a Schulbegleiter outside a pool alone", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      poolSchoolHolidays: [DAY_OFF],
    });

    sheet.openOn(TUESDAY);

    expect(screen.queryByText(OFF)).toBeNull();
    expect(saveButton()).toBeEnabled();
  });
});

// The time recording keeps the form mounted between openings. Each opening
// starts afresh; the times come from the Stundenplan of the form's day on
// "Direkt", and the day's only child is picked (#538).
describe("NewEntrySheet: each opening, and each change of the day", () => {
  // Tuesday is weekday 1, Monday 0 (Mon = 0); Wednesday has no Stundenplan.
  const MONDAY = "2026-11-30";
  const WEDNESDAY = "2026-12-02";
  const block = (
    id: string,
    date: string,
    weekday: number,
    start: string,
    end: string,
  ): DatedBlock => ({
    id,
    childId: CHILD.id,
    date,
    weekday,
    startTime: start,
    endTime: end,
    source: "plan",
  });
  const SCHEDULES = [
    block("tue", TUESDAY, 1, "08:00", "11:00"),
    block("mon", MONDAY, 0, "07:00", "09:00"),
  ];
  const start = () => screen.getByLabelText(/^Start/);
  const end = () => screen.getByLabelText(/^Ende/);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens on Direkt, on the day picked in the main view, without the note of a form closed on Indirekt", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    const date = sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Indirekt" }));
    await user.type(screen.getByLabelText("Notiz (Pflicht)"), "Elterngespräch");
    fireEvent.change(date, { target: { value: MONDAY } });
    sheet.close();

    expect(sheet.openOn(WEDNESDAY)).toHaveValue(WEDNESDAY);

    expect(screen.getByText("Kind:").parentElement).toHaveTextContent(
      "Kind: Lina Beispielkind",
    );
    expect(screen.queryByLabelText("Notiz (Pflicht)")).toBeNull();
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("");
  });

  it("opens on work after a form closed on a sick report", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(
      screen.getByRole("button", { name: "Ich (eigene Krankmeldung)" }),
    );
    sheet.close();

    sheet.openOn(TUESDAY);

    expect(screen.getByRole("button", { name: "Direkt" })).toBeVisible();
    expect(screen.getByText("Kind:").parentElement).toHaveTextContent(
      "Kind: Lina Beispielkind",
    );
  });

  it("fills in the Stundenplan's times again when the form opens again on the same day", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, { schedules: SCHEDULES });
    sheet.openOn(TUESDAY);
    expect(start()).toHaveValue("08:00");
    expect(end()).toHaveValue("11:00");
    setTime("Start", "09:15");
    setTime("Ende", "10:45");
    sheet.close();

    sheet.openOn(TUESDAY);

    expect(start()).toHaveValue("08:00");
    expect(end()).toHaveValue("11:00");
  });

  it("fills in the Stundenplan's times again when the Schulbegleiter comes back to Direkt", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, { schedules: SCHEDULES });
    sheet.openOn(TUESDAY);
    setTime("Start", "09:15");
    setTime("Ende", "10:45");
    await user.click(screen.getByRole("button", { name: "Indirekt" }));
    expect(start()).toHaveValue("09:15");

    await user.click(screen.getByRole("button", { name: "Direkt" }));

    expect(start()).toHaveValue("08:00");
    expect(end()).toHaveValue("11:00");
  });

  it("keeps times typed on Direkt while the day stays the same", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, { schedules: SCHEDULES });
    sheet.openOn(TUESDAY);

    setTime("Start", "09:15");
    setTime("Ende", "10:45");

    expect(start()).toHaveValue("09:15");
    expect(end()).toHaveValue("10:45");
  });

  it("fills in the Stundenplan of the day picked in the form, or 08:00–17:00 without one", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, { schedules: SCHEDULES });
    const date = sheet.openOn(TUESDAY);

    fireEvent.change(date, { target: { value: MONDAY } });
    expect(start()).toHaveValue("07:00");
    expect(end()).toHaveValue("09:00");

    fireEvent.change(date, { target: { value: WEDNESDAY } });
    expect(start()).toHaveValue("08:00");
    expect(end()).toHaveValue("17:00");
  });

  it("picks the day's only child when the day changes, and drops a child the day doesn't have", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, TOM],
      assignedChildIdsByDate: {
        [TUESDAY]: [CHILD.id, TOM.id],
        [WEDNESDAY]: [CHILD.id],
      },
    });
    const date = sheet.openOn(TUESDAY);
    const tom = () => screen.getByRole("checkbox", { name: "Tom Testkind" });
    const lina = () =>
      screen.getByRole("checkbox", { name: "Lina Beispielkind" });
    expect(tom()).not.toBeChecked();
    expect(lina()).not.toBeChecked();
    await user.click(tom());

    fireEvent.change(date, { target: { value: WEDNESDAY } });
    expect(screen.getByText("Kind:").parentElement).toHaveTextContent(
      "Kind: Lina Beispielkind",
    );
    expect(saveButton()).toBeEnabled();

    fireEvent.change(date, { target: { value: TUESDAY } });
    expect(lina()).toBeChecked();
    expect(tom()).not.toBeChecked();
  });
});

// AutoRefresh loads the page's data again every minute while it is visible,
// and when the Schulbegleiter comes back to it. The form gets the same data as
// new objects, and keeps what was typed: a Start/End typed on "Direkt" must
// not go back to the Stundenplan's times, or the wrong hours get signed.
describe("NewEntrySheet: the page loads its data again", () => {
  const block = (
    id: string,
    childId: string,
    start: string,
    end: string,
  ): DatedBlock => ({
    id,
    childId,
    date: TUESDAY,
    weekday: 1, // Tuesday (Mon = 0)
    startTime: start,
    endTime: end,
    source: "plan",
  });
  const start = () => screen.getByLabelText(/^Start/);
  const end = () => screen.getByLabelText(/^Ende/);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the times typed on Direkt", () => {
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      schedules: [block("lina-tue", CHILD.id, "08:00", "11:00")],
      events: [],
      substituteOn: [],
    });
    sheet.openOn(TUESDAY);
    expect(start()).toHaveValue("08:00");
    setTime("Start", "09:15");
    setTime("Ende", "10:15");

    sheet.refresh();

    expect(start()).toHaveValue("09:15");
    expect(end()).toHaveValue("10:15");
  });

  it("keeps the picked child, and the times typed for its block", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, TOM],
      assignedChildIdsByDate: { [TUESDAY]: [CHILD.id, TOM.id] },
      schedules: [
        block("lina-tue", CHILD.id, "08:00", "11:00"),
        block("tom-tue", TOM.id, "12:00", "14:00"),
      ],
      events: [],
      substituteOn: [],
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("checkbox", { name: "Tom Testkind" }));
    expect(start()).toHaveValue("12:00");
    setTime("Start", "12:30");

    sheet.refresh();

    expect(
      screen.getByRole("checkbox", { name: "Tom Testkind" }),
    ).toBeChecked();
    expect(start()).toHaveValue("12:30");
    expect(end()).toHaveValue("14:00");
  });
});

// A tap on the dimmed area above the sheet closes it, as a tap outside any
// dialog does; since Radix Dialog 1.3 also on iPhones (#619). Each opening
// starts afresh, so once something is entered such a tap keeps the form open.

/** The dimmed area around the sheet, where a tap outside it lands. */
function dimmedArea() {
  const overlay = document.querySelector<HTMLElement>(
    '[data-slot="sheet-overlay"]',
  );
  if (!overlay) throw new Error("The sheet's dimmed area is not shown.");
  return overlay;
}

/**
 * Taps outside the sheet and lets Radix handle the tap: it starts listening a
 * task after the sheet opens, and closes the sheet in a task after the tap.
 */
async function tapOutside(user: ReturnType<typeof userEvent.setup>) {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await user.click(dimmedArea());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("NewEntrySheet: a tap outside the sheet", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the form while nothing is entered", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);

    await tapOutside(user);

    expect(sheet.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the form open with what was typed", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    setTime("Start", "07:30");
    await user.type(screen.getByLabelText("Notiz (optional)"), "Ausflug");

    await tapOutside(user);

    expect(sheet.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Neuer Eintrag" })).toBeVisible();
    expect(screen.getByLabelText(/^Start/)).toHaveValue("07:30");
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("Ausflug");
  });

  it("keeps the form open once another date is picked", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    const date = sheet.openOn(TUESDAY);
    fireEvent.change(date, { target: { value: "2026-11-30" } });

    await tapOutside(user);

    expect(sheet.onOpenChange).not.toHaveBeenCalled();
    expect(date).toHaveValue("2026-11-30");
  });

  it("keeps the form open once a child is picked", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN, {
      assignedChildren: [CHILD, TOM],
      assignedChildIdsByDate: { [TUESDAY]: [CHILD.id, TOM.id] },
    });
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("checkbox", { name: "Tom Testkind" }));

    await tapOutside(user);

    expect(sheet.onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("checkbox", { name: "Tom Testkind" }),
    ).toBeChecked();
  });

  it("keeps the form open on another kind of entry", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));

    await tapOutside(user);
    expect(sheet.onOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Arbeit" }));
    await user.click(screen.getByRole("button", { name: "Indirekt" }));

    await tapOutside(user);
    expect(sheet.onOpenChange).not.toHaveBeenCalled();
  });

  it("closes the form again once it is back on direct work with nothing typed", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.click(screen.getByRole("button", { name: "Krank" }));
    await user.click(screen.getByRole("button", { name: "Arbeit" }));

    await tapOutside(user);

    expect(sheet.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("still closes with Abbrechen and with the close button while something is entered", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.type(screen.getByLabelText("Notiz (optional)"), "Ausflug");

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(sheet.onOpenChange).toHaveBeenCalledTimes(1);
    expect(sheet.onOpenChange).toHaveBeenLastCalledWith(false);

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(sheet.onOpenChange).toHaveBeenCalledTimes(2);
    expect(sheet.onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("closes a reopened form again on a tap outside, as it starts empty", async () => {
    const user = userEvent.setup();
    const sheet = mountSheet(TUESDAY_1000_BERLIN);
    sheet.openOn(TUESDAY);
    await user.type(screen.getByLabelText("Notiz (optional)"), "Ausflug");
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    sheet.close();
    sheet.onOpenChange.mockClear();

    sheet.openOn(TUESDAY);
    expect(screen.getByLabelText("Notiz (optional)")).toHaveValue("");
    await tapOutside(user);

    expect(sheet.onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("NewEntrySheet on a date the page has not loaded", () => {
  const NOBODY = "An diesem Tag ist Ihnen kein Kind zugewiesen.";
  const BEN = {
    id: "ben",
    firstName: "Ben",
    lastName: "Beispiel",
    vorviertelstunde: false,
    nachviertelstunde: false,
  };
  // Monday 4 May 2026.
  const LATE = "2026-05-04";

  beforeEach(() => save.getOwnChildrenInWeekOf.mockReset());
  afterEach(() => {
    vi.useRealTimers();
  });

  function openOn(date: string) {
    const now = new Date("2026-12-14T09:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now });
    render(
      <NewEntrySheet
        open
        onOpenChange={() => {}}
        todayIso="2026-12-14"
        defaultDate={new Date(`${date}T00:00:00.000Z`)}
        loaded={{ from: "2026-06-01", until: "2027-01-31" }}
        assignedChildren={[]}
        assignedChildIdsByDate={{}}
        currentUserName="Testperson Eins"
        schedules={[]}
      />,
    );
  }

  it("asks for the children of that week and offers them, with their times", async () => {
    save.getOwnChildrenInWeekOf.mockResolvedValue({
      ok: true,
      data: {
        children: [BEN],
        assignedChildIdsByDate: { [LATE]: ["ben"] },
        schedules: [
          {
            id: "b1",
            childId: "ben",
            date: LATE,
            weekday: 0,
            startTime: "09:15",
            endTime: "11:45",
            source: "plan",
          },
        ],
        holidays: [],
      },
    });
    openOn(LATE);

    expect(
      screen.getByText("Kinder dieses Tages werden geladen…"),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Ben Beispiel/)).toBeInTheDocument();
    expect(save.getOwnChildrenInWeekOf).toHaveBeenCalledExactlyOnceWith(LATE);
    await waitFor(() =>
      expect(screen.getByDisplayValue("09:15")).toBeInTheDocument(),
    );
  });

  it("says so when they can't be loaded, instead of that nobody is assigned", async () => {
    save.getOwnChildrenInWeekOf.mockResolvedValue({ ok: false, error: "x" });
    openOn(LATE);

    expect(
      await screen.findByText(/konnten nicht geladen werden/),
    ).toBeInTheDocument();
    expect(screen.queryByText(NOBODY)).not.toBeInTheDocument();
  });

  it("asks for nothing on a loaded date", () => {
    openOn("2026-12-14");

    expect(screen.getByText(NOBODY)).toBeInTheDocument();
    expect(save.getOwnChildrenInWeekOf).not.toHaveBeenCalled();
  });
});
