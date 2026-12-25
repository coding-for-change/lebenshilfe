import { isValidIsoDate } from "@/lib/dates";
import { coverageOn, toCoverVertretung } from "@/lib/assignments";
import type { SerializedChild } from "./serialize";

/**
 * What the rule reads of a child's plan: its Zuweisungen per Schulbegleiter,
 * its Stundenplan and its Vertretungen. A SerializedChild is one.
 */
export type ChildPlan = Pick<
  SerializedChild,
  "assignmentSources" | "schedulePlans" | "scheduleDays"
> & {
  vertretungen: Pick<
    SerializedChild["vertretungen"][number],
    | "id"
    | "date"
    | "replacedProfileId"
    | "substituteProfileId"
    | "startTime"
    | "endTime"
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
 *    date (the version in effect, or the date's own change), less those
 *    whose whole time Vertretungen take over, plus the substitutes, as in
 *    the child's calendar.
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

/**
 * The profiles planned with the child on a date, each once. `withoutTime`
 * keeps those who have nothing to do then, on a day without lessons or as
 * the substitute of a Vertretung with nothing to cover (any more): the
 * preselection of an admin's new entry still names them.
 */
function plannedPeople(
  plan: ChildPlan,
  date: string,
  { withoutTime }: { withoutTime: boolean },
): string[] {
  const { coverers } = coverageOn(
    {
      schedule: { versions: plan.schedulePlans, days: plan.scheduleDays },
      assignments: plan.assignmentSources,
      vertretungen: plan.vertretungen.map((v) => ({
        ...toCoverVertretung(v),
        date: v.date,
      })),
    },
    date,
  );
  return distinct(
    coverers
      .filter(
        (c) =>
          !c.replaced && (withoutTime || c.timeUnknown || c.spans.length > 0),
      )
      .map((c) => c.profileId),
  );
}

function plannedPerson(plan: ChildPlan, date: string): string | null {
  if (isValidIsoDate(date)) {
    const people = plannedPeople(plan, date, { withoutTime: true });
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

/**
 * Who is planned to be with the child on a date, each once: the people
 * assigned whom no Vertretung replaces entirely, and the substitutes, less
 * those with nothing to do: a Vertretung with nothing left to cover (decided
 * 2026-12-24), or no lessons at their time. Without any Stundenplan their
 * time isn't known, and they stay.
 */
export function childAssistantsOn(
  child: SerializedChild,
  dateIso: string,
): { profileId: string; name: string }[] {
  const names = new Map([
    ...child.assignmentSources.map((s) => [s.profileId, s.userName] as const),
    ...child.vertretungen.map(
      (v) => [v.substituteProfileId, v.substituteUserName] as const,
    ),
  ]);
  return plannedPeople(child, dateIso, { withoutTime: false }).map(
    (profileId) => ({
      profileId,
      name: names.get(profileId) ?? "",
    }),
  );
}

function distinct(ids: string[]): string[] {
  return [...new Set(ids)];
}

function onlyOne(ids: string[]): string | null {
  return ids.length === 1 ? ids[0] : null;
}
