import { describe, expect, it } from "vitest";
import {
  addIsoDays,
  blockOn,
  earliestChangeDate,
  existsFrom,
  involvedProfiles,
  isoWeekday,
  normalizeExceptions,
  planInRange,
  planOn,
  removeFrom,
  reportVertretung,
  withdrawVertretung,
  setCoversFrom,
  setException,
  setTimesFrom,
  validOn,
  type PlanBlock,
} from "./block-plan";

// Ben's Monday (#516): 08:00-12:00 with Sam. 2024-11-11, -18 and -25 are
// Mondays.
function ben(overrides: Partial<PlanBlock> = {}): PlanBlock {
  return {
    id: "b1",
    childId: "ben",
    weekday: 0,
    versions: [
      {
        validFrom: null,
        validUntil: null,
        startTime: "08:00",
        endTime: "12:00",
      },
    ],
    covers: [{ profileId: "sam", validFrom: null, validUntil: null }],
    exceptions: [],
    ...overrides,
  };
}

describe("reading the plan of a date", () => {
  it("knows weekdays and validity, both ends included", () => {
    expect(isoWeekday("2024-11-11")).toBe(0);
    expect(isoWeekday("2024-11-17")).toBe(6);
    expect(addIsoDays("2024-11-30", 1)).toBe("2024-12-01");
    const row = { validFrom: "2024-11-18", validUntil: "2024-11-30" } as const;
    expect(validOn(row, "2024-11-17")).toBe(false);
    expect(validOn(row, "2024-11-18")).toBe(true);
    expect(validOn(row, "2024-11-30")).toBe(true);
    expect(validOn(row, "2024-12-01")).toBe(false);
    expect(validOn({ validFrom: null, validUntil: null }, "1900-01-01")).toBe(
      true,
    );
  });

  it("gives the block on its weekday only, with the version and people valid then", () => {
    const block = ben({
      versions: setTimesFrom(ben().versions, "2024-11-18", {
        startTime: "09:00",
        endTime: "13:00",
      }),
      covers: setCoversFrom(ben().covers, "2024-12-01", ["anna"]),
    });
    expect(blockOn(block, "2024-11-12")).toBeNull();
    expect(blockOn(block, "2024-11-11")).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
      profileIds: ["sam"],
      isVertretung: false,
      exceptionId: null,
    });
    expect(blockOn(block, "2024-11-25")).toMatchObject({
      startTime: "09:00",
      profileIds: ["sam"],
    });
    expect(blockOn(block, "2024-12-02")).toMatchObject({
      startTime: "09:00",
      profileIds: ["anna"],
    });
  });

  it("applies an exception's times, people or cancellation on its date", () => {
    const block = ben({
      exceptions: [
        {
          id: "e1",
          date: "2024-11-25",
          startTime: "09:00",
          endTime: "13:00",
          cancelled: false,
          coverOverride: true,
          profileIds: ["anna"],
        },
        {
          id: "e2",
          date: "2024-12-02",
          startTime: null,
          endTime: null,
          cancelled: true,
          coverOverride: false,
          profileIds: [],
        },
      ],
    });
    expect(blockOn(block, "2024-11-25")).toMatchObject({
      startTime: "09:00",
      endTime: "13:00",
      regularStartTime: "08:00",
      regularProfileIds: ["sam"],
      profileIds: ["anna"],
      exceptionId: "e1",
      timesChanged: true,
      isVertretung: true,
    });
    expect(planOn([block], "2024-12-02")).toEqual([]);
    expect(
      planOn([block], "2024-12-02", { includeCancelled: true }),
    ).toHaveLength(1);
  });

  it("lists a range's blocks by date, earliest block first", () => {
    const afternoon = ben({
      id: "b2",
      versions: [
        {
          validFrom: null,
          validUntil: null,
          startTime: "13:00",
          endTime: "15:00",
        },
      ],
    });
    const days = planInRange([afternoon, ben()], "2024-11-10", "2024-11-18");
    expect(days.map((d) => `${d.date} ${d.startTime}`)).toEqual([
      "2024-11-11 08:00",
      "2024-11-11 13:00",
      "2024-11-18 08:00",
      "2024-11-18 13:00",
    ]);
  });
});

