import { beforeEach, describe, expect, it, vi } from "vitest";
import { CostBearerExportFacade } from "./facade";
import type {
  ExportDay,
  ExportDocument,
  ExportMonth,
  ExportRequest,
  PoolExportRequest,
} from "./schemas";
import {
  findChildForExport,
  findPoolForExport,
  listEventsForChildInRange,
  listEventsForPoolInRange,
  type ExportChild,
  type ExportEvent,
} from "./services";

// The billed numbers of the Einsatznachweis (test package L1): the hours,
// time spans and totals a cost bearer sees, built by the facade. The database
// is replaced by an in-memory fake of the services, so these tests need no
// database. The clock is not faked: the request schema refuses future months,
// and every exported month here lies in the past.
//
// Every expected value is worked out by hand from the billing rules in the
// comment next to it, never copied from the code's output. The rules come from
// the code's own comments:
// - Only signed WORK and INDIRECT entries are billed (the services filter).
// - WORK entries are listed per calendar day; INDIRECT entries only count in
//   the month's "Indirekte Leistung" line.
// - The Vor-/Nachviertelstunde adds 15 minutes once per day: before the
//   earliest start and after the latest end, never per block.
// - "auffüllen" tops the indirect line up to the child's approved indirect
//   hours, never below what was logged. Per Schulbegleiter, the approved hours
//   are shared in proportion to logged INDIRECT hours, else WORK hours, else
//   equally, in half hours that still add up to the approved hours. The
//   half-hour grid is part of open decision B2 (#410).
// - Pools get neither the quarter hour nor auffüllen.

vi.mock("./services", () => ({
  findChildForExport: vi.fn(),
  findPoolForExport: vi.fn(),
  listEventsForChildInRange: vi.fn(),
  listEventsForPoolInRange: vi.fn(),
  listUnsignedEventsForChildInRange: vi.fn(),
  listUnsignedEventsForPoolInRange: vi.fn(),
  insertExportAuditRecord: vi.fn(),
}));

// Generated test data only: the names are made up.
const CHILD_ID = "child-1";
const POOL_ID = "pool-1";
const SAM = { id: "user-sam", name: "Sam Beispiel" };
const ALEX = { id: "user-alex", name: "Alex Muster" };
const KIM = { id: "user-kim", name: "Kim Probe" };
type Assistant = typeof SAM;

const NOVEMBER_2026 = { year: 2026, month: 11 };
const OCTOBER_2026 = { year: 2026, month: 10 };

let child: ExportChild | null;
let pool: { id: string; name: string } | null;
let events: ExportEvent[];
let nextId = 0;

function makeChild(overrides: Partial<ExportChild> = {}): ExportChild {
  return {
    id: CHILD_ID,
    firstName: "Mia",
    lastName: "Testkind",
    approvedDirectHours: null,
    approvedIndirectHours: null,
    vorviertelstunde: false,
    nachviertelstunde: false,
    ...overrides,
  };
}

/** A signed entry, as the services return it. */
function entry(
  type: "WORK" | "INDIRECT",
  assistant: Assistant,
  date: string,
  startTime: string,
  endTime: string,
  note: string | null = null,
): ExportEvent {
  nextId += 1;
  return {
    id: `event-${nextId}`,
    type,
    date: new Date(`${date}T00:00:00.000Z`),
    startTime,
    endTime,
    note,
    signatureKey: `signatures/events/${assistant.id}/${nextId}.png`,
    userId: assistant.id,
    user: { id: assistant.id, name: assistant.name },
  };
}

const work = (
  assistant: Assistant,
  date: string,
  start: string,
  end: string,
  note: string | null = null,
) => entry("WORK", assistant, date, start, end, note);

const indirect = (
  assistant: Assistant,
  date: string,
  start: string,
  end: string,
) => entry("INDIRECT", assistant, date, start, end);

beforeEach(() => {
  child = makeChild();
  pool = { id: POOL_ID, name: "Pool Nord" };
  events = [];
  vi.mocked(findChildForExport).mockImplementation(async () => child);
  vi.mocked(findPoolForExport).mockImplementation(async () => pool);
  // Like the query, the fake returns the entries in [start, end). It keeps
  // the order they were given in, so the facade's own search for the
  // earliest start and the latest end is what decides the quarter hour.
  const inRange = async (_id: string, start: Date, end: Date) =>
    events.filter((e) => e.date >= start && e.date < end);
  vi.mocked(listEventsForChildInRange).mockImplementation(inRange);
  vi.mocked(listEventsForPoolInRange).mockImplementation(inRange);
});

function childExport(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    childId: CHILD_ID,
    format: "csv",
    scope: "combined",
    from: NOVEMBER_2026,
    to: NOVEMBER_2026,
    fillWithIndirect: false,
    embedSignatures: false,
    exportWithoutUnsigned: false,
    ...overrides,
  };
}

function poolExport(
  overrides: Partial<PoolExportRequest> = {},
): PoolExportRequest {
  return {
    poolId: POOL_ID,
    format: "csv",
    scope: "combined",
    from: NOVEMBER_2026,
    to: NOVEMBER_2026,
    embedSignatures: false,
    exportWithoutUnsigned: false,
    ...overrides,
  };
}

