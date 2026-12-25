import { MONTHS_LONG, addDays, parseIsoDate } from "@/lib/dates";
import { coverageOn, type ChildPlanSources } from "@/lib/assignments";
import { formatIsoDateUtc } from "@/lib/utils";

// What a Schulbegleiter was planned to do in a month they handed over to the
// teacher stays as it was: a change of the child's plan that would change it
// is refused (ChildrenFacade, keepingHandedOverMonths).

/** A month a Schulbegleiter handed over. */
export type HandedOverMonth = {
  profileId: string;
  name: string;
  year: number;
  month: number; // 1-12
};

/** The dates of the month that the change reaches. */
function datesReached(
  { year, month }: HandedOverMonth,
  scope: { date: string } | { from: string },
): string[] {
  const dates: string[] = [];
  const first = new Date(Date.UTC(year, month - 1, 1));
  for (let d = first; d.getUTCMonth() === month - 1; d = addDays(d, 1)) {
    const date = formatIsoDateUtc(d);
    if ("date" in scope ? date === scope.date : date >= scope.from) {
      dates.push(date);
    }
  }
  return dates;
}

/**
 * What the plan says the person does on a date, comparable as text. The
 * substitute of a Vertretung with nothing to cover is not there.
 */
function plannedOn(plan: ChildPlanSources, profileId: string, date: string) {
  return JSON.stringify(
    coverageOn(plan, date)
      .coverers.filter((c) => c.profileId === profileId && !c.empty)
      .map((c) => [
        c.role,
        c.spans.map((s) => [s.start, s.end]),
        c.timeUnknown,
        c.vertretung?.replacedProfileId ?? null,
      ])
      .sort(),
  );
}

/** The handed-over months in which `after` plans the person differently. */
export function changedHandedOverMonths(
  months: HandedOverMonth[],
  scope: { date: string } | { from: string },
  before: ChildPlanSources,
  after: ChildPlanSources,
): HandedOverMonth[] {
  return months.filter((month) =>
    datesReached(month, scope).some(
      (date) =>
        plannedOn(before, month.profileId, date) !==
        plannedOn(after, month.profileId, date),
    ),
  );
}

/** Why the change is refused, naming who handed over which month. */
export function handedOverRefusal(
  months: HandedOverMonth[],
  scope: { date: string } | { from: string },
): string {
  const named = months.map(
    (m) => `${m.name}: ${MONTHS_LONG[m.month - 1]} ${m.year}`,
  );
  return (
    `Nicht gespeichert: Die Änderung betrifft einen Monat, der bereits an die Lehrkraft übergeben und gesperrt ist (${named.join("; ")}).` +
    ("from" in scope ? " Bitte ein späteres Datum wählen." : "")
  );
}

/** Whether a change can reach a month that may be handed over (one that is over). */
export function reachesPastMonth(
  scope: { date: string } | { from: string },
  todayIso: string,
): boolean {
  const start = "date" in scope ? scope.date : scope.from;
  return parseIsoDate(start) < parseIsoDate(`${todayIso.slice(0, 7)}-01`);
}
