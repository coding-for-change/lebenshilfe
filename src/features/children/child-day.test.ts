import { describe, expect, it } from "vitest";
import { buildChildDay } from "./child-day";
import type {
  SerializedAssignment,
  SerializedVertretung,
  SerializedWorkEvent,
} from "./serialize";

// The day model of the child calendar: each Stundenplan block filled by
// Zuweisung and entries, recorded time outside the Stundenplan as boxes of
// its own, and why a day has nothing planned.

const PAST = 24 * 60;
const DATE = "2026-11-16"; // a Monday

// Anna's Zuweisung window of the date (see assignmentsOn).
const anna: SerializedAssignment = {
  id: "a-anna",
  profileId: "p-anna",
  userId: "u-anna",
  userName: "Anna",
  weekday: 0,
  startTime: null,
  endTime: null,
  source: "plan",
};

const benVertretung: SerializedVertretung = {
  id: "v-ben",
  substituteProfileId: "p-ben",
  substituteUserId: "u-ben",
  substituteUserName: "Ben",
  replacedProfileId: "p-anna",
  replacedUserName: "Anna",
  date: DATE,
  startTime: null,
  endTime: null,
};

function entry(
  startTime: string | null,
  endTime: string | null,
  overrides: Partial<SerializedWorkEvent> = {},
): SerializedWorkEvent {
  return {
    id: `e-${startTime}`,
    date: DATE,
    startTime,
    endTime,
    userId: "u-anna",
    kind: "work",
    reported: false,
    userName: "Anna",
    signed: true,
    note: null,
    ...overrides,
  };
}

function day(overrides: Partial<Parameters<typeof buildChildDay>[0]> = {}) {
  return buildChildDay({
    blocks: [{ id: "b1", startTime: "08:00", endTime: "12:00" }],
    assignments: [anna],
    vertretungen: [],
    entries: [],
    sickUserIds: new Set(),
    absent: false,
    holiday: false,
    pastUntil: PAST,
    ...overrides,
  });
}

const fills = (d: ReturnType<typeof day>) =>
  d.planBoxes.flatMap((p) =>
    p.fills.map((f) => `${f.kind} ${f.start}-${f.end}`),
  );

type Box = ReturnType<typeof buildChildDay>["planBoxes"][number];

/** The sections with time someone else recorded (violet "−"), as text. */
const unrecorded = (box: Box) =>
  box.sections.flatMap((s) =>
    s.unrecorded
      ? [
          `${s.name}: ${s.unrecorded.spans.map((m) => `${m.start}-${m.end}`).join(", ")} by ${s.unrecorded.by.join(", ")}`,
        ]
      : [],
  );

/**
 * Whether a block shows a mark: someone's time another entry fills
 * (`unrecorded`, the violet "−" on their section), or the marks of its
 * fills, time without Zuweisung or a sick Schulbegleiter nobody stands in
 * for (decided by the developer 2026-12-24).
 */
const marked = (box: Box) =>
  unrecorded(box).length > 0 ||
  box.unassigned.length > 0 ||
  box.sickOpen.length > 0 ||
  box.fills.some((f) => f.kind === "planMissing" || f.kind === "entryOnly");