/** The month sheets of the one combined document. */
async function combined(
  overrides: Partial<ExportRequest> = {},
): Promise<ExportMonth[]> {
  const { documents } = await CostBearerExportFacade.build(
    childExport(overrides),
  );
  expect(documents).toHaveLength(1);
  expect(documents[0].schulbegleiterName).toBeNull();
  return documents[0].months;
}

/** One document per Schulbegleiter. */
async function perAssistant(
  overrides: Partial<ExportRequest> = {},
): Promise<ExportDocument[]> {
  const { documents } = await CostBearerExportFacade.build(
    childExport({ scope: "per-assistant", ...overrides }),
  );
  return documents;
}

function day(month: ExportMonth, iso: string): ExportDay {
  const row = month.days.find((d) => d.iso === iso);
  if (!row) throw new Error(`no row for ${iso}`);
  return row;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function withQuarterHour(vor: boolean, nach: boolean) {
  child = makeChild({ vorviertelstunde: vor, nachviertelstunde: nach });
}

function withApprovedIndirect(hours: number | null) {
  child = makeChild({ approvedIndirectHours: hours });
}

describe("a day's direct hours and the Vor-/Nachviertelstunde", () => {
  it.each([
    // 08:00 → 12:00 = 240 min = 4.00 h
    { vor: false, nach: false, uhrzeit: "08:00 - 12:00", hours: 4 },
    // 07:45 → 12:00 = 255 min = 4.25 h
    { vor: true, nach: false, uhrzeit: "07:45 - 12:00", hours: 4.25 },
    // 08:00 → 12:15 = 255 min = 4.25 h
    { vor: false, nach: true, uhrzeit: "08:00 - 12:15", hours: 4.25 },
    // 07:45 → 12:15 = 270 min = 4.50 h
    { vor: true, nach: true, uhrzeit: "07:45 - 12:15", hours: 4.5 },
  ])(
    "bills 08:00–12:00 as $uhrzeit and $hours h (Vor $vor, Nach $nach)",
    async ({ vor, nach, uhrzeit, hours }) => {
      withQuarterHour(vor, nach);
      events = [work(SAM, "2026-11-02", "08:00", "12:00")];

      const [november] = await combined();

      expect(day(november, "2026-11-02")).toMatchObject({ uhrzeit, hours });
      expect(november.directHours).toBe(hours);
      expect(november.indirectHours).toBe(0);
      expect(november.totalHours).toBe(hours);
    },
  );

  it("widens two adjacent blocks only at the outer edges", async () => {
    withQuarterHour(true, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00"),
      work(SAM, "2026-11-02", "10:00", "12:00"),
    ];

    const [november] = await combined();

    // 07:45 → 10:00 = 135 min = 2.25 h; 10:00 → 12:15 = 135 min = 2.25 h.
    // 2.25 + 2.25 = 4.50 h, the same as one 08:00–12:00 block.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "07:45 - 10:00, 10:00 - 12:15",
      hours: 4.5,
    });
    expect(november.directHours).toBe(4.5);
  });

  it("puts the Vorviertelstunde on the earliest block even when it is listed last", async () => {
    withQuarterHour(true, false);
    events = [
      work(SAM, "2026-11-02", "13:00", "15:00"),
      work(SAM, "2026-11-02", "08:00", "10:00"),
    ];

    const [november] = await combined();
    const monday = day(november, "2026-11-02");

    // 13:00 → 15:00 = 2.00 h (unchanged); 07:45 → 10:00 = 2.25 h.
    // 2.00 + 2.25 = 4.25 h.
    expect(monday.uhrzeit.split(", ").sort()).toEqual([
      "07:45 - 10:00",
      "13:00 - 15:00",
    ]);
    expect(monday.hours).toBe(4.25);
  });

  it("puts the Nachviertelstunde on the latest block even when it is listed neither first nor last", async () => {
    withQuarterHour(false, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00"),
      work(SAM, "2026-11-02", "13:00", "15:00"),
      work(SAM, "2026-11-02", "10:30", "12:00"),
    ];

    const [november] = await combined();
    const monday = day(november, "2026-11-02");

    // 08:00 → 10:00 = 2.00 h; 13:00 → 15:15 = 2.25 h; 10:30 → 12:00 = 1.50 h.
    // 2.00 + 2.25 + 1.50 = 5.75 h.
    expect(monday.uhrzeit.split(", ").sort()).toEqual([
      "08:00 - 10:00",
      "10:30 - 12:00",
      "13:00 - 15:15",
    ]);
    expect(monday.hours).toBe(5.75);
  });

  it("does not bill the gap between two blocks, and adds the Nachviertelstunde to the last one only", async () => {
    withQuarterHour(false, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00"),
      work(SAM, "2026-11-02", "13:00", "15:00"),
    ];

    const [november] = await combined();

    // 08:00 → 10:00 = 2.00 h; 13:00 → 15:15 = 135 min = 2.25 h.
    // The gap 10:00–13:00 is not billed: 2.00 + 2.25 = 4.25 h.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "08:00 - 10:00, 13:00 - 15:15",
      hours: 4.25,
    });
  });

  it("widens every worked day once and leaves the other days of the month empty", async () => {
    withQuarterHour(true, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      work(SAM, "2026-11-04", "09:00", "11:00"),
    ];

    const [november] = await combined();

    // Mon 2 Nov: 07:45 → 12:15 = 4.50 h. Wed 4 Nov: 08:45 → 11:15 = 2.50 h.
    // Month: 4.50 + 2.50 = 7.00 h.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "07:45 - 12:15",
      hours: 4.5,
    });
    expect(day(november, "2026-11-04")).toMatchObject({
      uhrzeit: "08:45 - 11:15",
      hours: 2.5,
    });
    const otherDays = november.days.filter(
      (d) => d.iso !== "2026-11-02" && d.iso !== "2026-11-04",
    );
    // November has 30 days, 28 of them without work.
    expect(otherDays).toHaveLength(28);
    for (const row of otherDays) {
      expect(row).toMatchObject({ uhrzeit: "", hours: 0, schulbegleiter: "" });
    }
    expect(november.directHours).toBe(7);
    expect(november.totalHours).toBe(7);
  });

  it("in the combined export, widens a day shared by two Schulbegleiter once", async () => {
    withQuarterHour(true, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00"),
      work(ALEX, "2026-11-02", "10:00", "12:00"),
    ];

    const [november] = await combined();

    // The day runs 08:00–12:00 across both: 07:45 → 10:00 = 2.25 h and
    // 10:00 → 12:15 = 2.25 h, together 4.50 h.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "07:45 - 10:00, 10:00 - 12:15",
      hours: 4.5,
      schulbegleiter: "Sam Beispiel, Alex Muster",
    });
    expect(november.directHours).toBe(4.5);
  });

  // Known bug B1 (#395): the per-Schulbegleiter sheets bill a shared day for more than the combined export, because each sheet gets its own quarter hours. #395 decides whether the quarter hour is per child or per Schulbegleiter; either way both layouts must bill the same. Remove .fails when fixed.
  it.fails(
    "per Schulbegleiter, bills a day shared by two Schulbegleiter as much as the combined export",
    async () => {
      withQuarterHour(true, true);
      events = [
        work(SAM, "2026-11-02", "08:00", "10:00"),
        work(ALEX, "2026-11-02", "10:00", "12:00"),
      ];

      const [november] = await combined();
      const documents = await perAssistant();
      const sheets = documents.map((d) => d.months[0]);

      // The sheets together bill what the combined export bills, for the day
      // and for the month. Today the combined export bills 07:45 → 12:15 =
      // 4.50 h, and each sheet gets both quarter hours: 07:45 → 10:15 =
      // 2.50 h and 09:45 → 12:15 = 2.50 h, 5.00 h in all.
      expect(documents).toHaveLength(2);
      expect(sum(sheets.map((m) => day(m, "2026-11-02").hours))).toBeCloseTo(
        day(november, "2026-11-02").hours,
        2,
      );
      expect(sum(sheets.map((m) => m.directHours))).toBeCloseTo(
        november.directHours,
        2,
      );
    },
  );

  // Open decision: the free-text notes of every Schulbegleiter go into the cost-bearer file. They can contain health details about the child, so whether they belong there is a data-minimisation question. This pins today's behaviour; change it with the decision.
  it("lists every Schulbegleiter once and joins the notes of the day", async () => {
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00", "Ausflug"),
      work(SAM, "2026-11-02", "10:30", "12:00", "   "),
      work(ALEX, "2026-11-02", "12:00", "13:00", " Arzttermin "),
    ];

    const [november] = await combined();

    // 2.00 h + 1.50 h + 1.00 h = 4.50 h; the half hour 10:00–10:30 is a gap.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "08:00 - 10:00, 10:30 - 12:00, 12:00 - 13:00",
      hours: 4.5,
      schulbegleiter: "Sam Beispiel, Alex Muster",
      bemerkungen: "Ausflug | Arzttermin",
    });
  });

  // Open decision B4 (#412): the same Schulbegleiter's entry submitted twice is billed twice, as there is no overlap check. #412 decides whether the export or only the entry forms must prevent this. This pins today's behaviour; change it with the decision.
  it("bills a duplicate entry of the same Schulbegleiter twice", async () => {
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      work(SAM, "2026-11-02", "08:00", "12:00"),
    ];

    const [november] = await combined();

    // 08:00 → 12:00 = 4.00 h, listed twice: 4.00 + 4.00 = 8.00 h.
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "08:00 - 12:00, 08:00 - 12:00",
      hours: 8,
    });
    expect(november.directHours).toBe(8);
  });

  // Known bug B5 (#399): an entry that ends before it starts is billed as negative hours and lowers the month total. Remove .fails when fixed; if #399 decides that the export refuses such entries, expect that refusal instead.
  it.fails(
    "bills no hours for an entry that ends before it starts",
    async () => {
      events = [
        work(SAM, "2026-11-02", "08:00", "12:00"),
        work(SAM, "2026-11-03", "14:00", "08:00"),
      ];

      const [november] = await combined();

      // Mon: 4.00 h. Tue: 14:00 → 08:00 is not a valid span, so the day bills
      // 0.00 h and the month 4.00 h. Today Tue is −6.00 h and the month
      // −2.00 h. Reading the span as +6.00 h, or as 18.00 h overnight, is
      // wrong too.
      expect(day(november, "2026-11-03").hours).toBe(0);
      expect(november.directHours).toBe(4);
    },
  );

  // Known bug B5 (#399): an end time like 25:00 is read as a valid time. Remove .fails when fixed; if #399 decides that the export refuses such entries, expect that refusal instead.
  it.fails(
    "bills no hours for an entry that ends at an impossible clock time",
    async () => {
      events = [
        work(SAM, "2026-11-02", "08:00", "12:00"),
        work(SAM, "2026-11-03", "08:00", "25:00"),
      ];

      const [november] = await combined();

      // Mon: 4.00 h. Tue: 25:00 is not a clock time, so the day bills 0.00 h
      // and the month 4.00 h. Reading 25:00 as 0 alone would give
      // 0 − 8 = −8.00 h for Tue.
      expect(day(november, "2026-11-03").hours).toBe(0);
      expect(november.directHours).toBe(4);
    },
  );

  // Known bug B6 (#399): the Nachviertelstunde clamps the end to 23:59, so an entry ending at 24:00 bills a minute less than without it. Remove .fails when fixed.
  it.fails(
    "never bills less with the Nachviertelstunde than without it",
    async () => {
      withQuarterHour(false, true);
      events = [work(SAM, "2026-11-02", "20:00", "24:00")];

      const [november] = await combined();

      // 20:00 → 24:00 = 4.00 h, plus a quarter hour. Today the end becomes
      // 23:59: 20:00 → 23:59 = 239 min = 3.98 h.
      expect(day(november, "2026-11-02").hours).toBeGreaterThanOrEqual(4);
    },
  );
});

