// Weekly fixtures for the Schulbegleiter's components, which since #516 get
// their plan by date (the server reads the Stundenplan valid on each date).
// A component test describes a regular week; these expand it to every date
// from 2026 to 2027, the years the tests use.
import { addIsoDays, isoWeekday } from "@/lib/block-plan";
import type { IsoDate } from "@/lib/dates";
import type {
  AssignmentsByDate,
  PlannedBlock,
} from "@/features/timesheet/weekday";

const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

const FIRST: IsoDate = "2026-01-01";
const LAST: IsoDate = "2027-12-31";

function* dates(): Generator<IsoDate> {
  for (let d = FIRST; d <= LAST; d = addIsoDays(d, 1)) yield d;
}

/** The children of each weekday, on every date of that weekday. */
export function assignmentsOnWeekdays(
  weekly: Partial<Record<WeekdayKey, string[]>>,
): AssignmentsByDate {
  const out: AssignmentsByDate = {};
  for (const date of dates()) {
    const children = weekly[WEEKDAY_KEYS[isoWeekday(date)]];
    if (children && children.length > 0) out[date] = [...children];
  }
  return out;
}

/** Weekly blocks (Mon = 0), on every date of their weekday. */
export function blocksOnWeekdays(
  blocks: {
    id: string;
    childId: string;
    weekday: number;
    startTime: string;
    endTime: string;
  }[],
): PlannedBlock[] {
  const out: PlannedBlock[] = [];
  for (const date of dates()) {
    for (const b of blocks) {
      if (b.weekday !== isoWeekday(date)) continue;
      out.push({
        id: `${b.id}@${date}`,
        blockId: b.id,
        childId: b.childId,
        date,
        startTime: b.startTime,
        endTime: b.endTime,
      });
    }
  }
  return out;
}
