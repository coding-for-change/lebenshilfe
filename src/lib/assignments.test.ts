import { describe, expect, it } from "vitest";
import {
  addBackToDay,
  addBackToSchedule,
  coverDay,
  coverageOn,
  effectiveTime,
  fitToSchedule,
  partlyOutside,
  resolveAssignmentRange,
  resolveAssignmentsOn,
  scheduleCovering,
  splitByBlocks,
  timeBeyond,
  weeklyTimeLeftOut,
  windowsOverlap,
  windowsWithout,
  type AssignmentSource,
  type CoverVertretung,
} from "./assignments";
import { weekVersions } from "../../tests/plan-versions";

// Zuweisungen per (child, Schulbegleiter) with weekly versions and per-date
// changes, and who covers a child on a date.

const span = (start: string, end: string) => ({ start, end });
/** "Ganzer Tag": no times. */
const WHOLE = { start: null, end: null };
const block = (
  weekday: number,
  startTime: string | null,
  endTime: string | null,
) => ({
  id: `${weekday}-${startTime}`,
  weekday,
  startTime,
  endTime,
});

// Monday 16 November 2026 and the days after it.
const MONDAY = "2026-11-16";
const TUESDAY = "2026-11-17";
const NEXT_MONDAY = "2026-11-23";

/**
 * Anna with Lena: Mondays 08–12 since 2000; from 23 November Mondays 09–11
 * and Tuesdays the whole Stundenplan. On Tuesday 17 November only 10–11.
 */
const anna: AssignmentSource = {
  childId: "lena",
  profileId: "anna",
  versions: [
    ...weekVersions("v1", "2000-01-01", [block(0, "08:00", "12:00")]),
    ...weekVersions("v2", NEXT_MONDAY, [
      block(0, "09:00", "11:00"),
      block(1, null, null),
    ]),
  ],
  days: [
    {
      date: TUESDAY,
      blocks: [{ id: "d1", startTime: "10:00", endTime: "11:00" }],
    },
  ],
};

/** Ben with Lena: Mondays 11–14; not there on 23 November. */
const ben: AssignmentSource = {
  childId: "lena",
  profileId: "ben",
  versions: [...weekVersions("v3", "2000-01-01", [block(0, "11:00", "14:00")])],
  days: [{ date: NEXT_MONDAY, blocks: [] }],
};

const windows = (dateIso: string) =>
  resolveAssignmentsOn([anna, ben], dateIso).map(
    (s) => `${s.profileId} ${s.start}-${s.end} ${s.source}`,
  );

describe("resolveAssignmentsOn", () => {
  it("takes each Schulbegleiter's weekly version in effect on the date", () => {
    expect(windows(MONDAY)).toEqual([
      "anna 08:00-12:00 plan",
      "ben 11:00-14:00 plan",
    ]);
  });

  it("lets a changed date replace only that Schulbegleiter's windows", () => {
    expect(windows(TUESDAY)).toEqual(["anna 10:00-11:00 day"]);
    // Ben's day off does not touch Anna's new version.
    expect(windows(NEXT_MONDAY)).toEqual(["anna 09:00-11:00 plan"]);
  });

  it("knows the child and Schulbegleiter of each window", () => {
    expect(resolveAssignmentsOn([anna], MONDAY)).toEqual([
      {
        childId: "lena",
        profileId: "anna",
        start: "08:00",
        end: "12:00",
        source: "plan",
      },
    ]);
  });

  it("has no windows after a version without blocks", () => {
    const ended: AssignmentSource = {
      ...ben,
      days: [],
      versions: [...ben.versions, ...weekVersions("v4", TUESDAY, [])],
    };
    expect(resolveAssignmentsOn([ended], MONDAY)).toHaveLength(1);
    expect(resolveAssignmentsOn([ended], NEXT_MONDAY)).toEqual([]);
  });

  it("has no windows before the first version", () => {
    const later: AssignmentSource = {
      ...ben,
      days: [],
      versions: [{ ...ben.versions[0], validFrom: NEXT_MONDAY }],
    };
    expect(resolveAssignmentsOn([later], MONDAY)).toEqual([]);
  });
});