describe("buildChildDay", () => {
  it("fills a block with its Zuweisung and entries", () => {
    const d = day({ entries: [entry("08:00", "10:00")] });

    expect(d.planBoxes).toHaveLength(1);
    expect(d.planBoxes[0].coverers).toEqual([
      { name: "Anna", vertretung: false },
    ]);
    expect(fills(d)).toEqual([
      "planEntry 08:00-10:00",
      "planMissing 10:00-12:00",
    ]);
    expect(d.tint).toBeNull();
  });

  it("covers only the part of a block inside the Zuweisung windows", () => {
    const d = day({
      blocks: [{ id: "b1", startTime: "08:00", endTime: "13:00" }],
      assignments: [
        { ...anna, id: "a1", startTime: "08:00", endTime: "09:00" },
        { ...anna, id: "a2", startTime: "11:00", endTime: "12:00" },
      ],
      pastUntil: 0,
    });

    // Anna is named once, however many windows she has in the block.
    expect(d.planBoxes[0].coverers).toEqual([
      { name: "Anna", vertretung: false },
    ]);
    expect(fills(d)).toEqual([
      "planAssigned 08:00-09:00",
      "planUnassigned 09:00-11:00",
      "planAssigned 11:00-12:00",
      "planUnassigned 12:00-13:00",
    ]);
  });

  it("counts only the assigned part as missing once the time is over", () => {
    const d = day({
      assignments: [{ ...anna, startTime: "10:00", endTime: "12:00" }],
    });

    expect(fills(d)).toEqual([
      "planUnassigned 08:00-10:00",
      "planMissing 10:00-12:00",
    ]);
  });

  it("leaves a block without Zuweisung on a date without one", () => {
    const d = day({ assignments: [] });
    expect(d.planBoxes[0].coverers).toEqual([]);
    expect(fills(d)).toEqual(["planUnassigned 08:00-12:00"]);
  });

  it("puts the substitute in place of the Zuweisung on a Vertretung day", () => {
    const d = day({ vertretungen: [benVertretung] });
    expect(d.planBoxes[0].coverers).toEqual([
      { name: "Ben", vertretung: true },
    ]);
    expect(d.tint).toBe("vertretung");
  });

  it("replaces only the Schulbegleiter a Vertretung names", () => {
    const carl: SerializedAssignment = {
      ...anna,
      id: "a-carl",
      profileId: "p-carl",
      userId: "u-carl",
      userName: "Carl",
      startTime: "10:00",
      endTime: "12:00",
    };
    const d = day({
      assignments: [{ ...anna, startTime: "08:00", endTime: "10:00" }, carl],
      vertretungen: [
        {
          ...benVertretung,
          replacedProfileId: "p-anna",
          replacedUserName: "Anna",
          startTime: "08:00",
          endTime: "10:00",
        },
      ],
      pastUntil: 0,
    });

    expect(d.planBoxes[0].coverers).toEqual([
      { name: "Carl", vertretung: false },
      { name: "Ben", vertretung: true },
    ]);
    expect(fills(d)).toEqual(["planAssigned 08:00-12:00"]);
  });

  it("shows the time of a replaced Schulbegleiter in warm grey when the substitute is sick", () => {
    const d = day({
      assignments: [
        { ...anna, startTime: "08:00", endTime: "10:00" },
        {
          ...anna,
          id: "a-carl",
          profileId: "p-carl",
          userId: "u-carl",
          userName: "Carl",
          startTime: "10:00",
          endTime: "12:00",
        },
      ],
      vertretungen: [
        {
          ...benVertretung,
          replacedProfileId: "p-anna",
          replacedUserName: "Anna",
          startTime: "08:00",
          endTime: "10:00",
        },
      ],
      sickUserIds: new Set(["u-ben"]),
      pastUntil: 0,
    });

    expect(fills(d)).toEqual([
      "greyedOut 08:00-10:00",
      "planAssigned 10:00-12:00",
    ]);
  });

  it("lists everyone with time in the block, with why they are not there", () => {
    const d = day({
      blocks: [{ id: "b1", startTime: "08:00", endTime: "13:00" }],
      assignments: [
        { ...anna, startTime: "07:00", endTime: "10:00" },
        { ...anna, id: "a-anna-2", startTime: "11:00", endTime: "12:00" },
        {
          ...anna,
          id: "a-carl",
          profileId: "p-carl",
          userId: "u-carl",
          userName: "Carl",
          startTime: "10:00",
          endTime: "13:00",
        },
        {
          ...anna,
          id: "a-dora",
          profileId: "p-dora",
          userId: "u-dora",
          userName: "Dora",
          startTime: "14:00",
          endTime: "15:00",
        },
      ],
      vertretungen: [
        {
          ...benVertretung,
          replacedProfileId: "p-carl",
          replacedUserName: "Carl",
          startTime: "10:00",
          endTime: "13:00",
        },
      ],
      sickUserIds: new Set(["u-anna"]),
    });

    // Dora's time lies outside the block.
    expect(d.planBoxes[0].people).toEqual([
      {
        name: "Anna",
        vertretung: false,
        spans: [
          { start: "08:00", end: "10:00" },
          { start: "11:00", end: "12:00" },
        ],
        out: "krank",
        missing: [],
      },
      {
        name: "Carl",
        vertretung: false,
        spans: [{ start: "10:00", end: "13:00" }],
        out: "vertreten",
        missing: [],
      },
      {
        name: "Ben",
        vertretung: true,
        spans: [{ start: "10:00", end: "13:00" }],
        out: null,
        // The day is over and Ben recorded nothing.
        missing: [{ start: "10:00", end: "13:00" }],
      },
    ]);
  });

  it.each([
    ["an open block on a later day", { pastUntil: 0 }, false],
    [
      "a block without Zuweisung on a later day",
      { pastUntil: 0, assignments: [] },
      true,
    ],
    ["a block fully recorded", { entries: [entry("08:00", "12:00")] }, false],
    ["a past block without an entry", {}, true],
    ["a past block not assigned", { assignments: [] }, true],
    [
      "a past block not assigned but recorded",
      { assignments: [], entries: [entry("08:00", "12:00")] },
      false,
    ],
    [
      "a block with time recorded right after it",
      { entries: [entry("08:00", "13:00")] },
      true,
    ],
  ] satisfies [string, Partial<Parameters<typeof day>[0]>, boolean][])(
    "marks %s: %s",
    (_why, overrides, mark) => {
      const box = day(overrides).planBoxes[0];
      expect(marked(box)).toBe(mark);
      // Each of these has its own mark; none is time someone else recorded.
      expect(unrecorded(box)).toEqual([]);
    },
  );

  it("names the time without Zuweisung on any date, keeping its colour", () => {
    const later = day({
      assignments: [{ ...anna, startTime: "08:00", endTime: "10:00" }],
      pastUntil: 0,
    });
    expect(later.planBoxes[0].unassigned).toEqual([
      { start: "10:00", end: "12:00" },
    ]);
    expect(fills(later)).toEqual([
      "planAssigned 08:00-10:00",
      "planUnassigned 10:00-12:00",
    ]);

    // Over or not: the same, except where an entry fills the time.
    expect(
      day({ assignments: [], entries: [entry("08:00", "09:00")] }).planBoxes[0],
    ).toMatchObject({
      unassigned: [{ start: "09:00", end: "12:00" }],
    });
  });

  // Decided 2026-12-24: a sick Schulbegleiter's time is theirs, in warm
  // grey, not "ohne Zuweisung"; nobody standing in is marked by their bed,
  // not by the red "!".
  it("shows the time of a sick Schulbegleiter without Vertretung as theirs, sick, marked", () => {
    const d = day({ sickUserIds: new Set(["u-anna"]), pastUntil: 0 });
    expect(d.planBoxes[0]).toMatchObject({
      unassigned: [],
      sickOpen: [{ start: "08:00", end: "12:00" }],
    });
    expect(marked(d.planBoxes[0])).toBe(true);
    expect(d.planBoxes[0].sections).toMatchObject([
      { kind: "sick", name: "Anna", start: "08:00", end: "12:00" },
    ]);
  });

  it("warns about a Schulbegleiter without an entry even when another one's entry fills the block", () => {
    const carl: SerializedAssignment = {
      ...anna,
      id: "a-carl",
      profileId: "p-carl",
      userId: "u-carl",
      userName: "Carl",
    };
    const d = day({
      assignments: [anna, carl],
      entries: [entry("08:00", "12:00")],
      pastUntil: 10 * 60,
    });

    // Anna's entry covers the whole block …
    expect(fills(d)).toEqual(["planEntry 08:00-12:00"]);
    // … but Carl's time until now has no entry of his.
    expect(d.planBoxes[0].people.map((p) => [p.name, p.missing])).toEqual([
      ["Anna", []],
      ["Carl", [{ start: "08:00", end: "10:00", running: true }]],
    ]);
    expect(d.planBoxes[0].people[1].filledBy).toEqual(["Anna"]);
    // Shown like any missing hours (decided by the developer 2026-12-24):
    // the violet "−" on Carl's own section, "erfasst von Anna".
    expect(unrecorded(d.planBoxes[0])).toEqual(["Carl: 08:00-10:00 by Anna"]);
    expect(marked(d.planBoxes[0])).toBe(true);
  });

  // "Ohne Eintrag von Jonas Vogel: 10:00–10:59 (bis jetzt)" (decided by the
  // developer 2026-12-24): only the span that ends now, today, while the
  // planned time goes on.
  it("marks time without an entry that runs until now, today, and no span that is over", () => {
    // Today, 10:59: no entry from 10:00; 08:00–09:00 is over and done.
    const today = day({
      assignments: [anna],
      entries: [entry("09:00", "10:00")],
      pastUntil: 10 * 60 + 59,
    });
    expect(today.planBoxes[0].people[0].missing).toEqual([
      { start: "08:00", end: "09:00" },
      { start: "10:00", end: "10:59", running: true },
    ]);

    // A past day: nothing runs any more.
    const past = day({
      assignments: [anna],
      entries: [entry("09:00", "10:00")],
      pastUntil: 24 * 60,
    });
    expect(past.planBoxes[0].people[0].missing).toEqual([
      { start: "08:00", end: "09:00" },
      { start: "10:00", end: "12:00" },
    ]);

    // Today after the planned time: over, though it ended not long ago.
    const after = day({
      assignments: [anna],
      entries: [entry("09:00", "10:00")],
      pastUntil: 12 * 60,
    });
    expect(after.planBoxes[0].people[0].missing).toEqual([
      { start: "08:00", end: "09:00" },
      { start: "10:00", end: "12:00" },
    ]);
  });

  it("asks nothing of someone replaced or sick", () => {
    const d = day({
      assignments: [
        {
          ...anna,
          id: "a-s",
          profileId: "p-sick",
          userId: "u-sick",
          userName: "Krank",
        },
        anna,
      ],
      entries: [entry("08:00", "12:00")],
      sickUserIds: new Set(["u-sick"]),
    });

    expect(d.planBoxes[0].people.every((p) => p.missing.length === 0)).toBe(
      true,
    );
    expect(unrecorded(d.planBoxes[0])).toEqual([]);
  });

  it("drops a sick Schulbegleiter from who covers the block", () => {
    const d = day({ sickUserIds: new Set(["u-anna"]) });
    expect(d.planBoxes[0].coverers).toEqual([]);
    expect(fills(d)).toEqual(["greyedOut 08:00-12:00"]);
  });

  it("drops a sick substitute too", () => {
    const d = day({
      vertretungen: [benVertretung],
      sickUserIds: new Set(["u-ben"]),
    });
    expect(d.planBoxes[0].coverers).toEqual([]);
  });

  it("joins recorded time that runs on from a block into its box", () => {
    const d = day({ entries: [entry("08:00", "13:00")] });
    expect(d.planBoxes[0]).toMatchObject({ start: "08:00", end: "13:00" });
    expect(d.planBoxes[0].block).toMatchObject({
      startTime: "08:00",
      endTime: "12:00",
    });
    expect(fills(d)).toEqual([
      "planEntry 08:00-12:00",
      "entryOnly 12:00-13:00",
    ]);
    expect(d.extraBoxes).toEqual([]);
  });

  it("also joins recorded time that runs up to a block from before", () => {
    const d = day({ entries: [entry("07:00", "09:00")] });
    expect(d.planBoxes[0]).toMatchObject({ start: "07:00", end: "12:00" });
  });

  it("takes a reported Vertretung as cover for its own times, but not someone's ordinary entry", () => {
    const missingOfAnna = (reported: boolean) =>
      day({
        entries: [
          entry("08:00", "10:00", {
            userId: "u-clara",
            userName: "Clara",
            reported,
          }),
        ],
      }).planBoxes[0].people.map((p) => [p.name, p.missing]);

    expect(missingOfAnna(true)).toEqual([
      ["Anna", [{ start: "10:00", end: "12:00" }]],
    ]);
    expect(missingOfAnna(false)).toEqual([
      ["Anna", [{ start: "08:00", end: "12:00" }]],
    ]);
  });

  // Decided 2026-12-25: no hours are missing then, but the block must not look
  // as if Anna had been there.
  it("says who stood in by a Vertretung they reported, and that the person was not there", () => {
    const clara = (startTime: string, endTime: string) =>
      entry(startTime, endTime, {
        userId: "u-clara",
        userName: "Clara",
        reported: true,
      });

    const whole = day({ entries: [clara("08:00", "12:00")] }).planBoxes[0];
    expect(whole.sections[0].standIn).toEqual(["Clara"]);
    expect(whole.people).toMatchObject([
      { name: "Anna", out: "vertreten", missing: [] },
    ]);

    // For a part of the time Anna's own hours are still asked for.
    const part = day({ entries: [clara("08:00", "10:00")] }).planBoxes[0];
    expect(part.sections[0].standIn).toEqual(["Clara"]);
    expect(part.people).toMatchObject([
      { out: null, missing: [{ start: "10:00", end: "12:00" }] },
    ]);

    // Anna recorded the time herself: Clara did not stand in for her.
    const both = day({
      entries: [clara("08:00", "12:00"), entry("08:00", "12:00")],
    }).planBoxes[0];
    expect(both.sections[0].standIn).toBeUndefined();
    expect(both.people[0].out).toBeNull();
    // An ordinary entry stands in for nobody.
    const ordinary = day({
      entries: [{ ...clara("08:00", "12:00"), reported: false }],
    }).planBoxes[0];
    expect(ordinary.sections[0].standIn).toBeUndefined();
  });

  it("marks an entry of someone reported sick once, on their own section or the first at its time", () => {
    const sick = { sickUserIds: new Set(["u-anna"]) };
    const covered = day({
      ...sick,
      vertretungen: [
        { ...benVertretung, startTime: "08:00", endTime: "10:00" },
        {
          ...benVertretung,
          id: "v-dora",
          substituteProfileId: "p-dora",
          substituteUserId: "u-dora",
          substituteUserName: "Dora",
          startTime: "10:00",
          endTime: "12:00",
        },
      ],
      entries: [entry("08:00", "11:00")],
    });
    expect(
      covered.planBoxes[0].sections.map((s) => [s.name, s.sickEntryOf]),
    ).toEqual([
      ["Ben", ["Anna"]],
      ["Dora", undefined],
    ]);
    expect(covered.entries[0].whileSick).toBe(true);

    const own = day({ ...sick, entries: [entry("08:00", "11:00")] });
    expect(own.planBoxes[0].sections).toMatchObject([
      { name: "Anna", kind: "sick", sickEntryOf: ["Anna"] },
    ]);
    const well = day({ entries: [entry("08:00", "11:00")] });
    expect(well.entries[0].whileSick).toBeUndefined();
    expect(well.planBoxes[0].sections[0].sickEntryOf).toBeUndefined();
  });

  it("asks for the hours of someone without an account too, and says why they are missing", () => {
    const [box] = day({
      assignments: [{ ...anna, userId: null }],
      entries: [
        entry("08:00", "10:00", { userId: "u-clara", userName: "Clara" }),
      ],
    }).planBoxes;
    expect(box.people).toMatchObject([
      {
        noAccount: true,
        missing: [{ start: "08:00", end: "12:00" }],
        filledBy: ["Clara"],
      },
    ]);
    expect(box.sections[0].unrecorded).toEqual({
      spans: [{ start: "08:00", end: "10:00" }],
      by: ["Clara"],
      noAccount: true,
    });
  });

  it("shows recorded time apart from any block as a box of its own", () => {
    const d = day({
      entries: [entry("14:00", "15:00", { note: "Elterngespräch" })],
    });
    expect(d.extraBoxes).toEqual([
      {
        key: "extra:14:00",
        start: "14:00",
        end: "15:00",
        entries: [
          {
            id: "e-14:00",
            start: "14:00",
            end: "15:00",
            userId: "u-anna",
            userName: "Anna",
            indirect: false,
            reported: false,
            signed: true,
            note: "Elterngespräch",
          },
        ],
      },
    ]);
  });

  it("shows an indirect entry outside the Stundenplan as a box of its own, like time recorded there", () => {
    const d = day({
      entries: [
        entry("14:00", "15:00", {
          kind: "indirect",
          note: "Gespräch mit der Lehrerin",
        }),
      ],
    });

    expect(d.extraBoxes).toMatchObject([
      {
        start: "14:00",
        end: "15:00",
        entries: [{ indirect: true, note: "Gespräch mit der Lehrerin" }],
      },
    ]);
  });

  it("counts an indirect entry inside the Zuweisung like a work entry, keeping its reason", () => {
    const d = day({
      entries: [
        entry("08:00", "12:00", { kind: "indirect", note: "Elterngespräch" }),
      ],
    });

    expect(fills(d)).toEqual(["planEntry 08:00-12:00"]);
    expect(d.planBoxes[0].entries).toMatchObject([
      { indirect: true, note: "Elterngespräch" },
    ]);
    expect(d.planBoxes[0].people[0].missing).toEqual([]);
    expect(unrecorded(d.planBoxes[0])).toEqual([]);
  });

  it("ignores entries without times", () => {
    const d = day({ entries: [entry(null, null)] });
    expect(fills(d)).toEqual(["planMissing 08:00-12:00"]);
    expect(d.extraBoxes).toEqual([]);
  });

  it.each([
    ["the child is sick", { absent: true }, "sick"],
    ["it is a school holiday", { holiday: true }, "holiday"],
    // A sick day does not matter in the holidays.
    [
      "the child is sick in the holidays",
      { absent: true, holiday: true },
      "holiday",
    ],
  ] as const)(
    "plans nothing when %s: the column is tinted, only entries show",
    (_, flags, tint) => {
      const d = day({ ...flags, entries: [entry("09:00", "10:00")] });
      expect(d.planBoxes).toEqual([]);
      expect(d.tint).toBe(tint);
      expect(d.extraBoxes.map((x) => [x.start, x.end])).toEqual([
        ["09:00", "10:00"],
      ]);
    },
  );

  // An entry against a split Stundenplan (taken over from main's calendar
  // tests): marked once where its time lies outside the blocks, and listed
  // under one block only, the one it overlaps most. The day is still to come,
  // so open time without an entry is no deviation.
  describe("an entry against a split Stundenplan", () => {
    const split = [
      { id: "b1", startTime: "08:00", endTime: "10:00" },
      { id: "b2", startTime: "11:00", endTime: "13:00" },
    ];
    const onSplit = (start: string, end: string, blocks = split) =>
      day({ blocks, entries: [entry(start, end)], pastUntil: 0 });
    const listed = (d: ReturnType<typeof day>) => [
      ...d.planBoxes.map((p) => `${p.block.id}: ${p.entries.length}`),
      ...d.extraBoxes.map((x) => `extra: ${x.entries.length}`),
    ];
    const alerts = (d: ReturnType<typeof day>) => d.planBoxes.map(marked);

    it.each([
      ["the first block", "08:00", "10:00", ["b1: 1", "b2: 0"]],
      ["the second block", "11:00", "13:00", ["b1: 0", "b2: 1"]],
    ])("does not mark an entry that is exactly %s", (_, start, end, list) => {
      const d = onSplit(start, end);
      expect(alerts(d)).toEqual([false, false]);
      expect(listed(d)).toEqual(list);
    });

    it("marks an entry through the break once, and lists it once", () => {
      const d = onSplit("08:00", "13:00");
      expect(alerts(d)).toEqual([true, false]);
      expect(listed(d)).toEqual(["b1: 1", "b2: 0"]);
      expect(fills(d)).toContain("entryOnly 10:00-11:00");
    });

    it("marks an entry that starts before the first block once", () => {
      const d = onSplit("07:30", "10:00");
      expect(alerts(d)).toEqual([true, false]);
      expect(d.planBoxes[0].start).toBe("07:30");
      expect(listed(d)).toEqual(["b1: 1", "b2: 0"]);
    });

    it("marks an entry lying entirely in the break once, as a box of its own", () => {
      const d = onSplit("10:15", "10:45");
      expect(alerts(d)).toEqual([false, false]);
      expect(listed(d)).toEqual(["b1: 0", "b2: 0", "extra: 1"]);
    });

    it("lists an entry under the block it overlaps most", () => {
      // 30 minutes in the first block, 90 in the second.
      const d = onSplit("09:30", "12:30");
      expect(listed(d)).toEqual(["b1: 0", "b2: 1"]);
      expect(alerts(d)).toEqual([true, false]);
    });

    it("does not mark an entry across two touching blocks, and lists it under the earlier one", () => {
      const d = onSplit("09:00", "11:00", [
        { id: "b1", startTime: "08:00", endTime: "10:00" },
        { id: "b2", startTime: "10:00", endTime: "12:00" },
      ]);
      expect(alerts(d)).toEqual([false, false]);
      expect(listed(d)).toEqual(["b1: 1", "b2: 0"]);
    });

    it("still marks an entry outside the only block of a day", () => {
      const d = onSplit("07:00", "12:00", [
        { id: "b1", startTime: "08:00", endTime: "12:00" },
      ]);
      expect(alerts(d)).toEqual([true]);
    });
  });
});

