import { describe, expect, it } from "vitest";
import { setCoversFrom, setException, type PlanBlock } from "@/lib/block-plan";
import {
  regularPeopleOn,
  vertretungKeysOf,
  type SerializedPlan,
} from "./serialize";

// Ben's Monday (#516): 08:00-12:00 with Sam, Anna from December on; a
// Vertretung by Alex on 9 December and one by Kim (invitation still open) on
// 16 December. 2024-11-25, 12-02, 12-09 and 12-16 are Mondays.
const base: PlanBlock = {
  id: "b1",
  childId: "ben",
  weekday: 0,
  versions: [
    { validFrom: null, validUntil: null, startTime: "08:00", endTime: "12:00" },
  ],
  covers: setCoversFrom(
    [{ profileId: "sam", validFrom: null, validUntil: null }],
    "2024-12-01",
    ["anna"],
  ),
  exceptions: [],
};
const block = setException(
  setException(base, "2024-12-09", {
    coverOverride: true,
    profileIds: ["alex"],
  }),
  "2024-12-16",
  { coverOverride: true, profileIds: ["kim"] },
);
const plan: SerializedPlan = {
  blocks: [block],
  people: {
    sam: { name: "Sam Muster", userId: "u-sam" },
    anna: { name: "Anna Beispiel", userId: "u-anna" },
    alex: { name: "Alex Vertretung", userId: "u-alex" },
    kim: { name: "Kim Eingeladen", userId: null },
  },
};

describe("the plan helpers of a serialized child", () => {
  it("names the regular people of a date, Vertretungen left out", () => {
    expect(regularPeopleOn(plan, "2024-11-25")).toEqual(["Sam Muster"]);
    expect(regularPeopleOn(plan, "2024-12-09")).toEqual(["Anna Beispiel"]);
    expect(regularPeopleOn(plan, "2024-12-10")).toEqual([]);
    expect(
      regularPeopleOn({ blocks: [base], people: {} }, "2024-11-25"),
    ).toEqual([]);
  });

  it("marks each Vertretung by the substitute's account and date, without accounts it cannot have", () => {
    expect(vertretungKeysOf(plan)).toEqual(new Set(["u-alex|2024-12-09"]));
    expect(vertretungKeysOf({ blocks: [base], people: {} })).toEqual(new Set());
  });
});