describe("resolveAssignmentRange", () => {
  it("resolves every date of the range, both ends included", () => {
    expect(
      resolveAssignmentRange([anna], MONDAY, "2026-11-24").map(
        (s) => `${s.date} ${s.start}-${s.end}`,
      ),
    ).toEqual([
      "2026-11-16 08:00-12:00",
      "2026-11-17 10:00-11:00",
      "2026-11-23 09:00-11:00",
      "2026-11-24 null-null",
    ]);
  });
});

describe("effectiveTime", () => {
  const schedule = { blocks: [span("08:00", "10:00"), span("10:30", "13:00")] };

  it("is the windows within the Stundenplan of the date", () => {
    expect(effectiveTime([span("09:00", "12:00")], schedule)).toEqual({
      spans: [span("09:00", "10:00"), span("10:30", "12:00")],
      unknown: false,
    });
  });

  it("is the whole Stundenplan for a window without times", () => {
    expect(effectiveTime([WHOLE], schedule)).toEqual({
      spans: schedule.blocks,
      unknown: false,
    });
  });

  it("is nothing on a day without school", () => {
    for (const window of [span("08:00", "12:00"), WHOLE]) {
      expect(effectiveTime([window], { blocks: [] })).toEqual({
        spans: [],
        unknown: false,
      });
    }
  });

  it("is the windows themselves without any Stundenplan, and unknown for one without times", () => {
    expect(
      effectiveTime([span("08:00", "10:00"), span("09:00", "11:00")], null),
    ).toEqual({ spans: [span("08:00", "11:00")], unknown: false });
    expect(effectiveTime([WHOLE], null)).toEqual({ spans: [], unknown: true });
  });
});

describe("splitByBlocks", () => {
  it("keeps two blocks that touch apart, and leaves time alone without a Stundenplan", () => {
    const blocks = [span("10:00", "12:00"), span("08:00", "10:00")];
    expect(splitByBlocks([span("08:00", "11:00")], { blocks })).toEqual([
      span("08:00", "10:00"),
      span("10:00", "11:00"),
    ]);
    expect(splitByBlocks([span("08:00", "11:00")], null)).toEqual([
      span("08:00", "11:00"),
    ]);
  });
});

describe("windowsOverlap", () => {
  it("counts a window without times as the whole day, and touching times as apart", () => {
    expect(windowsOverlap(WHOLE, span("08:00", "10:00"))).toBe(true);
    expect(windowsOverlap(span("08:00", "10:00"), WHOLE)).toBe(true);
    expect(windowsOverlap(span("08:00", "10:00"), span("09:00", "11:00"))).toBe(
      true,
    );
    expect(windowsOverlap(span("08:00", "10:00"), span("10:00", "12:00"))).toBe(
      false,
    );
  });
});

describe("fitToSchedule", () => {
  const schedule = { blocks: [span("08:00", "10:00"), span("10:30", "13:00")] };

  it("names windows outside the Stundenplan and those reaching beyond it", () => {
    expect(
      fitToSchedule(
        [
          span("08:00", "10:00"),
          span("09:00", "11:00"),
          span("14:00", "15:00"),
          WHOLE,
        ],
        schedule,
      ),
    ).toEqual({
      outside: [span("14:00", "15:00")],
      trimmed: [span("09:00", "11:00")],
      effective: schedule.blocks,
    });
  });

  it("counts a window over a break as reaching beyond the Stundenplan", () => {
    expect(fitToSchedule([span("09:00", "11:00")], schedule).trimmed).toEqual([
      span("09:00", "11:00"),
    ]);
  });

  it("finds every window outside on a day without school, except the whole day", () => {
    expect(
      fitToSchedule([span("08:00", "12:00"), WHOLE], { blocks: [] }),
    ).toEqual({
      outside: [span("08:00", "12:00")],
      trimmed: [],
      effective: [],
    });
  });

  it("checks nothing without any Stundenplan", () => {
    expect(fitToSchedule([span("14:00", "15:00")], null)).toEqual({
      outside: [],
      trimmed: [],
      effective: [span("14:00", "15:00")],
    });
  });
});

