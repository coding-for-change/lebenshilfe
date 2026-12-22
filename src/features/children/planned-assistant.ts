import { isValidIsoDate } from "@/lib/dates";
import { resolveDay } from "@/lib/schedule";
import type {
  SerializedAssignmentSource,
  SerializedVertretung,
} from "./serialize";

/**
 * What the rule reads of a child's plan: its Zuweisungen per Schulbegleiter
 * (versions and changed dates, resolved per date as `assignmentsOn` does), and
 * who covers whom on which date (YYYY-MM-DD) by a Vertretung. A
 * SerializedChild is one.
 */
export type ChildPlan = {
  assignmentSources: readonly Pick<
    SerializedAssignmentSource,
    "profileId" | "versions" | "days"
  >[];
  vertretungen: readonly Pick<
    SerializedVertretung,
    "substituteProfileId" | "replacedProfileId" | "date"
  >[];
};

/** A person the form offers, by profile id; one whose invitation is open can't be picked. */
type OfferedPerson = { id: string; invitationOpen?: boolean };

/**
 * The Schulbegleiter an admin's new entry for the child starts with: the
 * person the child's plan names for `date`, or null when the plan names
 * nobody, or more than one person.
 *
 * 1. The people planned that day: those the child's Zuweisungen name for the
 *    date (the version in effect, or the date's own change), less those a
 *    Vertretung replaces, plus their substitutes, as in the child's
 *    calendar. A Vertretung without a replaced person (stored before
 *    Vertretungen named one) replaces everyone that day.
 * 2. Exactly one person that day: that person. The date is the calendar
 *    date, never the device's clock.
 * 3. Several different people that day (a morning and an afternoon with
 *    different people, two substitutes): nobody.
 * 4. No valid date, or nobody planned that day: the child's only
 *    Schulbegleiter across all its Zuweisungen (any version or changed date
 *    with a window), if it has exactly one.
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
    const vertretungen = plan.vertretungen.filter((v) => v.date === date);
    const replacesAll = vertretungen.some((v) => v.replacedProfileId === null);
    const replaced = new Set(vertretungen.map((v) => v.replacedProfileId));
    const people = distinct([
      ...plan.assignmentSources
        .filter(
          (source) =>
            resolveDay(source.versions, source.days, date).blocks.length > 0,
        )
        .map((source) => source.profileId)
        .filter((id) => !replacesAll && !replaced.has(id)),
      ...vertretungen.map((v) => v.substituteProfileId),
    ]);
    if (people.length > 0) return onlyOne(people);
  }
  return onlyOne(
    distinct(
      plan.assignmentSources
        .filter(
          (source) =>
            source.versions.some((v) => v.blocks.length > 0) ||
            source.days.some((d) => d.blocks.length > 0),
        )
        .map((source) => source.profileId),
    ),
  );
}

function distinct(ids: string[]): string[] {
  return [...new Set(ids)];
}

function onlyOne(ids: string[]): string | null {
  return ids.length === 1 ? ids[0] : null;
}