describe("rounding of the direct hours", () => {
  // Known bug B7 (#411): every block is rounded to 0.01 h before the day is summed, so three 20-minute blocks bill 0.99 h. Remove .fails when fixed.
  it.fails("bills three 20-minute blocks as one hour", async () => {
    events = [
      work(SAM, "2026-11-02", "08:00", "08:20"),
      work(SAM, "2026-11-02", "09:00", "09:20"),
      work(SAM, "2026-11-02", "10:00", "10:20"),
    ];

    const [november] = await combined();

    // 3 × 20 min = 60 min = 1.00 h. Today 3 × 0.33 = 0.99 h.
    expect(day(november, "2026-11-02").hours).toBe(1);
  });

  // Open decision B7 (#411): every day is rounded to 0.01 h before the month is summed, so the month total is the sum of the printed day rows, not of the exact minutes. This pins today's behaviour; change it with the decision.
  it("bills 20 days of 08:00–12:10 as the sum of the rounded days, 83.40 h", async () => {
    const weekdays = [
      2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 23, 24, 25, 26, 27,
    ];
    events = weekdays.map((d) =>
      work(SAM, `2026-11-${String(d).padStart(2, "0")}`, "08:00", "12:10"),
    );

    const [november] = await combined();

    // Each day: 250 min = 4.1666… h → 4.17 h. Month: 20 × 4.17 = 83.40 h.
    // The exact minutes would give 20 × 250 = 5000 min = 83.33 h.
    expect(day(november, "2026-11-02").hours).toBe(4.17);
    expect(november.directHours).toBe(83.4);
  });
});