// Review of the calendar feedback: a Stundenplan shortened later cut a
// Zuweisung without a mark (decided by the developer 2026-12-24: mark it).
describe("partlyOutside", () => {
  const blocks = [span("08:00", "10:00"), span("10:30", "13:00")];

  it("names the windows reaching beyond the Stundenplan, with their time outside", () => {
    expect(
      partlyOutside(
        [
          span("08:00", "10:00"),
          span("12:00", "14:00"),
          span("07:30", "11:00"),
          span("14:00", "15:00"),
          WHOLE,
        ],
        blocks,
      ),
    ).toEqual([
      { window: span("12:00", "14:00"), outside: [span("13:00", "14:00")] },
      {
        window: span("07:30", "11:00"),
        outside: [span("07:30", "08:00"), span("10:00", "10:30")],
      },
    ]);
  });

  it("names none on a day without school: those windows lie outside in full", () => {
    expect(partlyOutside([span("08:00", "12:00")], [])).toEqual([]);
  });
});

describe("timeBeyond", () => {
  const blocks = [span("08:00", "10:00"), span("10:30", "13:00")];

  it("names the time outside the blocks: before, after and in a break", () => {
    expect(
      timeBeyond(
        [
          span("07:30", "09:00"),
          span("09:30", "11:00"),
          span("12:00", "14:00"),
        ],
        blocks,
      ),
    ).toEqual([
      span("07:30", "08:00"),
      span("10:00", "10:30"),
      span("13:00", "14:00"),
    ]);
  });

  it("names none for windows inside, and none for the whole day", () => {
    expect(timeBeyond([span("08:00", "10:00"), WHOLE], blocks)).toEqual([]);
  });

  it("names all of a window on a day without school", () => {
    expect(timeBeyond([span("08:00", "12:00")], [])).toEqual([
      span("08:00", "12:00"),
    ]);
  });
});

describe("scheduleCovering", () => {
  it("extends the block that ends where the window goes on", () => {
    expect(
      scheduleCovering([span("08:00", "13:00")], [span("09:00", "14:00")]),
    ).toEqual([span("08:00", "14:00")]);
  });

  it("extends the block that starts where the window ends", () => {
    expect(
      scheduleCovering([span("08:00", "13:00")], [span("07:00", "09:00")]),
    ).toEqual([span("07:00", "13:00")]);
  });

  it("fills a break, keeping two blocks that touch", () => {
    expect(
      scheduleCovering(
        [span("08:00", "10:00"), span("10:30", "13:00")],
        [span("09:00", "11:00")],
      ),
    ).toEqual([span("08:00", "10:30"), span("10:30", "13:00")]);
  });

  it("adds a block for time apart from every block, and on a day without school", () => {
    expect(
      scheduleCovering([span("08:00", "12:00")], [span("14:00", "15:00")]),
    ).toEqual([span("08:00", "12:00"), span("14:00", "15:00")]);
    expect(scheduleCovering([], [span("08:00", "12:00")])).toEqual([
      span("08:00", "12:00"),
    ]);
  });

  it("keeps the blocks as they are for windows inside, and for the whole day", () => {
    const blocks = [span("08:00", "10:00"), span("10:00", "12:00")];
    expect(scheduleCovering(blocks, [span("09:00", "11:00"), WHOLE])).toEqual(
      blocks,
    );
  });
});

// Decided 2026-12-24: where a day differs from the weekly plan, the weekly
// one shows as a ghost, and "Wieder hinzufügen" adds back only its time.
describe("weeklyTimeLeftOut", () => {
  const schedule = { blocks: [span("08:00", "14:00")] };

  it("is the weekly time the day's own change leaves out, within the Stundenplan", () => {
    expect(
      weeklyTimeLeftOut(
        [span("08:00", "12:00")],
        [span("08:00", "10:00"), span("13:00", "14:00")],
        schedule,
      ),
    ).toEqual([span("10:00", "12:00")]);
    // Taken off the day entirely.
    expect(weeklyTimeLeftOut([WHOLE], [], schedule)).toEqual([
      span("08:00", "14:00"),
    ]);
    // Only time within the Stundenplan.
    expect(
      weeklyTimeLeftOut([span("07:00", "15:00")], [], {
        blocks: [span("08:00", "12:00")],
      }),
    ).toEqual([span("08:00", "12:00")]);
  });

  it("is nothing when the day is not changed, and the windows themselves without a Stundenplan", () => {
    expect(weeklyTimeLeftOut([span("08:00", "12:00")], null, schedule)).toEqual(
      [],
    );
    expect(
      weeklyTimeLeftOut(
        [span("08:00", "12:00")],
        [span("08:00", "09:00")],
        null,
      ),
    ).toEqual([span("09:00", "12:00")]);
  });
});

