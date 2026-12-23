import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { Event } from "@/generated/prisma";
import {
  NON_BERLIN_TIME_ZONES,
  runInTimeZone,
} from "../../../../tests/time-zone";
import {
  CANVAS_PNG_DATA_URL,
  drawSignature,
} from "../../../../tests/setup-dom";
import type { VertretungDay } from "./timesheet-shell";
import { HandoverDialog } from "./handover-dialog";
import { HANDOVER_OUTDATED, HANDOVER_TOO_FAR_BACK } from "../handover-as-shown";

// The hand-over: the teacher checks the Schulbegleiter's month on the phone and
// signs it, which locks the month. The real signature dialog is used, so the
// tests sign what the teacher sees.
const submitMonthlyReport = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({
  submitMonthlyReportAction: submitMonthlyReport,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The page's entries are loaded again with router.refresh().
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
}));

type MonthEvent = Pick<
  Event,
  "id" | "date" | "type" | "startTime" | "endTime" | "childId" | "updatedAt"
> & { child: { firstName: string; lastName: string } | null };

/** When each test entry was last written: its version is this, as ISO. */
const UPDATED_AT = new Date("2026-12-01T09:15:00.123Z");

const LINA = { firstName: "Lina", lastName: "Beispielkind" };
const MIA = { firstName: "Mia", lastName: "Vertretungskind" };
const BEN = { firstName: "Ben", lastName: "Klassenkind" };
const CHILDREN: Record<string, MonthEvent["child"]> = {
  lina: LINA,
  mia: MIA,
  ben: BEN,
};

function entry(
  id: string,
  date: string,
  type: "WORK" | "INDIRECT" | "SICK",
  times: [string, string] | null,
  childId: string | null = null,
): MonthEvent {
  return {
    id,
    date: new Date(`${date}T00:00:00.000Z`),
    type,
    startTime: times?.[0] ?? null,
    endTime: times?.[1] ?? null,
    childId,
    child: childId ? CHILDREN[childId] : null,
    updatedAt: UPDATED_AT,
  };
}

// November 2026: Monday the 2nd is the first school day.
const NOVEMBER: MonthEvent[] = [
  // Direkt: 4h + 2h 30m = 6h 30m
  entry("e1", "2026-11-02", "WORK", ["08:00", "12:00"], "lina"),
  entry("e2", "2026-11-03", "WORK", ["08:00", "10:30"], "lina"),
  // Indirekt: 1h 15m
  entry("e3", "2026-11-03", "INDIRECT", ["14:00", "15:15"], "lina"),
  // Vertretung for Mia on the 4th: 3h 45m
  entry("e4", "2026-11-04", "WORK", ["08:15", "12:00"], "mia"),
  // Two sick days
  entry("e5", "2026-11-05", "SICK", null),
  entry("e6", "2026-11-06", "SICK", null),
];

const MIA_VERTRETUNG: VertretungDay = {
  id: "v1",
  date: "2026-11-04",
  childId: "mia",
  childName: "Mia Vertretungskind",
  startTime: "08:15",
  endTime: "12:00",
  vorviertelstunde: false,
  nachviertelstunde: false,
};

function renderDialog({
  events = NOVEMBER,
  substituteOn = [MIA_VERTRETUNG],
} = {}) {
  const onOpenChange = vi.fn();
  const dialog = (open: boolean) => (
    <HandoverDialog
      open={open}
      onOpenChange={onOpenChange}
      year={2026}
      month={11}
      events={events}
      substituteOn={substituteOn}
    />
  );
  const view = render(dialog(true));
  return {
    onOpenChange,
    reopen() {
      view.rerender(dialog(false));
      view.rerender(dialog(true));
    },
  };
}

/** The value shown under a total's label ("Direkt", "Krank", …). */
function total(label: string) {
  return screen.getByText(label, { selector: "p" }).nextElementSibling
    ?.textContent;
}

