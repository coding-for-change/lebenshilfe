import { describe, expect, it } from "vitest";
import { splitInHundredths } from "./shares";

// The split of the auffüllen target between the "Pro Schulbegleiter" sheets
// (decided 2026-12-21): whole hundredths of an hour by the largest
// remainder, ties to the earlier slot (the sheet order). Every expected value
// is worked out by hand in the comment next to it.

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe("splitInHundredths", () => {
  it("splits 10 h in three equal parts as 3,34 + 3,33 + 3,33, the extra hundredth to the first", () => {
    // 1000 / 3 = 333 rest 1 each; 1 hundredth left over, equal remainders:
    // the first slot gets it.
    expect(splitInHundredths(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(splitInHundredths(1000, [60, 60, 60])).toEqual([334, 333, 333]);
  });

  it("splits 10 h 2 : 3 : 4 as 2,22 + 3,33 + 4,45", () => {
    // 1000 × 2/9 = 222 rest 2/9, × 3/9 = 333 rest 3/9, × 4/9 = 444 rest
    // 4/9. 1 left over, to the largest remainder (4/9).
    expect(splitInHundredths(1000, [2, 3, 4])).toEqual([222, 333, 445]);
    // The same in minutes logged: 120 : 180 : 240.
    expect(splitInHundredths(1000, [120, 180, 240])).toEqual([222, 333, 445]);
  });

  it("gives equal remainders to the earlier slots, whatever their weights", () => {
    // 1000 × 1/4 = 250 rest 0, 1000 × 1/4 = 250 rest 0: no rest. 1001 in
    // four equal parts: 250 rest 1/4 each, 1 left over: the first.
    expect(splitInHundredths(1001, [1, 1, 1, 1])).toEqual([251, 250, 250, 250]);
    // 1002: 2 left over, the first two.
    expect(splitInHundredths(1002, [1, 1, 1, 1])).toEqual([251, 251, 250, 250]);
    // 5 in 1 : 2 : 1 : 2 (sum 6): 0 rest 5/6, 1 rest 4/6, 0 rest 5/6, 1 rest
    // 4/6. 5 − 2 = 3 left over: both 5/6 remainders (slots 1 and 3), then
    // the earlier 4/6 (slot 2), not the later one (slot 4).
    expect(splitInHundredths(5, [1, 2, 1, 2])).toEqual([1, 2, 1, 1]);
  });

  it("splits between many Schulbegleiter, and the shares still add up", () => {
    // 1000 in seven equal parts: 142 rest 6/7 each, 1000 − 994 = 6 left
    // over: the first six get 143, the last 142.
    expect(splitInHundredths(1000, Array(7).fill(1))).toEqual([
      143, 143, 143, 143, 143, 143, 142,
    ]);
    // 12 different weights, minutes logged in a month.
    const weights = [37, 125, 240, 61, 1, 900, 333, 77, 19, 450, 2, 600];
    const shares = splitInHundredths(4567, weights);
    expect(sum(shares)).toBe(4567);
    // Each share is its exact share rounded down or up, never further off.
    const total = sum(weights);
    shares.forEach((share, slot) => {
      const exact = (4567 * weights[slot]) / total;
      expect(share).toBeGreaterThanOrEqual(Math.floor(exact));
      expect(share).toBeLessThanOrEqual(Math.ceil(exact));
    });
  });

  it("leaves a total that divides evenly as it is", () => {
    // 600 in 1 : 1 is 300 each; 1000 in 3 : 1 is 750 and 250; no rest.
    expect(splitInHundredths(600, [1, 1])).toEqual([300, 300]);
    expect(splitInHundredths(1000, [180, 60])).toEqual([750, 250]);
    expect(splitInHundredths(225, [60])).toEqual([225]);
  });

  it("gives nothing to a slot with weight 0, also when hundredths are left over", () => {
    // 400 in 60 : 0 is 400 and 0. 1001 in 1 : 0 : 1: 500 rest 1/2, 0 rest
    // 0, 500 rest 1/2; the hundredth goes to the first slot with a rest.
    expect(splitInHundredths(400, [60, 0])).toEqual([400, 0]);
    expect(splitInHundredths(1001, [1, 0, 1])).toEqual([501, 0, 500]);
  });

  it("splits a total of 0 as 0 each", () => {
    expect(splitInHundredths(0, [1, 2, 3])).toEqual([0, 0, 0]);
  });

  it("refuses what it cannot split in whole numbers", () => {
    // Hours instead of hundredths, a weight that is not whole, no weight
    // at all, a negative value, and numbers too big to count exactly.
    expect(() => splitInHundredths(3.34, [1, 1])).toThrow(RangeError);
    expect(() => splitInHundredths(1000, [1.5, 1])).toThrow(RangeError);
    expect(() => splitInHundredths(1000, [0, 0])).toThrow(RangeError);
    expect(() => splitInHundredths(1000, [])).toThrow(RangeError);
    expect(() => splitInHundredths(-1, [1])).toThrow(RangeError);
    expect(() => splitInHundredths(1000, [-1, 2])).toThrow(RangeError);
    expect(() => splitInHundredths(Number.MAX_SAFE_INTEGER, [1, 1])).toThrow(
      RangeError,
    );
  });
});
