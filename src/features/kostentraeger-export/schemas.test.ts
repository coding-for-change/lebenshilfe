import { afterEach, describe, expect, it, vi } from "vitest";
import { NON_BERLIN_TIME_ZONES, runInTimeZone } from "../../../tests/time-zone";
import { ExportRequestSchema, PoolExportRequestSchema } from "./schemas";

// The export dialogs check a request with these schemas, and the Server
// Actions check it again. A period may reach up to the current month, by the
// Berlin clock: the new month starts at midnight in Berlin, which is 23:00 UTC
// in winter and 22:00 UTC in summer time. That holds whatever time zone the
// browser or server is in; the tests run in zones far from Berlin, so they
// don't pass by chance on a machine set to German time.

const FUTURE = "Der Zeitraum darf nicht in der Zukunft liegen.";

type Month = { year: number; month: number };
type Parse = (
  from: Month,
  to: Month,
) => { success: boolean; error?: { issues: { message: string }[] } };

const schemas: [string, Parse][] = [
  [
    "a child's export",
    (from, to) =>
      ExportRequestSchema.safeParse({
        childId: "child-1",
        format: "pdf",
        scope: "combined",
        from,
        to,
        fillWithIndirect: true,
        embedSignatures: false,
      }),
  ],
  [
    "a pool's export",
    (from, to) =>
      PoolExportRequestSchema.safeParse({
        poolId: "pool-1",
        format: "pdf",
        scope: "combined",
        from,
        to,
        embedSignatures: false,
      }),
  ],
];

/** The error messages for exporting `from`–`to` at `now` (UTC). */
function errorsAt(parse: Parse, now: string, from: Month, to: Month = from) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  const { error } = parse(from, to);
  return error ? error.issues.map((issue) => issue.message) : [];
}

describe.each(
  NON_BERLIN_TIME_ZONES.flatMap((timeZone) =>
    schemas.map(([name, parse]) => [name, timeZone, parse] as const),
  ),
)("the period of %s, checked in %s", (_, timeZone, parse) => {
  runInTimeZone(timeZone);

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("at 00:30 on 1 December in Berlin (23:30 UTC on 30 November)", () => {
    const now = "2026-11-30T23:30:00.000Z";

    it("may be the month that just ended", () => {
      expect(errorsAt(parse, now, { year: 2026, month: 11 })).toEqual([]);
    });

    it("may be the month that just started", () => {
      expect(errorsAt(parse, now, { year: 2026, month: 12 })).toEqual([]);
      expect(
        errorsAt(
          parse,
          now,
          { year: 2026, month: 10 },
          { year: 2026, month: 12 },
        ),
      ).toEqual([]);
    });

    it("may not reach into the next month", () => {
      expect(errorsAt(parse, now, { year: 2027, month: 1 })).toEqual([FUTURE]);
    });
  });

  it("may not be December at 23:30 on 30 November in Berlin", () => {
    expect(
      errorsAt(parse, "2026-11-30T22:30:00.000Z", { year: 2026, month: 12 }),
    ).toEqual([FUTURE]);
  });

  describe("at 00:30 on 1 July in Berlin in summer time (22:30 UTC on 30 June)", () => {
    const now = "2026-06-30T22:30:00.000Z";

    it("may be the month that just ended or the one that just started", () => {
      expect(errorsAt(parse, now, { year: 2026, month: 6 })).toEqual([]);
      expect(errorsAt(parse, now, { year: 2026, month: 7 })).toEqual([]);
    });

    it("may not reach into the next month", () => {
      expect(errorsAt(parse, now, { year: 2026, month: 8 })).toEqual([FUTURE]);
    });
  });

  it("may not be July at 23:30 on 30 June in Berlin", () => {
    expect(
      errorsAt(parse, "2026-06-30T21:30:00.000Z", { year: 2026, month: 7 }),
    ).toEqual([FUTURE]);
  });

  it("may be January of the new year at 00:30 on New Year's Day in Berlin", () => {
    expect(
      errorsAt(parse, "2026-12-31T23:30:00.000Z", { year: 2027, month: 1 }),
    ).toEqual([]);
  });
});
