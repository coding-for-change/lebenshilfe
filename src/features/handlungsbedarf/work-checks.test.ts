import { describe, expect, it } from "vitest";
import {
  findTwoAtOnce,
  findWorkOutsideSchedule,
  minutesOutside,
  sharedTime,
  type DirectWork,
} from "./work-checks";
import type { TimeSpan } from "./schemas";

// The minute arithmetic of two Handlungsbedarf items (decided 2026-12-21):
// an entry's time outside the child's Stundenplan, one minute already
// counting, and two Schulbegleiter with one child at the same time. The
// facade's use of it is tested in tests/db/handlungsbedarf.test.ts.

function span(startTime: string, endTime: string): TimeSpan {
  return { startTime, endTime };
}

const MORNING = span("08:00", "12:00");
const AFTERNOON = span("13:00", "15:00");

describe("minutesOutside", () => {
  it.each([
    ["the whole block", "08:00", "12:00"],
    ["part of the block", "09:00", "10:30"],
    ["the block's first minute", "08:00", "08:01"],
    ["the block's last minute", "11:59", "12:00"],
  ])("is 0 for an entry inside the plan: %s", (_, start, end) => {
    expect(minutesOutside(span(start, end), [MORNING])).toBe(0);
  });

  it("counts one minute before the block, and one after it", () => {
    expect(minutesOutside(span("07:59", "12:00"), [MORNING])).toBe(1);
    expect(minutesOutside(span("08:00", "12:01"), [MORNING])).toBe(1);
    expect(minutesOutside(span("07:59", "12:01"), [MORNING])).toBe(2);
  });

  it("counts a quarter hour before the plan as 15 minutes", () => {
    expect(minutesOutside(span("07:45", "10:00"), [MORNING])).toBe(15);
  });

  it("counts the break between two blocks as outside", () => {
    expect(minutesOutside(span("08:00", "15:00"), [MORNING, AFTERNOON])).toBe(
      60,
    );
    expect(minutesOutside(span("12:00", "13:00"), [MORNING, AFTERNOON])).toBe(
      60,
    );
    expect(minutesOutside(span("11:30", "13:30"), [AFTERNOON, MORNING])).toBe(
      60,
    );
  });

  it("counts a block that only touches the entry as no cover", () => {
    expect(minutesOutside(span("12:00", "13:00"), [MORNING])).toBe(60);
    expect(minutesOutside(span("07:00", "08:00"), [MORNING])).toBe(60);
  });

  it("counts the whole entry on a day without a plan", () => {
    expect(minutesOutside(span("08:00", "12:00"), [])).toBe(240);
  });

  it("counts overlapping blocks once", () => {
    const blocks = [span("08:00", "11:00"), span("10:00", "12:00")];
    expect(minutesOutside(span("08:00", "12:00"), blocks)).toBe(0);
    expect(minutesOutside(span("07:00", "13:00"), blocks)).toBe(120);
    expect(minutesOutside(span("08:00", "12:00"), [MORNING, MORNING])).toBe(0);
  });

  it("counts a block inside another block once, whichever comes first", () => {
    const inner = span("09:00", "10:00");
    expect(minutesOutside(span("08:00", "12:00"), [MORNING, inner])).toBe(0);
    expect(minutesOutside(span("07:00", "12:00"), [inner, MORNING])).toBe(60);
    expect(minutesOutside(span("07:00", "13:00"), [MORNING, inner])).toBe(120);
  });

  it("lets a block that is not a real span cover nothing", () => {
    expect(minutesOutside(MORNING, [span("12:00", "08:00")])).toBe(240);
    expect(minutesOutside(MORNING, [span("08:00", "25:00")])).toBe(240);
    expect(minutesOutside(MORNING, [span("08:00", "08:00")])).toBe(240);
  });

  describe("at midnight", () => {
    it("counts from 00:00 and up to 24:00, the end of the day", () => {
      expect(minutesOutside(span("00:00", "08:00"), [MORNING])).toBe(480);
      expect(minutesOutside(span("22:00", "24:00"), [])).toBe(120);
      expect(minutesOutside(span("00:00", "24:00"), [MORNING])).toBe(1200);
      expect(
        minutesOutside(span("22:00", "24:00"), [span("20:00", "24:00")]),
      ).toBe(0);
      expect(
        minutesOutside(span("00:00", "00:01"), [span("00:00", "06:00")]),
      ).toBe(0);
    });

    it("never runs an entry past midnight into the next day", () => {
      // An end before the start is not a night shift: such an entry lasts
      // no time (#399), as the export bills it.
      expect(minutesOutside(span("23:00", "00:00"), [])).toBe(0);
      expect(minutesOutside(span("22:00", "02:00"), [MORNING])).toBe(0);
    });
  });

  // Entries stored before #399 can hold them. The export bills them 0 h
  // (spanMinutes), so they have nothing outside the plan either.
  it.each([
    ["an end before the start", "12:00", "08:00"],
    ["an end equal to the start", "09:00", "09:00"],
    ["an hour that does not exist", "08:00", "25:00"],
    ["a minute that does not exist", "07:75", "09:00"],
    ["a time without its leading zero", "8:00", "12:00"],
    ["24:00 as a start", "24:00", "24:00"],
  ])("is 0 for an entry with %s", (_, start, end) => {
    expect(minutesOutside(span(start, end), [])).toBe(0);
    expect(minutesOutside(span(start, end), [MORNING])).toBe(0);
  });
});