/** The row of a day in the list of the month's days ("Mo 02."). */
function dayRow(label: string) {
  return screen.getByText(label).closest("li")!;
}

const signatureDialog = () =>
  screen.getByRole("dialog", { name: "November 2026" });

beforeEach(() => {
  vi.clearAllMocks();
  submitMonthlyReport.mockResolvedValue({
    ok: true,
    data: { id: "report-1" },
  });
});

describe("HandoverDialog: the month the teacher signs", () => {
  it("adds up direct work, indirect work, Vertretungen and sick days separately", () => {
    renderDialog();

    expect(
      screen.getByRole("heading", { name: "Freigabe — November 2026" }),
    ).toBeVisible();
    expect(total("Direkt")).toBe("6h 30m");
    expect(total("Indirekt")).toBe("1h 15m");
    expect(total("Vertretung")).toBe("3h 45m");
    expect(total("Krank")).toBe("2 Tage");
  });

  it("counts a work entry as Vertretung only on the day of the Vertretung", () => {
    // Mia on the 5th as well, but the Vertretung was only on the 4th.
    renderDialog({
      events: [
        entry("e4", "2026-11-04", "WORK", ["08:15", "12:00"], "mia"),
        entry("e7", "2026-11-05", "WORK", ["09:00", "10:00"], "mia"),
      ],
    });

    expect(total("Vertretung")).toBe("3h 45m");
    expect(total("Direkt")).toBe("1h");
    expect(total("Krank")).toBe("0 Tage");
  });

  it("counts time with two children at once once for the Schulbegleiter, up to the signature", async () => {
    const user = userEvent.setup();
    renderDialog({
      events: [
        // Lina and Ben in the same class: 4h, not 8h.
        entry("e1", "2026-11-02", "WORK", ["08:00", "12:00"], "lina"),
        entry("e2", "2026-11-02", "WORK", ["08:00", "12:00"], "ben"),
        // Partly together: 08:00–14:00 is 6h, not 8h.
        entry("e3", "2026-11-03", "WORK", ["08:00", "12:00"], "lina"),
        entry("e4", "2026-11-03", "WORK", ["10:00", "14:00"], "ben"),
      ],
    });

    expect(total("Direkt")).toBe("10h");
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );
    expect(signatureDialog()).toHaveAccessibleDescription(
      "4 Einträge · 10h Arbeit · 0 Krankentage",
    );
  });

  it("shows a Vertretung at the time of the Schulbegleiter's own direct work under both, and counts it once in the total", async () => {
    const user = userEvent.setup();
    renderDialog({
      events: [
        // Lina 08:00–10:00 and the Vertretung for Mia 08:15–12:00 share
        // 08:15–10:00.
        entry("e1", "2026-11-04", "WORK", ["08:00", "10:00"], "lina"),
        entry("e4", "2026-11-04", "WORK", ["08:15", "12:00"], "mia"),
      ],
    });

    expect(total("Direkt")).toBe("2h");
    expect(total("Vertretung")).toBe("3h 45m");
    expect(
      screen.getByText(
        "Direkt und Vertretung überschneiden sich um 1h 45m; diese Zeit zählt in der Summe einmal.",
      ),
    ).toBeVisible();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );
    // 08:00–12:00, not 2h + 3h 45m.
    expect(signatureDialog()).toHaveAccessibleDescription(
      "2 Einträge · 4h Arbeit · 0 Krankentage",
    );
  });

  it("says nothing about an overlap when Direkt and Vertretung share no time", () => {
    // The month of the first test: the Vertretung is on a day of its own.
    renderDialog();

    expect(total("Vertretung")).toBe("3h 45m");
    expect(screen.queryByText(/überschneiden sich/)).not.toBeInTheDocument();
  });

  it("counts indirect hours for two children at the same time once", () => {
    renderDialog({
      events: [
        entry("e1", "2026-11-03", "INDIRECT", ["14:00", "15:00"], "lina"),
        entry("e2", "2026-11-03", "INDIRECT", ["14:00", "15:00"], "ben"),
      ],
    });

    expect(total("Indirekt")).toBe("1h");
  });

  it("counts indirect hours at the time of direct work for another child in both, up to the signature", async () => {
    const user = userEvent.setup();
    renderDialog({
      events: [
        entry("e1", "2026-11-03", "WORK", ["08:00", "12:00"], "ben"),
        entry("e2", "2026-11-03", "INDIRECT", ["11:00", "12:00"], "lina"),
      ],
    });

    expect(total("Direkt")).toBe("4h");
    expect(total("Indirekt")).toBe("1h");
    // Only Direkt and Vertretung can overlap.
    expect(screen.queryByText(/überschneiden sich/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );
    expect(signatureDialog()).toHaveAccessibleDescription(
      "2 Einträge · 5h Arbeit · 0 Krankentage",
    );
  });

  it("counts an indirect entry stored twice for the same child once, as the export bills it", () => {
    renderDialog({
      events: [
        entry("e1", "2026-11-03", "INDIRECT", ["14:00", "15:00"], "lina"),
        entry("e2", "2026-11-03", "INDIRECT", ["14:00", "15:00"], "lina"),
      ],
    });

    expect(total("Indirekt")).toBe("1h");
  });

  it("counts entries stored with impossible times as 0 h and asks to check them", () => {
    renderDialog({
      events: [
        entry("e1", "2026-11-02", "WORK", ["08:00", "12:00"], "lina"),
        // Stored before such times were refused (#399).
        entry("e2", "2026-11-03", "WORK", ["12:00", "08:00"], "lina"),
        entry("e3", "2026-11-03", "INDIRECT", ["14:00", "25:00"], "lina"),
      ],
    });

    expect(total("Direkt")).toBe("4h");
    expect(total("Indirekt")).toBe("0h");
    expect(dayRow("Di 03.")).toHaveTextContent(
      "Di 03.Lina Beispielkind12:00–08:00Zeiten prüfenLina Beispielkind14:00–25:00Zeiten prüfenIndirekt",
    );
    expect(dayRow("Mo 02.")).not.toHaveTextContent("Zeiten prüfen");
  });

  it("says one sick day in the singular", () => {
    renderDialog({ events: [entry("e5", "2026-11-05", "SICK", null)] });

    expect(total("Krank")).toBe("1 Tag");
    expect(total("Direkt")).toBe("0h");
  });

  it("says one entry and one sick day in the singular, up to the end", async () => {
    submitMonthlyReport.mockResolvedValue({ ok: true, data: undefined });
    const user = userEvent.setup();
    const sickDay = [entry("e5", "2026-11-05", "SICK", null)];
    renderDialog({ events: sickDay });
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );

    expect(signatureDialog()).toHaveAccessibleDescription(
      "1 Eintrag · 0h Arbeit · 1 Krankentag",
    );
    await drawSignature();
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );
    await waitFor(() =>
      expect(
        screen.getByText("1 Eintrag wurde von Frau Muster unterschrieben."),
      ).toBeVisible(),
    );
  });

  it("lists every day of the month, with what was recorded on it", () => {
    renderDialog();

    const days = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(days).toHaveLength(30);
    expect(days[0]).toHaveTextContent("So 01.—");
    expect(dayRow("Mo 02.")).toHaveTextContent(
      "Mo 02.Lina Beispielkind08:00–12:00",
    );
    expect(dayRow("Di 03.")).toHaveTextContent(
      "Di 03.Lina Beispielkind08:00–10:30Lina Beispielkind14:00–15:15Indirekt",
    );
    expect(dayRow("Mi 04.")).toHaveTextContent(
      "Mi 04.Mia Vertretungskind08:15–12:00Vertretung",
    );
    expect(dayRow("Do 05.")).toHaveTextContent("Do 05.Krank");
    expect(days[29]).toHaveTextContent("Mo 30.—");
  });

  it("asks for the teacher's name before the signature", async () => {
    const user = userEvent.setup();
    renderDialog();
    const next = screen.getByRole("button", {
      name: "Weiter zur Unterschrift",
    });

    expect(next).toBeDisabled();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "   ");
    expect(next).toBeDisabled();

    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    expect(next).toBeEnabled();
  });

  it("shows the month's totals at the signature and hands over the month with the teacher's signature", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "  Frau Muster ");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );

    // 6h 30m + 1h 15m + 3h 45m of work, in six entries.
    expect(signatureDialog()).toHaveAccessibleDescription(
      "6 Einträge · 11h 30m Arbeit · 2 Krankentage",
    );
    expect(
      within(signatureDialog()).getByText("Frau Muster (Lehrkraft)", {
        exact: false,
      }),
    ).toBeVisible();
    expect(submitMonthlyReport).not.toHaveBeenCalled();

    await drawSignature();
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Monat freigegeben" }),
      ).toBeVisible(),
    );
    expect(submitMonthlyReport).toHaveBeenCalledTimes(1);
    // With the entries the teacher saw, each in its version (#524).
    expect(submitMonthlyReport).toHaveBeenCalledWith({
      year: 2026,
      month: 11,
      supervisorName: "Frau Muster",
      signaturePngBase64: CANVAS_PNG_DATA_URL,
      entries: ["e1", "e2", "e3", "e4", "e5", "e6"].map((id) => ({
        id,
        version: "2026-12-01T09:15:00.123Z",
      })),
    });
    expect(
      screen.getByText("6 Einträge wurden von Frau Muster unterschrieben."),
    ).toBeVisible();
    expect(toast.success).toHaveBeenCalledWith("Monat freigegeben.");
    expect(
      screen.queryByRole("dialog", { name: "November 2026" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the month open with the server's message when the hand-over is refused", async () => {
    submitMonthlyReport.mockResolvedValue({
      ok: false,
      error: "Monat bereits freigegeben.",
    });
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );
    await drawSignature();
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Monat bereits freigegeben."),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "Monat freigegeben" }),
    ).not.toBeInTheDocument();
    // The teacher can sign again; the month's overview stays behind it.
    expect(signatureDialog()).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  // The server refuses a month whose entries are not the ones the page
  // loaded (#524), and names a month too far back for the page as such.
  it.each([
    ["an entry changed since the page loaded it", HANDOVER_OUTDATED],
    ["the month is too far back for the page", HANDOVER_TOO_FAR_BACK],
  ])(
    "closes and loads the month again when %s, and keeps the teacher's name",
    async (_, error) => {
      submitMonthlyReport.mockResolvedValue({ ok: false, error });
      const user = userEvent.setup();
      const dialog = renderDialog();
      await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
      await user.click(
        screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
      );
      await drawSignature();
      await user.click(
        within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
      );

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(error));
      expect(toast.success).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: "November 2026" }),
      ).not.toBeInTheDocument();
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
      expect(refresh).toHaveBeenCalledTimes(1);

      // Opened again: the teacher signs anew, under the name typed before.
      dialog.reopen();
      expect(screen.getByLabelText("Name Lehrkraft")).toHaveValue(
        "Frau Muster",
      );
      expect(
        screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
      ).toBeEnabled();
    },
  );

  it("forgets the teacher's name when it is cancelled", async () => {
    const user = userEvent.setup();
    const dialog = renderDialog();
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
    dialog.reopen();
    expect(screen.getByLabelText("Name Lehrkraft")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    ).toBeDisabled();
    expect(submitMonthlyReport).not.toHaveBeenCalled();
  });
});

