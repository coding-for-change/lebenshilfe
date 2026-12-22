import { isValidIsoDate, parseIsoDate, weekdayIndex } from "@/lib/dates";
import type { SerializedAssignment, SerializedVertretung } from "./serialize";

/**
 * What the rule reads of a child's plan: who its Zuweisungen name on which
 * weekday (Monday = 0 … Sunday = 6, as `ChildAssignment.weekday` stores it),
 * and who covers which date (YYYY-MM-DD) by a Vertretung. A SerializedChild
 * is one.
 */
export type ChildPlan = {
  assignments: readonly Pick<SerializedAssignment, "profileId" | "weekday">[];
  vertretungen: readonly Pick<
    SerializedVertretung,
    "substituteProfileId" | "date"
  >[];
};

/** A person the form offers, by profile id; one whose invitation is open can't be picked. */
type OfferedPerson = { id: string; invitationOpen?: boolean };

/**
 * The Schulbegleiter an admin's new entry for the child starts with: the
 * person the child's plan names for `date`, or null when the plan names
 * nobody, or more than one person.
 *
 * 1. A Vertretung on the date: its substitute. It replaces the Zuweisungen of
 *    that day, as in the child's calendar.
 * 2. Otherwise the person of the child's Zuweisungen on the date's weekday.
 *    The weekday is the calendar date's, never the device's clock.
 * 3. Several different people that day (a morning and an afternoon with
 *    different people, two substitutes): nobody.
 * 4. No valid date, or nobody planned that day: the child's only
 *    Schulbegleiter across all its Zuweisungen, if it has exactly one.
 * 5. (The form's part, TabHistory) The person follows the date until the
 *    admin chooses one in the list: a click or Enter on a name, also on the
 *    person shown. An edit keeps the entry's own person.
 * 6. Only a person the form offers and lets the admin pick (`offered`):
 *    nobody else, and nobody instead.
 *
 * Decided 2026-12-22 (DECISIONS.md, "An admin's new entry starts with the
 * planned Schulbegleiter").
 */
export function plannedSchoolAssistant(
  plan: ChildPlan,
  date: string,
  offered: readonly OfferedPerson[],
): string | null {
  const person = plannedPerson(plan, date);
  if (person === null) return null;
  const option = offered.find((o) => o.id === person);
  return option && !option.invitationOpen ? person : null;
}

function plannedPerson(plan: ChildPlan, date: string): string | null {
  if (isValidIsoDate(date)) {
    const substitutes = distinct(
      plan.vertretungen
        .filter((v) => v.date === date)
        .map((v) => v.substituteProfileId),
    );
    if (substitutes.length > 0) return onlyOne(substitutes);

    const weekday = weekdayIndex(parseIsoDate(date));
    const assigned = distinct(
      plan.assignments
        .filter((a) => a.weekday === weekday)
        .map((a) => a.profileId),
    );
    if (assigned.length > 0) return onlyOne(assigned);
  }
  return onlyOne(distinct(plan.assignments.map((a) => a.profileId)));
}

function distinct(ids: string[]): string[] {
  return [...new Set(ids)];
}

function onlyOne(ids: string[]): string | null {
  return ids.length === 1 ? ids[0] : null;
}