describe("changing a history", () => {
  const times = { startTime: "09:00", endTime: "13:00" };

  it("Ab [Datum] cuts the times at the date, over changes planned later", () => {
    const planned = setTimesFrom(ben().versions, "2025-01-06", {
      startTime: "10:00",
      endTime: "14:00",
    });
    expect(setTimesFrom(planned, "2024-11-18", times)).toEqual([
      {
        validFrom: null,
        validUntil: "2024-11-17",
        startTime: "08:00",
        endTime: "12:00",
      },
      { validFrom: "2024-11-18", validUntil: null, ...times },
    ]);
  });

  it("Für alle Wochen keeps when the block starts and ends", () => {
    const versions = [
      {
        validFrom: "2024-11-04" as const,
        validUntil: "2024-11-17" as const,
        startTime: "08:00",
        endTime: "12:00",
      },
      {
        validFrom: "2024-11-18" as const,
        validUntil: "2025-07-31" as const,
        startTime: "08:30",
        endTime: "12:30",
      },
    ];
    expect(setTimesFrom(versions, null, times)).toEqual([
      { validFrom: "2024-11-04", validUntil: "2025-07-31", ...times },
    ]);
    // A date before the block starts applies from its first day.
    expect(setTimesFrom(versions, "2024-10-01", times)).toEqual([
      { validFrom: "2024-11-04", validUntil: "2025-07-31", ...times },
    ]);
  });

  it("joins versions that end up with the same times", () => {
    const split = setTimesFrom(ben().versions, "2024-11-18", times);
    expect(
      setTimesFrom(split, "2024-11-18", {
        startTime: "08:00",
        endTime: "12:00",
      }),
    ).toEqual(ben().versions);
  });

  it("Ab [Datum] for people keeps the earlier rows and joins a person who stays", () => {
    expect(setCoversFrom(ben().covers, "2024-12-01", ["sam", "anna"])).toEqual([
      { profileId: "sam", validFrom: null, validUntil: null },
      { profileId: "anna", validFrom: "2024-12-01", validUntil: null },
    ]);
    expect(setCoversFrom(ben().covers, null, [])).toEqual([]);
  });

  it("removes a block from a date on, with its later exceptions", () => {
    const block = setException(ben(), "2024-12-09", {
      coverOverride: true,
      profileIds: ["anna"],
    });
    const removed = removeFrom(
      setException(block, "2024-11-11", { cancelled: true }),
      "2024-12-02",
    );
    expect(removed.versions).toEqual([
      {
        validFrom: null,
        validUntil: "2024-12-01",
        startTime: "08:00",
        endTime: "12:00",
      },
    ]);
    expect(removed.covers[0].validUntil).toBe("2024-12-01");
    expect(removed.exceptions.map((e) => e.date)).toEqual(["2024-11-11"]);
    expect(removeFrom(block, null).versions).toEqual([]);
    expect(existsFrom(removed, "2024-12-02")).toBe(false);
    expect(existsFrom(removed, "2024-12-01")).toBe(true);
    expect(existsFrom(ben({ versions: [] }), null)).toBe(false);
  });

  it("drops what an exception no longer changes", () => {
    const sameTimes = setException(ben(), "2024-11-25", {
      startTime: "08:00",
      endTime: "12:00",
    });
    expect(sameTimes.exceptions).toEqual([]);
    const samePeople = setException(ben(), "2024-11-25", {
      coverOverride: true,
      profileIds: ["sam"],
    });
    expect(samePeople.exceptions).toEqual([]);
    const notThatDay = normalizeExceptions(
      ben({
        exceptions: [
          {
            date: "2024-11-26",
            startTime: null,
            endTime: null,
            cancelled: true,
            coverOverride: false,
            profileIds: [],
          },
        ],
      }),
    );
    expect(notThatDay.exceptions).toEqual([]);
    const cancelled = setException(
      setException(ben(), "2024-11-25", {
        coverOverride: true,
        profileIds: ["anna"],
      }),
      "2024-11-25",
      { cancelled: true },
    );
    expect(cancelled.exceptions).toEqual([
      {
        date: "2024-11-25",
        startTime: null,
        endTime: null,
        cancelled: true,
        coverOverride: false,
        profileIds: [],
      },
    ]);
  });
});