describe("indirect hours and auffüllen", () => {
  it("counts INDIRECT entries only in the indirect line, without a quarter hour", async () => {
    withQuarterHour(true, true);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "14:00", "15:30"),
    ];

    const [november] = await combined();

    // Direct: 07:45 → 12:15 = 4.50 h. Indirect: 14:00 → 15:30 = 1.50 h,
    // no quarter hour and no day row. auffüllen off: indirect = 1.50 h.
    // Total: 4.50 + 1.50 = 6.00 h.
    expect(day(november, "2026-11-03")).toMatchObject({
      uhrzeit: "",
      hours: 0,
    });
    expect(november.directHours).toBe(4.5);
    expect(november.indirectHours).toBe(1.5);
    expect(november.totalHours).toBe(6);
  });

  it("tops the indirect hours up to the approved hours", async () => {
    withApprovedIndirect(6);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "13:00", "15:00"),
    ];

    const [november] = await combined({ fillWithIndirect: true });

    // Logged indirect 2.00 h, approved 6 h: max(2, 6) = 6.00 h.
    // Total: 4.00 direct + 6.00 indirect = 10.00 h.
    expect(november.directHours).toBe(4);
    expect(november.indirectHours).toBe(6);
    expect(november.totalHours).toBe(10);
  });

  it("bills only the logged indirect hours when auffüllen is off, even with approved hours", async () => {
    withApprovedIndirect(6);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "13:00", "15:00"),
    ];

    const [november] = await combined({ fillWithIndirect: false });
    const [sheet] = await perAssistant({ fillWithIndirect: false });

    // auffüllen off: the approved 6 h are not used. Indirect is the logged
    // 13:00 → 15:00 = 2.00 h in both scopes. Total: 4.00 + 2.00 = 6.00 h.
    expect(november.indirectHours).toBe(2);
    expect(november.totalHours).toBe(6);
    expect(sheet.months[0].indirectHours).toBe(2);
    expect(sheet.months[0].totalHours).toBe(6);
  });

  it("in a multi-month export, counts each month's indirect hours only in that month", async () => {
    events = [
      work(SAM, "2025-10-06", "08:00", "12:00"),
      indirect(SAM, "2025-11-04", "13:00", "15:00"),
      work(SAM, "2025-12-01", "08:00", "12:00"),
    ];

    const months = await combined({
      fillWithIndirect: false,
      from: { year: 2025, month: 10 },
      to: { year: 2025, month: 12 },
    });

    // October and December: 4.00 h direct each, no indirect. November: only
    // 13:00 → 15:00 = 2.00 h indirect. auffüllen off: 2.00 h indirect in all.
    expect(
      months.map((m) => [m.label, m.directHours, m.indirectHours]),
    ).toEqual([
      ["Okt 25", 4, 0],
      ["Nov 25", 0, 2],
      ["Dez 25", 4, 0],
    ]);
  });

  it("never bills less indirect time than was logged", async () => {
    withApprovedIndirect(6);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-04", "08:00", "16:00"),
    ];

    const [november] = await combined({ fillWithIndirect: true });

    // Logged indirect 08:00 → 16:00 = 8.00 h, approved 6 h: max(8, 6) = 8.
    // Total: 4.00 + 8.00 = 12.00 h.
    expect(november.indirectHours).toBe(8);
    expect(november.totalHours).toBe(12);
  });

  it("keeps approved hours that are not on the half-hour grid in the combined export", async () => {
    withApprovedIndirect(2.25);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "13:00", "14:00"),
    ];

    const [november] = await combined({ fillWithIndirect: true });

    // Logged 1.00 h, approved 2.25 h: max(1, 2.25) = 2.25 h.
    expect(november.indirectHours).toBe(2.25);
    expect(november.totalHours).toBe(6.25);
  });

  it("bills only the logged indirect hours when the child has no approved hours", async () => {
    withApprovedIndirect(null);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "13:00", "14:30"),
    ];

    const [november] = await combined({ fillWithIndirect: true });
    const [sheet] = await perAssistant({ fillWithIndirect: true });

    // No approved hours counts as 0: max(1.5, 0) = 1.50 h, in both scopes.
    expect(november.indirectHours).toBe(1.5);
    expect(sheet.months[0].indirectHours).toBe(1.5);
  });

  it("per Schulbegleiter, shares the approved hours by logged indirect hours", async () => {
    withApprovedIndirect(10);
    events = [
      indirect(ALEX, "2026-11-02", "13:00", "16:00"),
      indirect(SAM, "2026-11-03", "13:00", "14:00"),
    ];

    const documents = await perAssistant({ fillWithIndirect: true });

    // Logged 3 h : 1 h. Shares of 10 h: 10 × 3/4 = 7.50 h and
    // 10 × 1/4 = 2.50 h. Each is above what was logged. 7.50 + 2.50 = 10.
    expect(documents.map((d) => d.schulbegleiterName)).toEqual([
      "Alex Muster",
      "Sam Beispiel",
    ]);
    expect(documents.map((d) => d.months[0].indirectHours)).toEqual([7.5, 2.5]);
  });

  it("per Schulbegleiter, shares the approved hours by direct hours when nobody logged indirect time", async () => {
    withApprovedIndirect(4);
    events = [
      work(ALEX, "2026-11-02", "08:00", "14:00"),
      work(SAM, "2026-11-03", "08:00", "10:00"),
    ];

    const documents = await perAssistant({ fillWithIndirect: true });

    // Direct 6 h : 2 h. Shares of 4 h: 4 × 6/8 = 3.00 h, 4 × 2/8 = 1.00 h.
    expect(documents.map((d) => d.months[0].indirectHours)).toEqual([3, 1]);
    expect(documents.map((d) => d.months[0].totalHours)).toEqual([9, 3]);
  });

  it("per Schulbegleiter, rounds the shares to half hours that still add up to the approved hours", async () => {
    withApprovedIndirect(10);
    events = [
      indirect(ALEX, "2026-11-02", "13:00", "14:00"),
      indirect(KIM, "2026-11-03", "13:00", "14:00"),
      indirect(SAM, "2026-11-04", "13:00", "14:00"),
    ];

    const documents = await perAssistant({ fillWithIndirect: true });
    const shares = documents.map((d) => d.months[0].indirectHours);

    // 10 h over three equal weights is 3.33… h each. On the half-hour grid
    // that is 3.00 h each (9.00 h), plus two extra half hours to reach
    // 10.00 h: two sheets get 3.50 h, one gets 3.00 h.
    expect([...shares].sort()).toEqual([3, 3.5, 3.5]);
    expect(sum(shares)).toBeCloseTo(10, 2);
  });

  it("per Schulbegleiter, gives the leftover half hour to the share with the largest remainder", async () => {
    withApprovedIndirect(10);
    events = [
      indirect(ALEX, "2026-11-02", "13:00", "14:00"),
      indirect(SAM, "2026-11-03", "13:00", "15:00"),
    ];

    const documents = await perAssistant({ fillWithIndirect: true });

    // Logged 1 h : 2 h. Shares of 10 h: 3.33… h and 6.66… h, on the half-hour
    // grid 3.00 h and 6.50 h (9.50 h). The leftover half hour goes to Alex,
    // whose remainder (0.33… h) is larger than Sam's (0.16… h).
    // 3.50 + 6.50 = 10.00 h.
    expect(documents.map((d) => d.schulbegleiterName)).toEqual([
      "Alex Muster",
      "Sam Beispiel",
    ]);
    expect(documents.map((d) => d.months[0].indirectHours)).toEqual([3.5, 6.5]);
  });

  it("per Schulbegleiter, shares the approved hours month by month", async () => {
    withApprovedIndirect(4);
    events = [
      indirect(ALEX, "2026-10-06", "13:00", "14:00"),
      indirect(SAM, "2026-11-03", "13:00", "14:00"),
    ];

    const documents = await perAssistant({
      fillWithIndirect: true,
      from: OCTOBER_2026,
    });

    // October: only Alex logged indirect time, so Alex's sheet gets all 4 h
    // and Sam's 0 h. November: only Sam did, so the other way round.
    // Weighed over both months (1 h : 1 h), each sheet would get 2 h a month.
    expect(
      documents.map((d) => [
        d.schulbegleiterName,
        d.months.map((m) => m.indirectHours),
      ]),
    ).toEqual([
      ["Alex Muster", [4, 0]],
      ["Sam Beispiel", [0, 4]],
    ]);
  });

  it("per Schulbegleiter, bills a single Schulbegleiter exactly like the combined export", async () => {
    child = makeChild({
      vorviertelstunde: true,
      nachviertelstunde: true,
      approvedIndirectHours: 6,
    });
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      work(SAM, "2026-11-03", "08:00", "10:00"),
      work(SAM, "2026-11-03", "10:00", "12:00"),
      indirect(SAM, "2026-11-04", "13:00", "15:00"),
    ];

    const [november] = await combined({ fillWithIndirect: true });
    const [sheet] = await perAssistant({ fillWithIndirect: true });

    // Mon: 07:45 → 12:15 = 4.50 h. Tue: 07:45 → 10:00 + 10:00 → 12:15
    // = 2.25 + 2.25 = 4.50 h. Direct 9.00 h. Indirect: max(2, 6) = 6.00 h;
    // the one share of 6 h is 6 h. Total 15.00 h.
    expect(november.directHours).toBe(9);
    expect(november.indirectHours).toBe(6);
    expect(november.totalHours).toBe(15);
    expect(sheet.schulbegleiterName).toBe("Sam Beispiel");
    expect(sheet.months[0]).toEqual(november);
  });

  // Open decision B2 (#410): per Schulbegleiter, the approved hours are shared on a half-hour grid, so 2.25 approved hours of a single Schulbegleiter bill 2.50 h, while the combined export bills 2.25 h. #410 decides the grid. This pins today's behaviour; change it with the decision.
  it("per Schulbegleiter, bills 2.25 approved hours of a single Schulbegleiter as 2.50 h", async () => {
    withApprovedIndirect(2.25);
    events = [indirect(SAM, "2026-11-03", "13:00", "14:00")];

    const [sheet] = await perAssistant({ fillWithIndirect: true });

    // Logged 1.00 h, approved 2.25 h. The one share of 2.25 h lands on the
    // half-hour grid at 2.50 h, and max(1, 2.5) = 2.50 h.
    expect(sheet.months[0].indirectHours).toBe(2.5);
  });

  // Known bug B2 (#410): per Schulbegleiter, a sheet bills the larger of its logged hours and its rounded share, so the sheets together bill more than the approved hours. Remove .fails when fixed.
  it.fails(
    "per Schulbegleiter, bills no more indirect time in all than the combined export",
    async () => {
      withApprovedIndirect(10);
      events = [
        indirect(ALEX, "2026-11-02", "14:00", "14:24"),
        indirect(SAM, "2026-11-03", "08:00", "17:36"),
      ];

      const [november] = await combined({ fillWithIndirect: true });
      const documents = await perAssistant({ fillWithIndirect: true });

      // Logged 24 min = 0.40 h and 9 h 36 min = 9.60 h, 10.00 h in all; approved
      // 10 h. Combined: max(10, 10) = 10.00 h. Today the shares are 0.50 h and
      // 9.50 h, and the sheets bill max(0.4, 0.5) + max(9.6, 9.5) = 10.10 h.
      expect(november.indirectHours).toBe(10);
      expect(sum(documents.map((d) => d.months[0].indirectHours))).toBeCloseTo(
        10,
        2,
      );
    },
  );

  // Open decision B3 (#410): auffüllen tops up every month of the export, also a month in which the child got no service at all. #410 decides what counts as a month with service. This pins today's behaviour; change it with the decision.
  it("tops up a month without any entry to the approved hours", async () => {
    withApprovedIndirect(6);
    events = [
      work(SAM, "2026-11-02", "08:00", "12:00"),
      indirect(SAM, "2026-11-03", "13:00", "15:00"),
    ];

    const [october, november] = await combined({
      fillWithIndirect: true,
      from: OCTOBER_2026,
    });

    // November: max(2, 6) = 6.00 h. October has no entry at all and still
    // bills max(0, 6) = 6.00 h of indirect time and nothing else.
    expect(november.indirectHours).toBe(6);
    expect(october.directHours).toBe(0);
    expect(october.indirectHours).toBe(6);
    expect(october.totalHours).toBe(6);
  });

  // Open decision B3 (#410): per Schulbegleiter, a month without any entry splits the approved hours equally between the sheets. This pins today's behaviour; change it with the decision.
  it("per Schulbegleiter, splits the approved hours equally in a month without any entry", async () => {
    withApprovedIndirect(6);
    events = [
      work(ALEX, "2026-11-02", "08:00", "12:00"),
      work(SAM, "2026-11-03", "08:00", "12:00"),
    ];

    const documents = await perAssistant({
      fillWithIndirect: true,
      from: OCTOBER_2026,
    });

    // October has no entry, so there is nothing to weigh by: 6 h are split
    // equally, 3.00 h + 3.00 h. November: direct 4 h : 4 h, also 3.00 h each.
    expect(documents.map((d) => d.months.map((m) => m.indirectHours))).toEqual([
      [3, 3],
      [3, 3],
    ]);
  });
});

