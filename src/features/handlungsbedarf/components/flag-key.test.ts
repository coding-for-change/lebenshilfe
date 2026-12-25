import { describe, expect, it } from "vitest";
import type {
  ProblemFlag,
  SbSickNoSubstituteFlag,
  SubstituteAlsoSickFlag,
} from "../schemas";
import { flagKey, withFlagKeys } from "./flag-key";

// The rows of /admin/handlungsbedarf are keyed by what an item is about, not
// by its place in the list, so an open row stays with its item when the page
// loads its data again (DECISIONS.md, "A refresh never costs typed input").

const child = { childId: "child-1", childName: "Mia Beispiel" };

const SICK: SbSickNoSubstituteFlag = {
  kind: "SB_SICK_NO_SUBSTITUTE",
  date: "2026-12-21",
  ...child,
  sbUserId: "user-1",
  sbName: "Anna Adler",
  sbProfileId: "profile-1",
  open: null,
};

const ONE_OF_EACH: ProblemFlag[] = [
  SICK,
  {
    kind: "SUBSTITUTE_ALSO_SICK",
    date: "2026-12-21",
    ...child,
    substituteUserId: "user-2",
    substituteName: "Ben Kurz",
    vertretungId: "vertretung-1",
    replacedProfileId: "profile-1",
    replacedName: "Anna Adler",
    startTime: "08:00",
    endTime: "10:00",
  },
  {
    kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
    date: "2026-12-21",
    ...child,
    workEventId: "event-1",
    workUserId: "user-3",
    workUserName: "Cem Demir",
    workStart: "08:00",
    workEnd: "12:00",
    absenceNote: null,
  },
  {
    kind: "CHILD_ABSENT_INFO",
    date: "2026-12-21",
    ...child,
    absenceNote: null,
  },
  {
    kind: "SCHEDULE_BLOCK_UNASSIGNED",
    date: "2026-12-21",
    dates: ["2026-12-21"],
    weekday: 0,
    ...child,
    startTime: "08:00",
    endTime: "12:00",
  },
  {
    kind: "WORK_OUTSIDE_SCHEDULE",
    date: "2026-12-21",
    ...child,
    workEventId: "event-2",
    sbUserId: "user-1",
    sbName: "Anna Adler",
    startTime: "07:00",
    endTime: "08:00",
    minutesOutside: 60,
    plan: { kind: "none" },
  },
  {
    kind: "TWO_SCHULBEGLEITER_AT_ONCE",
    date: "2026-12-21",
    ...child,
    schulbegleiter: [
      { userId: "user-1", name: "Anna Adler" },
      { userId: "user-2", name: "Ben Kurz" },
    ],
    sharedTime: [{ startTime: "08:00", endTime: "09:00" }],
  },
  { kind: "MISSING_SCHWEIGEPFLICHT", ...child },
];

describe("flagKey", () => {
  it("names the records each kind of item is about", () => {
    expect(ONE_OF_EACH.map(flagKey)).toEqual([
      "SB_SICK_NO_SUBSTITUTE|2026-12-21|child-1|user-1",
      "SUBSTITUTE_ALSO_SICK|2026-12-21|child-1|user-2|vertretung-1",
      "CHILD_ABSENT_BUT_WORK_BOOKED|event-1",
      "CHILD_ABSENT_INFO|2026-12-21|child-1",
      "SCHEDULE_BLOCK_UNASSIGNED|child-1|0|08:00|12:00",
      "WORK_OUTSIDE_SCHEDULE|event-2",
      "TWO_SCHULBEGLEITER_AT_ONCE|2026-12-21|child-1|user-1|user-2",
      "MISSING_SCHWEIGEPFLICHT|child-1",
    ]);
  });

  it("stays the same when the page loads equal data, whatever comes above", () => {
    const [first, ...rest] = ONE_OF_EACH;
    const before = withFlagKeys(rest).map(({ key }) => key);
    const after = withFlagKeys(structuredClone([first, ...rest]))
      .slice(1)
      .map(({ key }) => key);

    expect(after).toEqual(before);
  });

  it("differs for another child, day or Schulbegleiter", () => {
    expect(
      new Set([
        flagKey(SICK),
        flagKey({ ...SICK, childId: "child-2" }),
        flagKey({ ...SICK, date: "2026-12-22" }),
        flagKey({ ...SICK, sbUserId: "user-9" }),
      ]).size,
    ).toBe(4);
  });

  // A substitute can stand in twice for the child that day (08–10 for Anna,
  // 11–13 for Ben); each item is about its own Vertretung.
  it("differs for two Vertretungen of one sick substitute on the same day", () => {
    const alsoSick = ONE_OF_EACH[1] as SubstituteAlsoSickFlag;

    expect(flagKey({ ...alsoSick, vertretungId: "vertretung-2" })).not.toBe(
      flagKey(alsoSick),
    );
  });
});

describe("withFlagKeys", () => {
  it("keeps every item with its key, in the list's order", () => {
    const keyed = withFlagKeys(ONE_OF_EACH);

    expect(keyed.map(({ flag }) => flag)).toEqual(ONE_OF_EACH);
    expect(new Set(keyed.map(({ key }) => key)).size).toBe(ONE_OF_EACH.length);
  });

  it("tells two items about the same records apart by their order", () => {
    const block = ONE_OF_EACH[4];

    expect(withFlagKeys([block, block, block]).map(({ key }) => key)).toEqual([
      "SCHEDULE_BLOCK_UNASSIGNED|child-1|0|08:00|12:00",
      "SCHEDULE_BLOCK_UNASSIGNED|child-1|0|08:00|12:00#2",
      "SCHEDULE_BLOCK_UNASSIGNED|child-1|0|08:00|12:00#3",
    ]);
  });
});
