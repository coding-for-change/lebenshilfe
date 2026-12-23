import { parseIsoDate, weekdayIndex, type IsoDate } from "@/lib/dates";
import { holidayOn, type SchoolHoliday } from "@/lib/school-holiday";
import type { MapAssistant } from "./types";

/** What the map reads of a child's plan. A SerializedChild is one. */
export type ChildDayPlan = {
  /** The child's school with the holidays of its plan, or null. */
  school: { holidays: readonly SchoolHoliday[] } | null;
  /** The Zuweisungen: weekday Monday = 0 … Sunday = 6. */
  assignments: readonly {
    profileId: string;
    userName: string;
    weekday: number;
    startTime: string;
    endTime: string;
  }[];
  /** The Vertretungen: one per block, `date` as `YYYY-MM-DD`. */
  vertretungen: readonly {
    substituteProfileId: string;
    substituteUserName: string;
    date: string;
    startTime: string;
    endTime: string;
  }[];
};

/**
 * The Schulbegleiter the admin map shows with the child on `date`, one per
 * planned block:
 * - nobody on a public or school holiday of the plan of the child's school,
 *   both ends included (#439): the child has no school that day, and direct
 *   work is refused on such a day, also a substitute's;
 * - the substitutes of the Vertretungen on that date, in place of the
 *   Zuweisungen (#440), as the child's calendar and the preselection of an
 *   admin's new entry read the plan;
 * - otherwise the people of the Zuweisungen on the date's weekday, taken
 *   from the calendar date, not the device's clock.
 *
 * An empty list keeps the child off the map. Whether the child is absent
 * that day is the caller's check.
 */
export function assistantsOnDay(
  child: ChildDayPlan,
  date: IsoDate,
): MapAssistant[] {
  if (holidayOn(child.school?.holidays ?? [], date)) return [];

  const vertretungen = child.vertretungen.filter((v) => v.date === date);
  if (vertretungen.length > 0) {
    return vertretungen.map((v) => ({
      profileId: v.substituteProfileId,
      name: v.substituteUserName,
      startTime: v.startTime,
      endTime: v.endTime,
    }));
  }

  const weekday = weekdayIndex(parseIsoDate(date));
  return child.assignments
    .filter((a) => a.weekday === weekday)
    .map((a) => ({
      profileId: a.profileId,
      name: a.userName,
      startTime: a.startTime,
      endTime: a.endTime,
    }));
}
