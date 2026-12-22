import { describe, expect, it } from "vitest";
import {
  coverDay,
  effectiveSpans,
  fitToSchedule,
  groupVertretungen,
  isWholeDay,
  resolveAssignmentRange,
  resolveAssignmentsOn,
  vertretungSpans,
  WHOLE_DAY,
  type AssignmentSource,
} from "./assignments";

// Zuweisungen per (child, Schulbegleiter) with weekly versions and per-date
// changes, and who covers a child on a date.

const span = (start: string, end: string) => ({ start, end });
const block = (weekday: number, startTime: string, endTime: string) => ({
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
    {
      id: "v1",
      validFrom: "2000-01-01",
      blocks: [block(0, "08:00", "12:00")],
    },
    {
      id: "v2",
      validFrom: NEXT_MONDAY,
      blocks: [block(0, "09:00", "11:00"), block(1, "00:00", "23:59")],
    },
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
  versions: [
    {
      id: "v3",
      validFrom: "2000-01-01",
      blocks: [block(0, "11:00", "14:00")],
    },
  ],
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
      versions: [...ben.versions, { id: "v4", validFrom: TUESDAY, blocks: [] }],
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
      "2026-11-24 00:00-23:59",
    ]);
  });
});

describe("effectiveSpans", () => {
  const schedule = { blocks: [span("08:00", "10:00"), span("10:30", "13:00")] };

  it("is the windows within the Stundenplan of the date", () => {
    expect(effectiveSpans([span("09:00", "12:00")], schedule)).toEqual([
      span("09:00", "10:00"),
      span("10:30", "12:00"),
    ]);
  });

  it("is the whole Stundenplan for the whole-day window", () => {
    expect(isWholeDay(WHOLE_DAY)).toBe(true);
    expect(isWholeDay(span("00:00", "23:00"))).toBe(false);
    expect(effectiveSpans([WHOLE_DAY], schedule)).toEqual(schedule.blocks);
  });

  it("is nothing on a day without school", () => {
    expect(effectiveSpans([span("08:00", "12:00")], { blocks: [] })).toEqual(
      [],
    );
  });

  it("is the windows themselves only without any Stundenplan, never the whole day", () => {
    expect(
      effectiveSpans([span("08:00", "10:00"), span("09:00", "11:00")], null),
    ).toEqual([span("08:00", "11:00")]);
    expect(effectiveSpans([WHOLE_DAY], null)).toEqual([]);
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
          WHOLE_DAY,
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
      fitToSchedule([span("08:00", "12:00"), WHOLE_DAY], { blocks: [] }),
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

describe("vertretungSpans", () => {
  const schedule = { blocks: [span("08:00", "10:00"), span("10:30", "13:00")] };

  it("is the replaced Schulbegleiter's windows within the Stundenplan", () => {
    expect(vertretungSpans([span("09:00", "11:00")], schedule)).toEqual([
      span("09:00", "10:00"),
      span("10:30", "11:00"),
    ]);
    expect(vertretungSpans([WHOLE_DAY], schedule)).toEqual(schedule.blocks);
  });

  it("is nothing on a day without school or with school outside the windows", () => {
    expect(vertretungSpans([WHOLE_DAY], { blocks: [] })).toEqual([]);
    expect(vertretungSpans([span("14:00", "15:00")], schedule)).toEqual([]);
  });

  it("is the windows themselves without any Stundenplan, the whole day included", () => {
    expect(vertretungSpans([WHOLE_DAY], null)).toEqual([WHOLE_DAY]);
    expect(
      vertretungSpans([span("08:00", "10:00"), span("09:00", "11:00")], null),
    ).toEqual([span("08:00", "11:00")]);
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

  it("puts the substitute into the time of the one they replace", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [
        {
          replacedProfileId: "anna",
          substituteProfileId: "carl",
          spans: [span("08:00", "11:00")],
        },
      ],
      sickProfileIds: new Set(["anna"]),
    });
    expect(summary(d)).toEqual([
      "anna assigned 08:00-11:00 replaced sick",
      "ben assigned 10:00-13:00",
      "carl substitute 08:00-11:00",
    ]);
    expect(d.coverers[2].replacedProfileId).toBe("anna");
    expect(d.covered).toEqual([span("08:00", "13:00")]);
  });

  it("lets a Vertretung of older data replace everyone", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [
        {
          replacedProfileId: null,
          substituteProfileId: "carl",
          spans: [WHOLE_DAY],
        },
      ],
      sickProfileIds: none,
    });
    expect(summary(d)).toEqual([
      "anna assigned 08:00-11:00 replaced",
      "ben assigned 10:00-13:00 replaced",
      "carl substitute 08:00-13:00",
    ]);
    expect(d.covered).toEqual([span("08:00", "13:00")]);
  });

  it("leaves the time of a sick substitute open", () => {
    const d = coverDay({
      schedule,
      slots,
      vertretungen: [
        {
          replacedProfileId: "anna",
          substituteProfileId: "carl",
          spans: [span("08:00", "11:00")],
        },
      ],
      sickProfileIds: new Set(["carl"]),
    });
    expect(d.covered).toEqual([span("10:00", "13:00")]);
    expect(d.open).toEqual([span("08:00", "10:00")]);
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
      slots: [{ profileId: "anna", ...WHOLE_DAY }],
      vertretungen: [],
      sickProfileIds: none,
    });
    expect(d.covered).toEqual([]);
    expect(d.open).toEqual([]);
  });
});

describe("groupVertretungen", () => {
  it("groups the rows of a date per replaced Schulbegleiter and substitute", () => {
    const row = (
      replacedProfileId: string | null,
      substituteProfileId: string,
      startTime: string,
      endTime: string,
    ) => ({ replacedProfileId, substituteProfileId, startTime, endTime });

    expect(
      groupVertretungen([
        row("anna", "carl", "08:00", "10:00"),
        row("ben", "carl", "11:00", "13:00"),
        row("anna", "carl", "10:30", "11:00"),
        row(null, "dora", "00:00", "23:59"),
      ]),
    ).toEqual([
      {
        replacedProfileId: "anna",
        substituteProfileId: "carl",
        spans: [span("08:00", "10:00"), span("10:30", "11:00")],
      },
      {
        replacedProfileId: "ben",
        substituteProfileId: "carl",
        spans: [span("11:00", "13:00")],
      },
      {
        replacedProfileId: null,
        substituteProfileId: "dora",
        spans: [WHOLE_DAY],
      },
    ]);
  });
});