describe("sharedTime", () => {
  it("is the time both lists cover", () => {
    expect(
      sharedTime([span("08:00", "10:00")], [span("09:00", "12:00")]),
    ).toEqual([span("09:00", "10:00")]);
    expect(sharedTime([MORNING], [span("09:15", "09:45")])).toEqual([
      span("09:15", "09:45"),
    ]);
  });

  it("is nothing for spans that only touch or are apart", () => {
    expect(
      sharedTime([span("08:00", "10:00")], [span("10:00", "12:00")]),
    ).toEqual([]);
    expect(sharedTime([MORNING], [AFTERNOON])).toEqual([]);
    expect(sharedTime([MORNING], [])).toEqual([]);
  });

  it("shares one minute", () => {
    expect(
      sharedTime([span("08:00", "10:01")], [span("10:00", "12:00")]),
    ).toEqual([span("10:00", "10:01")]);
  });

  it("joins shared time that touches, and keeps the rest apart, earliest first", () => {
    expect(
      sharedTime(
        [span("08:00", "10:00"), span("10:00", "12:00")],
        [span("09:00", "11:00")],
      ),
    ).toEqual([span("09:00", "11:00")]);
    expect(
      sharedTime([span("11:00", "12:00"), span("08:00", "09:00")], [MORNING]),
    ).toEqual([span("08:00", "09:00"), span("11:00", "12:00")]);
  });

  it("keeps the whole time when one span lies inside another", () => {
    expect(sharedTime([MORNING, span("09:00", "10:00")], [MORNING])).toEqual([
      MORNING,
    ]);
  });

  it("ignores spans that are not real ones", () => {
    expect(sharedTime([span("12:00", "08:00")], [MORNING])).toEqual([]);
    expect(sharedTime([MORNING], [span("09:00", "25:00")])).toEqual([]);
  });
});

/** Direct work on Monday 2 November 2026, for child c1 by default. */
function entry(
  id: string,
  startTime: string | null,
  endTime: string | null,
  data: Partial<DirectWork> = {},
): DirectWork {
  return {
    id,
    childId: "c1",
    userId: "u1",
    date: "2026-11-02",
    startTime,
    endTime,
    ...data,
  };
}