describe("buildChildDay: the sections of a block", () => {
  const lea: SerializedAssignment = {
    ...anna,
    id: "a-lea",
    profileId: "p-lea",
    userId: "u-lea",
    userName: "Lea",
    startTime: "08:00",
    endTime: "10:00",
  };
  const jonas: SerializedAssignment = {
    ...anna,
    id: "a-jonas",
    profileId: "p-jonas",
    userId: "u-jonas",
    userName: "Jonas",
    startTime: "10:00",
    endTime: "11:00",
  };
  const sections = (d: ReturnType<typeof day>) =>
    d.planBoxes[0].sections.map(
      (s) => `${s.kind} ${s.name} ${s.start}-${s.end} ${s.lane}/${s.lanes}`,
    );

  it("has one per Zuweisung window, and the time nobody is assigned to", () => {
    const d = day({ assignments: [lea, jonas] });

    expect(sections(d)).toEqual([
      "assigned Lea 08:00-10:00 0/1",
      "assigned Jonas 10:00-11:00 0/1",
      "open  11:00-12:00 0/1",
    ]);
    expect(d.planBoxes[0].sections[0]).toMatchObject({
      assignmentId: "a-lea",
      profileId: "p-lea",
      userId: "u-lea",
    });
  });

  it("puts two people at the same time side by side", () => {
    const d = day({ assignments: [anna, { ...lea, startTime: "08:00" }] });

    expect(sections(d)).toEqual([
      "assigned Anna 08:00-12:00 0/2",
      "assigned Lea 08:00-10:00 1/2",
    ]);
  });

  it("shows a Vertretung as the substitute's section, and the rest as the replaced person's", () => {
    const d = day({
      vertretungen: [
        { ...benVertretung, startTime: "08:00", endTime: "09:00" },
      ],
    });

    expect(sections(d)).toEqual([
      "substitute Ben 08:00-09:00 0/1",
      "assigned Anna 09:00-12:00 0/1",
    ]);
    expect(d.planBoxes[0].sections[0].vertretungId).toBe("v-ben");
  });

  it("adds back as a ghost the time the weekly Zuweisung gives and the day's own does not", () => {
    const changed = {
      ...lea,
      id: "d-lea",
      source: "day" as const,
      endTime: "09:00",
    };
    const d = day({
      assignments: [changed],
      weeklyAssignments: [lea],
    });

    // No column of its own (decided by the developer 2026-12-24): the gap
    // at its time carries it.
    expect(sections(d)).toEqual([
      "assigned Lea 08:00-09:00 0/1",
      "open  09:00-12:00 0/1",
    ]);
    const ghost = { profileId: "p-lea", name: "Lea", userId: "u-lea" };
    expect(d.planBoxes[0].sections.map((s) => s.ghosts)).toEqual([
      [],
      [{ ...ghost, start: "09:00", end: "10:00" }],
    ]);
    expect(d.planBoxes[0].ghosts).toEqual([
      { ...ghost, start: "09:00", end: "10:00" },
    ]);
  });

  // "teilweise außerhalb" is gone (decided by the developer 2026-12-24,
  // reversing the mark of a Zuweisung partly outside the Stundenplan): time
  // outside the Stundenplan counts only through what is recorded. A
  // Zuweisung reaching beyond a Stundenplan shortened later is drawn inside
  // it, with no mark of its own; an entry through the break between two
  // blocks shows the break as Überstunden, with no special case.
  it("draws a Zuweisung reaching beyond the Stundenplan only inside it, and counts an entry through the break as Überstunden", () => {
    const d = day({
      blocks: [
        { id: "b1", startTime: "08:00", endTime: "11:00" },
        { id: "b2", startTime: "11:30", endTime: "12:00" },
      ],
      assignments: [
        { ...lea, startTime: "09:00", endTime: "12:00" },
        { ...jonas, startTime: "08:00", endTime: "09:00" },
      ],
      entries: [entry("09:00", "12:00", { userId: "u-lea", userName: "Lea" })],
      pastUntil: 24 * 60,
    });

    expect(
      d.planBoxes.map((b) =>
        b.sections.map((s) => `${s.kind} ${s.name} ${s.start}-${s.end}`),
      ),
    ).toEqual([
      ["assigned Jonas 08:00-09:00", "assigned Lea 09:00-11:00"],
      ["assigned Lea 11:30-12:00"],
    ]);
    expect(
      d.planBoxes
        .flatMap((b) => b.fills)
        .filter((f) => f.kind === "entryOnly")
        .map((f) => `${f.start}-${f.end}`),
    ).toEqual(["11:00-11:30"]);
  });

  it("adds back as a ghost someone taken off the day, and nobody unchanged", () => {
    const d = day({
      assignments: [jonas],
      weeklyAssignments: [lea, jonas],
    });

    expect(sections(d)).toEqual([
      "open  08:00-10:00 0/1",
      "assigned Jonas 10:00-11:00 0/1",
      "open  11:00-12:00 0/1",
    ]);
    expect(
      d.planBoxes[0].sections.map((s) => s.ghosts.map((g) => g.name)),
    ).toEqual([["Lea"], [], []]);
  });

  it("puts a ghost behind someone now covering its time, without a column of its own", () => {
    const d = day({
      assignments: [{ ...jonas, startTime: "08:00", endTime: "10:00" }],
      weeklyAssignments: [lea],
    });

    expect(sections(d)).toEqual([
      "assigned Jonas 08:00-10:00 0/1",
      "open  10:00-12:00 0/1",
    ]);
    expect(d.planBoxes[0].sections[0].ghosts).toMatchObject([
      { name: "Lea", start: "08:00", end: "10:00" },
    ]);
    expect(d.planBoxes[0].sections[1].ghosts).toEqual([]);
  });
});

