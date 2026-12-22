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
  startTime: "00:00",
  endTime: "23:59",
  source: "plan",
};

const benVertretung: SerializedVertretung = {
  id: "v-ben",
  substituteProfileId: "p-ben",
  substituteUserId: "u-ben",
  substituteUserName: "Ben",
  replacedProfileId: null,
  replacedUserName: null,
  date: DATE,
  startTime: "08:00",
  endTime: "12:00",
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

  it("leaves the time of a replaced Schulbegleiter open when the substitute is sick", () => {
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
      "planUnassigned 08:00-10:00",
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
    "marks %s as alert: %s",
    (_why, overrides, alert) => {
      expect(day(overrides).planBoxes[0].alert).toBe(alert);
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
      alert: true,
    });
  });

  it("counts time of a sick Schulbegleiter without Vertretung as without Zuweisung", () => {
    const d = day({ sickUserIds: new Set(["u-anna"]), pastUntil: 0 });
    expect(d.planBoxes[0]).toMatchObject({
      unassigned: [{ start: "08:00", end: "12:00" }],
      alert: true,
    });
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
      ["Carl", [{ start: "08:00", end: "10:00" }]],
    ]);
    expect(d.planBoxes[0].alert).toBe(true);
  });

  it("does not warn about someone replaced, sick, or without an account", () => {
    const d = day({
      assignments: [
        {
          ...anna,
          id: "a-p",
          profileId: "p-pending",
          userId: null,
          userName: "Neu",
        },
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
    expect(d.planBoxes[0].alert).toBe(false);
  });

  it("drops a sick Schulbegleiter, and names them in the day head", () => {
    const d = day({ sickUserIds: new Set(["u-anna"]) });
    expect(d.planBoxes[0].coverers).toEqual([]);
    expect(fills(d)).toEqual(["planUnassigned 08:00-12:00"]);
    expect(d.sickCoverers).toEqual(["Anna"]);
  });

  it("drops a sick substitute too", () => {
    const d = day({
      vertretungen: [benVertretung],
      sickUserIds: new Set(["u-ben"]),
    });
    expect(d.planBoxes[0].coverers).toEqual([]);
    expect(d.sickCoverers).toEqual(["Ben"]);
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
    expect(d.planBoxes[0].alert).toBe(false);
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
});