describe("handed-over months", () => {
  it("names the people a change touches", () => {
    const block = ben({
      covers: setCoversFrom(ben().covers, "2024-12-01", ["anna"]),
      exceptions: [
        {
          date: "2024-11-18",
          startTime: null,
          endTime: null,
          cancelled: false,
          coverOverride: true,
          profileIds: ["alex"],
        },
      ],
    });
    expect(involvedProfiles(block, { kind: "always" }).sort()).toEqual([
      "alex",
      "anna",
      "sam",
    ]);
    expect(
      involvedProfiles(block, { kind: "from", date: "2024-12-01" }, [
        "kim",
      ]).sort(),
    ).toEqual(["anna", "kim"]);
    expect(
      involvedProfiles(block, { kind: "day", date: "2024-11-18" }).sort(),
    ).toEqual(["alex", "sam"]);
    expect(
      involvedProfiles(block, { kind: "day", date: "2024-11-19" }),
    ).toEqual([]);
  });

  it("starts after the latest handed-over month of those people", () => {
    const handed = new Map([
      ["sam", "2024-11-30" as const],
      ["anna", "2024-10-31" as const],
    ]);
    expect(earliestChangeDate(["anna", "sam"], handed)).toEqual({
      date: "2024-12-01",
      profileId: "sam",
    });
    expect(earliestChangeDate(["kim"], handed)).toBeNull();
  });
});

describe("a Vertretung a Schulbegleiter reports", () => {
  const afternoon = ben({
    id: "b2",
    versions: [
      {
        validFrom: null,
        validUntil: null,
        startTime: "13:00",
        endTime: "15:00",
      },
    ],
  });
  const report = {
    childId: "ben",
    date: "2024-11-25" as const,
    profileId: "anna",
    startTime: "08:00",
    endTime: "12:00",
  };

  it("covers the day's blocks the reported times overlap, and leaves someone else's Vertretung", () => {
    const planned = setException(afternoon, "2024-11-25", {
      coverOverride: true,
      profileIds: ["alex"],
    });
    const { changed, created } = reportVertretung([ben(), planned], {
      ...report,
      endTime: "14:00",
    });
    expect(created).toBeNull();
    expect(changed.map((c) => c.after.id)).toEqual(["b1"]);
    expect(blockOn(changed[0].after, "2024-11-25")).toMatchObject({
      profileIds: ["anna"],
      isVertretung: true,
    });
    // Already planned for them: nothing to change.
    expect(reportVertretung([changed[0].after], report).changed).toEqual([]);
  });

  it("gives a day without such a block a block of that date only, and takes it away again on the undo", () => {
    const { changed, created } = reportVertretung([afternoon], report);
    expect(changed).toEqual([]);
    expect(created).toMatchObject({
      childId: "ben",
      weekday: 0,
      versions: [
        {
          validFrom: "2024-11-25",
          validUntil: "2024-11-25",
          startTime: "08:00",
          endTime: "12:00",
        },
      ],
      covers: [],
    });
    const oneDay = { ...created!, id: "b3" };
    expect(
      withdrawVertretung([afternoon, oneDay], "2024-11-25", "anna"),
    ).toEqual({
      changed: [],
      removed: [oneDay],
    });
  });

  it("brings back the regular plan, or the other people of the exception, on the undo", () => {
    const one = setException(ben(), "2024-11-25", {
      coverOverride: true,
      profileIds: ["anna"],
    });
    const back = withdrawVertretung([one], "2024-11-25", "anna");
    expect(back.removed).toEqual([]);
    expect(back.changed[0].after.exceptions).toEqual([]);

    const two = setException(
      ben({
        covers: [
          ...ben().covers,
          { profileId: "kim", validFrom: null, validUntil: null },
        ],
      }),
      "2024-11-25",
      { coverOverride: true, profileIds: ["anna", "alex"] },
    );
    const rest = withdrawVertretung([two], "2024-11-25", "anna");
    expect(blockOn(rest.changed[0].after, "2024-11-25")?.profileIds).toEqual([
      "alex",
    ]);
    expect(withdrawVertretung([two], "2024-11-25", "nobody")).toEqual({
      changed: [],
      removed: [],
    });
  });
});