describe("one document per Schulbegleiter", () => {
  it("makes one document per Schulbegleiter in German alphabetical order, each with only their own hours", async () => {
    const ZOE = { id: "user-zoe", name: "Zoe Beispiel" };
    const AENNE = { id: "user-aenne", name: "Änne Muster" };
    const BEN = { id: "user-ben", name: "Ben Probe" };
    events = [
      work(ZOE, "2026-11-02", "08:00", "12:00"),
      work(AENNE, "2026-11-03", "08:00", "10:00"),
      work(BEN, "2026-11-04", "08:00", "11:00"),
    ];

    const documents = await perAssistant();

    // "Ä" sorts with "A" in German, so Änne comes first (in plain code point
    // order it would come last). 4.00 h, 2.00 h and 3.00 h.
    expect(
      documents.map((d) => [
        d.subjectName,
        d.schulbegleiterName,
        d.months[0].directHours,
      ]),
    ).toEqual([
      ["Mia Testkind", "Änne Muster", 2],
      ["Mia Testkind", "Ben Probe", 3],
      ["Mia Testkind", "Zoe Beispiel", 4],
    ]);
    expect(day(documents[0].months[0], "2026-11-02").hours).toBe(0);
  });

  it("refuses a child that does not exist, and a per-Schulbegleiter export without entries", async () => {
    await expect(
      CostBearerExportFacade.build(childExport({ scope: "per-assistant" })),
    ).rejects.toThrow(
      "Im gewählten Zeitraum gibt es keine Einträge für dieses Kind.",
    );

    child = null;
    await expect(CostBearerExportFacade.build(childExport())).rejects.toThrow(
      "Kind nicht gefunden.",
    );
  });
});

