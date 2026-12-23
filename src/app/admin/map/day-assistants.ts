import { childAssistantsOn, type SerializedChild } from "@/features/children";
import type { IsoDate } from "@/lib/dates";
import { holidayOn } from "@/lib/school-holiday";
import type { MapAssistant } from "./types";

/**
 * The Schulbegleiter the admin map shows with the child on `date`:
 * - nobody on a public or school holiday of the plan of the child's school,
 *   both ends included (#439): the child has no school that day, and direct
 *   work is refused on such a day, also a substitute's;
 * - otherwise who is planned that day (childAssistantsOn): the people of the
 *   Zuweisungen, less those a Vertretung replaces entirely, and the
 *   substitutes (#440), as in the child's calendar and the preselection of
 *   an admin's new entry.
 *
 * An empty list keeps the child off the map. Whether the child is absent
 * that day is the caller's check.
 */
export function assistantsOnDay(
  child: SerializedChild,
  date: IsoDate,
): MapAssistant[] {
  if (holidayOn(child.school?.holidays ?? [], date)) return [];
  return childAssistantsOn(child, date);
}