describe("findWorkOutsideSchedule", () => {
  const blocks = new Map<string, TimeSpan[]>([
    ["c1|2026-11-02", [AFTERNOON, MORNING]],
  ]);
  const blocksOf = (childId: string, date: string) =>
    blocks.get(`${childId}|${date}`) ?? [];
  const noHolidays = () => [];

  it("gives each entry with time outside its own result, with the day's plan sorted", () => {
    const work = [
      entry("inside", "08:00", "12:00"),
      entry("early", "07:45", "10:00"),
      entry("break", "08:00", "15:00", { userId: "u2" }),
    ];

    expect(findWorkOutsideSchedule(work, blocksOf, noHolidays)).toEqual([
      {
        entry: work[1],
        plan: { kind: "blocks", blocks: [MORNING, AFTERNOON] },
        minutesOutside: 15,
      },
      {
        entry: work[2],
        plan: { kind: "blocks", blocks: [MORNING, AFTERNOON] },
        minutesOutside: 60,
      },
    ]);
  });

  it("shows a block entered twice once, and a block that is not a real span as stored", () => {
    const work = [entry("early", "07:00", "12:00")];
    const odd = [MORNING, span("12:00", "08:00"), MORNING];

    expect(findWorkOutsideSchedule(work, () => odd, noHolidays)).toEqual([
      {
        entry: work[0],
        plan: { kind: "blocks", blocks: [MORNING, span("12:00", "08:00")] },
        minutesOutside: 60,
      },
    ]);
  });

  it("counts a day without a block in full", () => {
    const work = [entry("tuesday", "08:00", "12:00", { date: "2026-11-03" })];

    expect(findWorkOutsideSchedule(work, blocksOf, noHolidays)).toEqual([
      { entry: work[0], plan: { kind: "none" }, minutesOutside: 240 },
    ]);
  });

  it("counts a holiday of the child's school in full, naming the holiday that starts last", () => {
    const holidays = [
      { name: "Herbstferien", startDate: "2026-10-26", endDate: "2026-11-06" },
      { name: "Brückentag", startDate: "2026-11-02", endDate: "2026-11-02" },
    ];
    const work = [
      entry("in plan", "08:00", "12:00"),
      entry("other child", "08:00", "12:00", { childId: "c2" }),
    ];

    expect(
      findWorkOutsideSchedule(work, blocksOf, (childId) =>
        childId === "c1" ? holidays : [],
      ),
    ).toEqual([
      {
        entry: work[0],
        plan: { kind: "holiday", name: "Brückentag" },
        minutesOutside: 240,
      },
      { entry: work[1], plan: { kind: "none" }, minutesOutside: 240 },
    ]);
  });

  it("names a holiday without a name as null, both of its ends included", () => {
    const holidays = [
      { name: null, startDate: "2026-11-02", endDate: "2026-11-04" },
    ];
    const work = [
      entry("first", "08:00", "09:00"),
      entry("last", "08:00", "09:00", { date: "2026-11-04" }),
      entry("after", "08:00", "09:00", { date: "2026-11-05" }),
    ];

    expect(
      findWorkOutsideSchedule(work, blocksOf, () => holidays).map((o) => [
        o.entry.id,
        o.plan,
      ]),
    ).toEqual([
      ["first", { kind: "holiday", name: null }],
      ["last", { kind: "holiday", name: null }],
      ["after", { kind: "none" }],
    ]);
  });

  it("leaves out entries without times or without a real span, also on a holiday", () => {
    const work = [
      entry("no times", null, null),
      entry("no end", "08:00", null),
      entry("no start", null, "12:00"),
      entry("backwards", "12:00", "07:00"),
      entry("no such hour", "07:00", "25:00"),
    ];
    const holiday = [
      { name: "Ferien", startDate: "2026-11-02", endDate: "2026-11-02" },
    ];

    expect(findWorkOutsideSchedule(work, blocksOf, noHolidays)).toEqual([]);
    expect(findWorkOutsideSchedule(work, blocksOf, () => holiday)).toEqual([]);
  });
});

describe("findTwoAtOnce", () => {
  it("pairs two Schulbegleiter whose work for the child overlaps, with all the time they shared", () => {
    const work = [
      entry("a1", "08:00", "10:00", { userId: "u2" }),
      entry("a2", "11:00", "12:00", { userId: "u2" }),
      entry("b", "09:00", "12:00", { userId: "u1" }),
    ];

    expect(findTwoAtOnce(work)).toEqual([
      {
        childId: "c1",
        date: "2026-11-02",
        userIds: ["u1", "u2"],
        sharedTime: [span("09:00", "10:00"), span("11:00", "12:00")],
      },
    ]);
  });

  it("leaves out touching entries, and one Schulbegleiter's own overlapping entries", () => {
    expect(
      findTwoAtOnce([
        entry("a", "08:00", "10:00", { userId: "u1" }),
        entry("b", "10:00", "12:00", { userId: "u2" }),
        entry("c", "08:00", "10:00", { userId: "u1" }),
        entry("d", "09:00", "10:00", { userId: "u1" }),
      ]),
    ).toEqual([]);
  });

  it("leaves out overlaps with another child or on another day", () => {
    expect(
      findTwoAtOnce([
        entry("a", "08:00", "12:00", { userId: "u1" }),
        entry("b", "08:00", "12:00", { userId: "u2", childId: "c2" }),
        entry("c", "08:00", "12:00", { userId: "u3", date: "2026-11-03" }),
      ]),
    ).toEqual([]);
  });

  it("leaves out entries without a real span", () => {
    expect(
      findTwoAtOnce([
        entry("a", "08:00", "12:00", { userId: "u1" }),
        entry("b", null, null, { userId: "u2" }),
        entry("c", "12:00", "08:00", { userId: "u3" }),
      ]),
    ).toEqual([]);
  });

  it("lists every pair of three Schulbegleiter at once", () => {
    const pairs = findTwoAtOnce([
      entry("a", "08:00", "12:00", { userId: "u3" }),
      entry("b", "09:00", "11:00", { userId: "u1" }),
      entry("c", "10:00", "13:00", { userId: "u2" }),
    ]);

    expect(pairs.map((p) => [p.userIds, p.sharedTime])).toEqual([
      [["u1", "u2"], [span("10:00", "11:00")]],
      [["u1", "u3"], [span("09:00", "11:00")]],
      [["u2", "u3"], [span("10:00", "12:00")]],
    ]);
  });
});
