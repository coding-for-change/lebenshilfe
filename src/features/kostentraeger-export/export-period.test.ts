import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportRequestSchema, PoolExportRequestSchema } from "./schemas";

// The period of a Kostenträger export: from a month to a month, in order, at
// most 24 months. Whether the period may reach the current month by the
// Berlin clock is tested in schemas.test.ts (#388); here "now" is the middle
// of November 2026 in every time zone, and every period ends in October 2026
// or earlier.

type Month = { year: number; month: number };

type Issues = { issues: { path: PropertyKey[]; message: string }[] };
type Parse = (from: Month, to: Month) => { error?: Issues };

const schemas: [string, Parse][] = [
  [
    "a child's export",
    (from, to) =>
      ExportRequestSchema.safeParse({
        childId: "child-1",
        format: "xlsx",
        scope: "combined",
        from,
        to,
        fillWithIndirect: false,
        embedSignatures: false,
      }),
  ],
  [
    "a pool's export",
    (from, to) =>
      PoolExportRequestSchema.safeParse({
        poolId: "pool-1",
        format: "xlsx",
        scope: "combined",
        from,
        to,
        embedSignatures: false,
      }),
  ],
];

/** The [path, message] of each problem with the period `from`–`to`. */
function problems(parse: Parse, from: Month, to: Month) {
  const { error } = parse(from, to);
  return (error?.issues ?? []).map((issue) => [
    issue.path.join("."),
    issue.message,
  ]);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: new Date("2026-11-15T12:00:00.000Z"),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(schemas)("the period of %s", (_, parse) => {
  it("may be a single month", () => {
    expect(
      problems(parse, { year: 2026, month: 10 }, { year: 2026, month: 10 }),
    ).toEqual([]);
  });

  it("may span the turn of the year", () => {
    expect(
      problems(parse, { year: 2025, month: 12 }, { year: 2026, month: 1 }),
    ).toEqual([]);
  });

  it("may not end before it starts, also by a year", () => {
    const BEFORE = [["to", "Der End-Monat liegt vor dem Start-Monat."]];

    expect(
      problems(parse, { year: 2026, month: 5 }, { year: 2026, month: 4 }),
    ).toEqual(BEFORE);
    expect(
      problems(parse, { year: 2026, month: 1 }, { year: 2025, month: 12 }),
    ).toEqual(BEFORE);
  });

  it("may cover 24 months, but not 25", () => {
    expect(
      problems(parse, { year: 2024, month: 11 }, { year: 2026, month: 10 }),
    ).toEqual([]);
    expect(
      problems(parse, { year: 2024, month: 10 }, { year: 2026, month: 10 }),
    ).toEqual([
      ["to", "Es können höchstens 24 Monate auf einmal exportiert werden."],
    ]);
  });

  // A period of that one month, so the order and length rules can't refuse
  // it instead. The lowest year allowed (1900, #362) is pinned in
  // tests/unit/earliest-year.test.ts.
  it.each([
    ["month 0", { year: 2025, month: 0 }, "month"],
    ["month 13", { year: 2025, month: 13 }, "month"],
    ["a month that is not a whole number", { year: 2025, month: 1.5 }, "month"],
    ["year 0", { year: 0, month: 6 }, "year"],
  ])("refuses %s, and points at that field", (_, month, field) => {
    expect(problems(parse, month, month).map(([path]) => path)).toEqual([
      `from.${field}`,
      `to.${field}`,
    ]);
  });
});

// The flag records that the admin saw the warning about unsigned entries and
// chose to export without them. Unsigned entries are never billed, with or
// without it (tests/db/exports.test.ts).
it("leaves the choice to export without the unsigned entries unmade unless it is sent", () => {
  const request = ExportRequestSchema.parse({
    childId: "child-1",
    format: "pdf",
    scope: "per-assistant",
    from: { year: 2026, month: 10 },
    to: { year: 2026, month: 10 },
    fillWithIndirect: false,
    embedSignatures: true,
  });
  const poolRequest = PoolExportRequestSchema.parse({
    poolId: "pool-1",
    format: "pdf",
    scope: "per-assistant",
    from: { year: 2026, month: 10 },
    to: { year: 2026, month: 10 },
    embedSignatures: true,
  });

  expect(request.exportWithoutUnsigned).toBe(false);
  expect(poolRequest.exportWithoutUnsigned).toBe(false);
});