describe("months, weekends and holidays", () => {
  it("bills a December export from 1 to 31 December only", async () => {
    events = [
      work(SAM, "2025-11-30", "08:00", "12:00"),
      work(SAM, "2025-12-01", "08:00", "12:00"),
      work(ALEX, "2025-12-31", "08:00", "12:00"),
      work(SAM, "2026-01-01", "08:00", "12:00"),
    ];

    const build = await CostBearerExportFacade.build(
      childExport({
        from: { year: 2025, month: 12 },
        to: { year: 2025, month: 12 },
      }),
    );
    const [december] = build.documents[0].months;

    // 1 Dec and 31 Dec are in the month: 4.00 + 4.00 = 8.00 h from two
    // entries by two Schulbegleiter. 30 Nov and 1 Jan are not billed.
    expect(december.label).toBe("Dez 25");
    expect(december.days).toHaveLength(31);
    expect(day(december, "2025-12-31").hours).toBe(4);
    expect(december.directHours).toBe(8);
    expect(build.entryCount).toBe(2);
    expect(build.schulbegleiterUserIds).toEqual([ALEX.id, SAM.id].sort());
  });

  it("bills an export from December to January into the right month each", async () => {
    events = [
      work(SAM, "2025-12-31", "08:00", "12:00"),
      work(SAM, "2026-01-01", "10:00", "12:30"),
      work(SAM, "2026-02-01", "08:00", "12:00"),
    ];

    const build = await CostBearerExportFacade.build(
      childExport({
        from: { year: 2025, month: 12 },
        to: { year: 2026, month: 1 },
      }),
    );
    const months = build.documents[0].months;

    // 31 Dec: 4.00 h in December. 1 Jan: 10:00 → 12:30 = 2.50 h in January.
    // 1 Feb is outside the export.
    expect(months.map((m) => [m.label, m.days.length, m.directHours])).toEqual([
      ["Dez 25", 31, 4],
      ["Jan 26", 31, 2.5],
    ]);
    expect(day(months[0], "2025-12-31").dateLabel).toBe("31.12.25");
    expect(day(months[1], "2026-01-01").dateLabel).toBe("01.01.26");
    expect(build.entryCount).toBe(2);
  });

  it("lists 29 days for February 2024 and 28 for February 2026", async () => {
    events = [work(SAM, "2024-02-29", "08:00", "12:00")];

    const [february2024] = await combined({
      from: { year: 2024, month: 2 },
      to: { year: 2024, month: 2 },
    });
    const [february2026] = await combined({
      from: { year: 2026, month: 2 },
      to: { year: 2026, month: 2 },
    });

    // 2024 is a leap year; 29 Feb 2024 was a Thursday.
    expect(february2024.days).toHaveLength(29);
    expect(february2024.days.at(-1)).toMatchObject({
      iso: "2024-02-29",
      weekday: "Do",
      hours: 4,
    });
    expect(february2024.directHours).toBe(4);
    expect(february2026.days).toHaveLength(28);
    expect(february2026.days.at(-1)?.iso).toBe("2026-02-28");
  });

  // Open decision: direct work on a Saturday or Sunday is billed like any other day. The Schulbegleiter's own form refuses weekend work, but an admin's entry does not. This pins today's behaviour; change it with the decision.
  it("shades weekends and bills work on a Saturday like any other day", async () => {
    events = [work(SAM, "2026-03-07", "08:00", "12:00")];

    const [march] = await combined({
      from: { year: 2026, month: 3 },
      to: { year: 2026, month: 3 },
    });

    // 1 March 2026 is a Sunday, 2 March a Monday, 7 March a Saturday.
    expect(march.days).toHaveLength(31);
    expect(day(march, "2026-03-01")).toMatchObject({
      dateLabel: "01.03.26",
      weekday: "So",
      isWeekend: true,
    });
    expect(day(march, "2026-03-02")).toMatchObject({
      weekday: "Mo",
      isWeekend: false,
    });
    expect(day(march, "2026-03-07")).toMatchObject({
      weekday: "Sa",
      isWeekend: true,
      uhrzeit: "08:00 - 12:00",
      hours: 4,
    });
    expect(march.directHours).toBe(4);
  });

  // Open decision B13: work on a public or school holiday (or a child's sick day) is billed like any other day; the export never reads holidays or sick days. This pins today's behaviour; change it if the decision goes the other way.
  it("bills work on a public holiday like any other day, without marking the row", async () => {
    events = [work(SAM, "2025-12-25", "08:00", "12:00")];

    const [december] = await combined({
      from: { year: 2025, month: 12 },
      to: { year: 2025, month: 12 },
    });

    // Thu 25 Dec 2025 (Christmas Day): 08:00 → 12:00 = 4.00 h.
    expect(day(december, "2025-12-25")).toMatchObject({
      weekday: "Do",
      isWeekend: false,
      uhrzeit: "08:00 - 12:00",
      hours: 4,
    });
    expect(december.directHours).toBe(4);
  });
});