describe("buildChildDay: ghosts of the weekly Stundenplan", () => {
  it("names each weekly block the day's own Stundenplan leaves out, entirely or in part", () => {
    const d = day({
      blocks: [{ id: "d1", startTime: "08:00", endTime: "11:00" }],
      weeklyBlocks: [
        { id: "w1", startTime: "08:00", endTime: "12:00" },
        { id: "w2", startTime: "13:00", endTime: "15:00" },
      ],
    });

    expect(d.scheduleGhosts).toEqual([
      {
        key: "w1",
        start: "08:00",
        end: "12:00",
        missing: [{ start: "11:00", end: "12:00" }],
      },
      {
        key: "w2",
        start: "13:00",
        end: "15:00",
        missing: [{ start: "13:00", end: "15:00" }],
      },
    ]);
  });

  it("has none on a sick day or in the holidays", () => {
    const weeklyBlocks = [{ id: "w1", startTime: "08:00", endTime: "12:00" }];
    expect(
      day({ blocks: [], weeklyBlocks, absent: true }).scheduleGhosts,
    ).toEqual([]);
    expect(
      day({ blocks: [], weeklyBlocks, holiday: true }).scheduleGhosts,
    ).toEqual([]);
  });
});

describe("buildChildDay: what has no place in the grid", () => {
  it("lists a Zuweisung outside the Stundenplan, on a day without school, and without any Stundenplan", () => {
    const late = { ...anna, startTime: "14:00", endTime: "15:00" };

    expect(day({ assignments: [late] }).unplaced.assignments).toMatchObject([
      { id: "a-anna", reason: "außerhalb des Stundenplans" },
    ]);
    expect(day({ blocks: [] }).unplaced.assignments).toMatchObject([
      { reason: "laut Stundenplan kein Unterricht" },
    ]);
    expect(
      day({ blocks: [], hasPlan: false }).unplaced.assignments,
    ).toMatchObject([{ reason: "kein Stundenplan" }]);
    expect(day().unplaced.assignments).toEqual([]);
  });

  it("lists everything on the child's sick day, and nothing in the holidays", () => {
    const sick = day({ absent: true, vertretungen: [benVertretung] });
    expect(sick.unplaced.assignments).toMatchObject([
      { id: "a-anna", reason: "Kind krank, kein Einsatz geplant" },
    ]);
    expect(sick.unplaced.vertretungen).toMatchObject([
      { id: "v-ben", reason: "Kind krank, kein Einsatz geplant", empty: false },
    ]);

    const holiday = day({
      absent: true,
      holiday: true,
      vertretungen: [benVertretung],
    });
    expect(holiday.unplaced).toEqual({ assignments: [], vertretungen: [] });
  });

  it("counts a Vertretung left with nothing to cover nowhere in the block, even with its own times in it", () => {
    // Anna's day was changed to 10–12; Ben's Vertretung 08–10 is left over,
    // and Ben's app no longer sends him: nobody is there 08–10.
    const d = day({
      assignments: [
        { ...anna, source: "day", startTime: "10:00", endTime: "12:00" },
      ],
      vertretungen: [
        { ...benVertretung, startTime: "08:00", endTime: "10:00" },
      ],
      pastUntil: 0,
    });
    const box = d.planBoxes[0];

    expect(
      box.sections.map((s) => `${s.kind} ${s.name} ${s.start}-${s.end}`),
    ).toEqual(["open  08:00-10:00", "assigned Anna 10:00-12:00"]);
    expect(fills(d)).toEqual([
      "planUnassigned 08:00-10:00",
      "planAssigned 10:00-12:00",
    ]);
    expect(box.unassigned).toEqual([{ start: "08:00", end: "10:00" }]);
    expect(box.coverers).toEqual([{ name: "Anna", vertretung: false }]);
    expect(box.people.map((p) => p.name)).toEqual(["Anna"]);
    expect(d.unplaced.vertretungen).toMatchObject([
      { id: "v-ben", empty: true },
    ]);

    // Once the time is over, 08–10 stays without Zuweisung; it is not Ben's
    // Minusstunden ("Ohne Eintrag von Ben").
    const over = day({
      assignments: [
        { ...anna, source: "day", startTime: "10:00", endTime: "12:00" },
      ],
      vertretungen: [
        { ...benVertretung, startTime: "08:00", endTime: "10:00" },
      ],
    });
    expect(over.planBoxes[0].people.map((p) => p.name)).toEqual(["Anna"]);
    expect(fills(over)).toEqual([
      "planUnassigned 08:00-10:00",
      "planMissing 10:00-12:00",
    ]);
  });

  it("lists a Vertretung with nothing to cover", () => {
    const d = day({
      assignments: [{ ...anna, startTime: "08:00", endTime: "10:00" }],
      vertretungen: [
        { ...benVertretung, startTime: "10:00", endTime: "12:00" },
      ],
    });

    expect(d.unplaced.vertretungen).toMatchObject([
      { id: "v-ben", empty: true },
    ]);
  });
});
