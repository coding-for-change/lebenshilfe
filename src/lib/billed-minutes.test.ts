import { describe, expect, it } from "vitest";
import { blocksOf, mergeOwnOverlaps } from "./billed-minutes";

// mergeOwnOverlaps() on its own. The Kostenträger export gives it a day's
// entries sorted by start (src/features/kostentraeger-export/billing.test.ts
// tests the export); other callers need not, so the order must not matter.

const entry = (userId: string, startTime: string, endTime: string) => ({
  userId,
  startTime,
  endTime,
});

/** The merged blocks as "<who> <start>–<end>", in the order they stand. */
const spans = (entries: ReturnType<typeof entry>[]) =>
  mergeOwnOverlaps(blocksOf(entries)).map(
    (block) => `${block.event.userId} ${block.start}–${block.end}`,
  );

describe("mergeOwnOverlaps", () => {
  it.each([
    {
      order: "the earlier one listed first",
      entries: [entry("sam", "08:00", "10:00"), entry("sam", "10:00", "12:00")],
      merged: ["sam 08:00–10:00", "sam 10:00–12:00"],
    },
    {
      order: "the later one listed first",
      entries: [entry("sam", "10:00", "12:00"), entry("sam", "08:00", "10:00")],
      merged: ["sam 10:00–12:00", "sam 08:00–10:00"],
    },
  ])(
    "keeps two blocks of one Schulbegleiter that only touch apart, $order",
    ({ entries, merged }) => {
      expect(spans(entries)).toEqual(merged);
    },
  );

  it.each([
    {
      order: "the earlier one listed first",
      entries: [entry("sam", "08:00", "10:01"), entry("sam", "10:00", "12:00")],
    },
    {
      order: "the later one listed first",
      entries: [entry("sam", "10:00", "12:00"), entry("sam", "08:00", "10:01")],
    },
  ])(
    "merges two blocks of one Schulbegleiter that overlap by a minute into one, $order",
    ({ entries }) => {
      expect(spans(entries)).toEqual(["sam 08:00–12:00"]);
    },
  );
});