describe("pool exports", () => {
  // Open decision B14: pool hours never get the Vor-/Nachviertelstunde (a pool has no such setting) and never get auffüllen. This pins today's behaviour; change it if the decision goes the other way.
  it("bills pool hours as logged, with no quarter hour and no indirect line", async () => {
    events = [
      work(SAM, "2026-11-02", "08:00", "10:00"),
      work(ALEX, "2026-11-02", "10:00", "12:00"),
    ];

    const { documents } =
      await CostBearerExportFacade.buildForPool(poolExport());

    // 08:00 → 10:00 + 10:00 → 12:00 = 4.00 h, unwidened.
    expect(documents).toHaveLength(1);
    expect(documents[0].subjectName).toBe("Pool Nord");
    expect(documents[0].schulbegleiterName).toBeNull();
    const [november] = documents[0].months;
    expect(day(november, "2026-11-02")).toMatchObject({
      uhrzeit: "08:00 - 10:00, 10:00 - 12:00",
      hours: 4,
      schulbegleiter: "Sam Beispiel, Alex Muster",
    });
    expect(november.directHours).toBe(4);
    expect(november.indirectHours).toBe(0);
    expect(november.totalHours).toBe(4);
  });

  it("makes one pool document per Schulbegleiter, in alphabetical order, up to the end of December", async () => {
    events = [
      work(SAM, "2025-10-31", "08:00", "12:00"),
      work(SAM, "2025-11-03", "08:00", "10:00"),
      work(ALEX, "2025-11-03", "10:00", "12:30"),
      work(SAM, "2025-12-31", "08:00", "12:00"),
      work(ALEX, "2026-01-01", "08:00", "12:00"),
    ];

    const build = await CostBearerExportFacade.buildForPool(
      poolExport({
        scope: "per-assistant",
        from: { year: 2025, month: 11 },
        to: { year: 2025, month: 12 },
      }),
    );

    // November and December 2025. Alex: 10:00 → 12:30 = 2.50 h in November.
    // Sam: 08:00 → 10:00 = 2.00 h in November, 4.00 h on 31 December.
    // 31 October and 1 January are outside the export.
    expect(build.documents.map((d) => d.schulbegleiterName)).toEqual([
      "Alex Muster",
      "Sam Beispiel",
    ]);
    const [alex, sam] = build.documents;
    expect(alex.months.map((m) => [m.label, m.directHours])).toEqual([
      ["Nov 25", 2.5],
      ["Dez 25", 0],
    ]);
    expect(sam.months.map((m) => [m.label, m.directHours])).toEqual([
      ["Nov 25", 2],
      ["Dez 25", 4],
    ]);
    expect(build.entryCount).toBe(3);
  });

  it("refuses a pool that does not exist, and a per-Schulbegleiter pool export without entries", async () => {
    await expect(
      CostBearerExportFacade.buildForPool(
        poolExport({ scope: "per-assistant" }),
      ),
    ).rejects.toThrow(
      "Im gewählten Zeitraum gibt es keine Einträge für diesen Pool.",
    );

    pool = null;
    await expect(
      CostBearerExportFacade.buildForPool(poolExport()),
    ).rejects.toThrow("Pool nicht gefunden.");
  });
});