describe("addBackToDay", () => {
  const schedule = { blocks: [span("08:00", "14:00")] };

  it("adds back only the ghost's time, and keeps the rest of the day", () => {
    // Weekly 08–12; that day 08–10 and 13–14: the ghost 10–12 comes back,
    // 13–14 stays.
    expect(
      addBackToDay(
        [span("08:00", "10:00"), span("13:00", "14:00")],
        [span("08:00", "12:00")],
        span("10:00", "12:00"),
        schedule,
      ),
    ).toEqual([span("08:00", "12:00"), span("13:00", "14:00")]);
  });

  it("is null once the day has the weekly time again: its own change can go", () => {
    expect(
      addBackToDay(
        [span("08:00", "10:00")],
        [span("08:00", "12:00")],
        span("10:00", "12:00"),
        schedule,
      ),
    ).toBeNull();
    // "Ganzer Tag" weekly: the same time as the whole Stundenplan.
    expect(
      addBackToDay(
        [span("08:00", "11:00")],
        [WHOLE],
        span("11:00", "14:00"),
        schedule,
      ),
    ).toBeNull();
    expect(
      addBackToDay([], [span("09:00", "11:00")], span("09:00", "11:00"), null),
    ).toBeNull();
  });
});

describe("windowsWithout", () => {
  const schedule = { blocks: [span("08:00", "12:00"), span("13:00", "15:00")] };

  it("shortens a window by the time taken over, at either end or in the middle", () => {
    expect(
      windowsWithout(
        [span("08:00", "12:00")],
        span("08:00", "10:00"),
        schedule,
      ),
    ).toEqual([span("10:00", "12:00")]);
    expect(
      windowsWithout(
        [span("08:00", "12:00")],
        span("10:00", "12:00"),
        schedule,
      ),
    ).toEqual([span("08:00", "10:00")]);
    expect(
      windowsWithout(
        [span("08:00", "12:00")],
        span("09:00", "10:00"),
        schedule,
      ),
    ).toEqual([span("08:00", "09:00"), span("10:00", "12:00")]);
  });

  it("removes a window the time covers, and keeps the others", () => {
    expect(
      windowsWithout(
        [span("13:00", "15:00"), span("08:00", "10:00")],
        span("08:00", "10:00"),
        schedule,
      ),
    ).toEqual([span("13:00", "15:00")]);
  });

  it("cuts a window without times out of the whole Stundenplan", () => {
    expect(windowsWithout([WHOLE], span("08:00", "10:00"), schedule)).toEqual([
      span("10:00", "12:00"),
      span("13:00", "15:00"),
    ]);
  });

  it("keeps a window without times when no Stundenplan says when", () => {
    expect(windowsWithout([WHOLE], span("08:00", "10:00"), null)).toEqual([
      WHOLE,
    ]);
  });

  it("takes everything for a time without times (the whole day)", () => {
    expect(windowsWithout([span("08:00", "12:00")], WHOLE, schedule)).toEqual(
      [],
    );
  });
});

describe("addBackToSchedule", () => {
  it("adds back only the missing time, joined to a block it touches, and keeps the rest of the day", () => {
    // Weekly 08–12 and 13–15; that day 07:30–12:00 (extended for a
    // Zuweisung) without the afternoon.
    expect(
      addBackToSchedule(
        [span("07:30", "12:00")],
        [span("08:00", "12:00"), span("13:00", "15:00")],
        [span("13:00", "15:00")],
      ),
    ).toEqual([span("07:30", "12:00"), span("13:00", "15:00")]);
    expect(
      addBackToSchedule(
        [span("08:00", "10:00"), span("13:00", "15:00")],
        [span("08:00", "12:00"), span("13:00", "15:00")],
        [span("10:00", "11:00")],
      ),
    ).toEqual([span("08:00", "11:00"), span("13:00", "15:00")]);
  });

  it("is null once the day has the weekly time again: its own Stundenplan can go", () => {
    expect(
      addBackToSchedule(
        [span("08:00", "11:00")],
        [span("08:00", "12:00")],
        [span("11:00", "12:00")],
      ),
    ).toBeNull();
  });
});

