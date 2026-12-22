import { match } from "ts-pattern";
import { shiftTime, timeToMinutes } from "@/lib/dates";

export type QuarterHourHint = { label: string; billed: string };

/** Which quarter hours apply: before the start, after the end. */
export type QuarterHours = { before: boolean; after: boolean };

type TimeSpan = { startTime: string; endTime: string };

/**
 * The quarter hours that one block of a child's day gets. The export adds
 * them once per day, never per block: the Vorviertelstunde before the day's
 * earliest start, the Nachviertelstunde after its latest end. So an approved
 * quarter hour goes only to a block that holds that end of the day.
 * `dayBlocks` are all of the day's blocks, `block` among them.
 */
export function quarterHoursOfBlock(
  approved: QuarterHours,
  dayBlocks: readonly TimeSpan[],
  block: TimeSpan,
): QuarterHours {
  const start = timeToMinutes(block.startTime);
  const end = timeToMinutes(block.endTime);
  return {
    before:
      approved.before &&
      dayBlocks.every((b) => timeToMinutes(b.startTime) >= start),
    after:
      approved.after && dayBlocks.every((b) => timeToMinutes(b.endTime) <= end),
  };
}

/**
 * Display-only Vor-/Nachviertelstunde hint: the label plus the billed span (the
 * raw time widened by ±15 on each approved side). Null when neither side
 * applies. The stored time is never changed — this is purely for display.
 */
export function quarterHourHint(
  before: boolean,
  after: boolean,
  start: string,
  end: string,
): QuarterHourHint | null {
  return match({ before, after })
    .with({ before: true, after: true }, () => ({
      label: "Vor- & Nachviertelstunde",
      billed: `${shiftTime(start, -15)}–${shiftTime(end, 15)}`,
    }))
    .with({ before: true, after: false }, () => ({
      label: "Vorviertelstunde",
      billed: `ab ${shiftTime(start, -15)}`,
    }))
    .with({ before: false, after: true }, () => ({
      label: "Nachviertelstunde",
      billed: `bis ${shiftTime(end, 15)}`,
    }))
    .otherwise(() => null);
}