// AutoRefresh loads the page's data again every 60 s and on coming back to
// the app, also while the teacher signs. The teacher signs the month as the
// dialog showed it when they went on to sign: an entry added or changed
// meanwhile is not signed with it. The server then refuses, as the month's
// entries are no longer those (#524), and the dialog loads the month again
// (DECISIONS.md, "A refresh never costs typed input").
describe("HandoverDialog while the page loads its data again", () => {
  function dialog(events: MonthEvent[]) {
    return (
      <HandoverDialog
        open
        onOpenChange={vi.fn()}
        year={2026}
        month={11}
        events={events}
        substituteOn={[MIA_VERTRETUNG]}
      />
    );
  }

  /** The teacher goes on to sign November, and the page loads `reloaded`. */
  async function reloadWhileSigning(reloaded: MonthEvent[]) {
    const user = userEvent.setup();
    const view = render(dialog(NOVEMBER));
    await user.type(screen.getByLabelText("Name Lehrkraft"), "Frau Muster");
    await user.click(
      screen.getByRole("button", { name: "Weiter zur Unterschrift" }),
    );
    await drawSignature();
    view.rerender(dialog(reloaded));
    return { user };
  }

  async function sign(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      within(signatureDialog()).getByRole("button", { name: "Bestätigen" }),
    );
    await waitFor(() => expect(submitMonthlyReport).toHaveBeenCalledTimes(1));
  }

  const AS_SHOWN = ["e1", "e2", "e3", "e4", "e5", "e6"].map((id) => ({
    id,
    version: "2026-12-01T09:15:00.123Z",
  }));
  // An admin added Friday the 13th meanwhile.
  const WITH_ADDED_ENTRY = [
    ...NOVEMBER,
    entry("e7", "2026-11-13", "WORK", ["08:00", "12:00"], "lina"),
  ];

  it("signs the entries shown, not one an admin added while the teacher signed", async () => {
    const { user } = await reloadWhileSigning(WITH_ADDED_ENTRY);

    await sign(user);
    expect(submitMonthlyReport).toHaveBeenCalledWith(
      expect.objectContaining({ entries: AS_SHOWN }),
    );
  });

  it("keeps the totals the teacher checked at the signature", async () => {
    await reloadWhileSigning(WITH_ADDED_ENTRY);

    expect(signatureDialog()).toHaveAccessibleDescription(
      "6 Einträge · 11h 30m Arbeit · 2 Krankentage",
    );
  });

  it("signs an entry in the version shown, not in the one saved while the teacher signed", async () => {
    const { user } = await reloadWhileSigning(
      NOVEMBER.map((e) =>
        e.id === "e1"
          ? {
              ...e,
              endTime: "13:00",
              updatedAt: new Date("2026-12-02T10:00:00.000Z"),
            }
          : e,
      ),
    );

    await sign(user);
    expect(submitMonthlyReport).toHaveBeenCalledWith(
      expect.objectContaining({ entries: AS_SHOWN }),
    );
  });

  it("hands the month over as shown when the page loads the same data", async () => {
    const { user } = await reloadWhileSigning(structuredClone(NOVEMBER));

    await sign(user);
    expect(submitMonthlyReport).toHaveBeenCalledWith({
      year: 2026,
      month: 11,
      supervisorName: "Frau Muster",
      signaturePngBase64: CANVAS_PNG_DATA_URL,
      entries: AS_SHOWN,
    });
    await waitFor(() =>
      expect(
        screen.getByText("6 Einträge wurden von Frau Muster unterschrieben."),
      ).toBeVisible(),
    );
  });
});

// The days and the Vertretung are calendar dates (UTC midnight). Read in the
// device's time zone they would move to the evening before in Los Angeles.
describe.each(NON_BERLIN_TIME_ZONES)(
  "HandoverDialog on a device in %s",
  (timeZone) => {
    runInTimeZone(timeZone);

    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows each entry on its own day, with the right weekday", () => {
      renderDialog();

      expect(dayRow("Mo 02.")).toHaveTextContent(
        "Lina Beispielkind08:00–12:00",
      );
      expect(dayRow("Mi 04.")).toHaveTextContent(
        "Mia Vertretungskind08:15–12:00Vertretung",
      );
      expect(dayRow("Fr 06.")).toHaveTextContent("Krank");
      expect(total("Vertretung")).toBe("3h 45m");
    });
  },
);