describe("coverDay", () => {
  const schedule = { blocks: [span("08:00", "13:00")] };
  const slots = [
    { profileId: "anna", ...span("08:00", "11:00") },
    { profileId: "ben", ...span("10:00", "13:00") },
  ];
  const none = new Set<string>();

  const summary = (d: ReturnType<typeof coverDay>) =>
    d.coverers.map(
      (c) =>
        `${c.profileId} ${c.role} ${c.spans.map((s) => `${s.start}-${s.end}`).join(",")}` +
        `${c.replaced ? " replaced" : ""}${c.sick ? " sick" : ""}`,
    );

  it("covers the time of every assigned Schulbegleiter, overlaps allowed", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [],
      sickProfileIds: none,
    });
    expect(summary(d)).toEqual([
      "anna assigned 08:00-11:00",
      "ben assigned 10:00-13:00",
    ]);
    expect(d.covered).toEqual([span("08:00", "13:00")]);
    expect(d.open).toEqual([]);
  });

  it("joins the windows of one Schulbegleiter", () => {
    const d = coverDay({
      schedule,
      slots: [
        { profileId: "anna", ...span("08:00", "09:00") },
        { profileId: "anna", ...span("12:00", "13:00") },
      ],
      vertretungen: [],
      sickProfileIds: none,
    });
    expect(summary(d)).toEqual(["anna assigned 08:00-09:00,12:00-13:00"]);
    expect(d.open).toEqual([span("09:00", "12:00")]);
  });

  it("leaves the time of a sick Schulbegleiter open", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [],
      sickProfileIds: new Set(["anna"]),
    });
    expect(summary(d)).toEqual([
      "anna assigned 08:00-11:00 sick",
      "ben assigned 10:00-13:00",
    ]);
    expect(d.open).toEqual([span("08:00", "10:00")]);
  });

  /** Carl for Anna: for all of her time, or for a part. */
  const forAnna = (
    window: { start: string | null; end: string | null } = WHOLE,
    substituteProfileId = "carl",
  ): CoverVertretung => ({
    id: `v-${substituteProfileId}`,
    replacedProfileId: "anna",
    substituteProfileId,
    ...window,
  });

  it("puts the substitute into the time of the one they replace", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [forAnna()],
      sickProfileIds: new Set(["anna"]),
    });
    expect(summary(d)).toEqual([
      "anna assigned  replaced sick",
      "ben assigned 10:00-13:00",
      "carl substitute 08:00-11:00",
    ]);
    expect(d.coverers[0].takenOver).toEqual([span("08:00", "11:00")]);
    expect(d.coverers[2].vertretung?.replacedProfileId).toBe("anna");
    expect(d.covered).toEqual([span("08:00", "13:00")]);
  });

  it("leaves the replaced one what a Vertretung with times does not take", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [forAnna(span("08:00", "09:30"))],
    });
    expect(summary(d)).toEqual([
      "anna assigned 09:30-11:00",
      "ben assigned 10:00-13:00",
      "carl substitute 08:00-09:30",
    ]);
    expect(d.open).toEqual([]);
  });

  it("lets two substitutes share a day", () => {
    const d = coverDay({
      schedule: { blocks: [span("08:00", "12:00")] },
      slots: [{ profileId: "anna", ...WHOLE }],
      vertretungen: [
        forAnna(span("08:00", "10:00"), "clara"),
        forAnna(span("10:00", "12:00"), "dan"),
      ],
    });
    expect(summary(d)).toEqual([
      "anna assigned  replaced",
      "clara substitute 08:00-10:00",
      "dan substitute 10:00-12:00",
    ]);
    expect(d.covered).toEqual([span("08:00", "12:00")]);
  });

  it("follows a changed Stundenplan, and is empty once it meets none of the replaced time", () => {
    const on = (start: string, end: string, v: CoverVertretung) =>
      coverDay({
        schedule: { blocks: [span(start, end)] },
        slots,
        vertretungen: [v],
      }).coverers[2];
    expect(on("09:00", "10:00", forAnna())).toMatchObject({
      spans: [span("09:00", "10:00")],
      empty: false,
    });
    // School only in the afternoon: Anna has no time, so neither has Carl.
    expect(on("12:00", "14:00", forAnna())).toMatchObject({
      spans: [],
      empty: true,
    });
    expect(on("09:30", "13:00", forAnna(span("08:00", "09:30")))).toMatchObject(
      { spans: [], empty: true },
    );
  });

  it("gives a Vertretung left with nothing to cover no time, even with its own times in the Stundenplan", () => {
    // Anna's day was changed to 10–12; Carl's Vertretung 08–10 is left over.
    const d = coverDay({
      schedule: { blocks: [span("08:00", "12:00")] },
      slots: [{ profileId: "anna", ...span("10:00", "12:00") }],
      vertretungen: [forAnna(span("08:00", "10:00"))],
    });

    expect(d.coverers[1]).toMatchObject({
      profileId: "carl",
      spans: [],
      empty: true,
    });
    expect(d.covered).toEqual([span("10:00", "12:00")]);
    expect(d.open).toEqual([span("08:00", "10:00")]);
  });

  it("has no known time for a substitute when the replaced one has none", () => {
    const d = coverDay({
      schedule: null,
      slots: [{ profileId: "anna", ...WHOLE }],
      vertretungen: [forAnna()],
    });
    expect(
      d.coverers.map((c) => [c.profileId, c.replaced, c.timeUnknown, c.empty]),
    ).toEqual([
      ["anna", true, false, false],
      ["carl", false, true, false],
    ]);
  });

  it("leaves the time of a sick substitute open", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [forAnna()],
      sickProfileIds: new Set(["carl"]),
    });
    expect(d.covered).toEqual([span("10:00", "13:00")]);
    expect(d.open).toEqual([span("08:00", "10:00")]);
  });

  it("counts a reported Vertretung as cover for its own times", () => {
    const d = coverDay({
      schedule,
      slots: [],
      vertretungen: [],
      reported: [span("08:00", "10:00")],
    });
    expect(d.open).toEqual([span("10:00", "13:00")]);
  });

  it("covers nothing on a day without school", () => {
    const d = coverDay({
      schedule: { blocks: [] },
      slots,
      vertretungen: [],
      sickProfileIds: none,
    });
    expect(d.covered).toEqual([]);
    expect(d.open).toEqual([]);
  });

  it("has no open time without a Stundenplan", () => {
    const d = coverDay({
      schedule: null,
      slots: [{ profileId: "anna", ...WHOLE }],
      vertretungen: [],
      sickProfileIds: none,
    });
    expect(d.covered).toEqual([]);
    expect(d.open).toEqual([]);
  });
});

describe("coverageOn", () => {
  it("resolves the date's Stundenplan, Zuweisungen and Vertretungen", () => {
    const plan = {
      schedule: {
        versions: weekVersions("s1", "2000-01-01", [
          { id: "b", weekday: 0, startTime: "08:00", endTime: "13:00" },
        ]),
        days: [],
      },
      assignments: [anna, ben],
      vertretungen: [
        {
          id: "v",
          date: MONDAY,
          replacedProfileId: "anna",
          substituteProfileId: "carl",
          ...WHOLE,
        },
      ],
    };
    const people = (date: string) =>
      coverageOn(plan, date).coverers.map((c) => c.profileId);

    expect(people(MONDAY)).toEqual(["anna", "ben", "carl"]);
    expect(coverageOn(plan, MONDAY)).toMatchObject({
      schedule: { blocks: [span("08:00", "13:00")] },
      covered: [span("08:00", "13:00")],
    });
    // The Vertretung is for its own date only.
    expect(people(NEXT_MONDAY)).toEqual(["anna"]);
    // Before the first version there is no Stundenplan at all.
    expect(coverageOn(plan, "1999-12-27").schedule).toBeNull();
  });
});
