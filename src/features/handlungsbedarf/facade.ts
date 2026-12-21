import "server-only";

import {
  findChildAbsencesInRange,
  findChildrenMissingSchweigepflicht,
  findChildWorkEventsInRange,
  findPlanInRange,
  findSickEventsInRange,
  findWorkEventsForChildrenOnDates,
} from "./services";
import { planOn, type DayBlock } from "@/lib/block-plan";
import { formatIsoDateUtc } from "@/lib/utils";
import type {
  BookedHoursOverScheduleFlag,
  ChildAbsentInfoFlag,
  ChildAbsentWorkBookedFlag,
  MissingSchweigepflichtFlag,
  ProblemFlag,
  SbSickNoSubstituteFlag,
  ScheduleBlockUnassignedFlag,
  SubstituteAlsoSickFlag,
} from "./schemas";
import { upcomingWindow } from "./window";

// Tolerance applied to BOOKED_HOURS_OVER_SCHEDULE: only flag when daily booked
// minutes exceed scheduled minutes by more than this. Covers the routine
// vor-/nachviertelstunde without spamming the queue.
const BOOKED_OVER_SCHEDULE_TOLERANCE_MIN = 30;

function utcDateOnly(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function timeToMin(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function enumerateDates(from: Date, to: Date): Date[] {
  const out: Date[] = [];
  const cur = new Date(from.getTime());
  while (cur.getTime() <= to.getTime()) {
    out.push(new Date(cur.getTime()));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

function isInHoliday(
  date: Date,
  ranges: { startDate: Date; endDate: Date }[],
): boolean {
  for (const r of ranges) {
    if (
      date.getTime() >= r.startDate.getTime() &&
      date.getTime() <= r.endDate.getTime()
    ) {
      return true;
    }
  }
  return false;
}

/** The blocks planned on each date from `from` to `to`, by YYYY-MM-DD. */
function planOfDays(
  blocks: Parameters<typeof planOn>[0],
  from: Date,
  to: Date,
): Map<string, DayBlock[]> {
  const out = new Map<string, DayBlock[]>();
  for (const d of enumerateDates(from, to)) {
    const date = formatIsoDateUtc(d);
    out.set(date, planOn(blocks, date));
  }
  return out;
}

const sortByDateName = <T extends { date: string; childName: string }>(
  arr: T[],
): T[] =>
  arr.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.childName.localeCompare(b.childName),
  );

export const HandlungsbedarfFacade = {
  /**
   * The days /admin/handlungsbedarf shows: WINDOW_DAYS days from today's
   * Berlin date, today included (see window.ts). Pass the result to the list
   * methods below.
   */
  upcomingWindow,

  /**
   * Krankheits-Flags im [from, to]-Fenster (inklusive Endpunkt). Decken die
   * Top-Section auf /admin/handlungsbedarf ab.
   */
  async listKrankheitFlags({
    from,
    to,
  }: {
    from: Date;
    to: Date;
  }): Promise<ProblemFlag[]> {
    const f = utcDateOnly(from);
    const t = utcDateOnly(to);

    const [sickEvents, absences, plan] = await Promise.all([
      findSickEventsInRange(f, t),
      findChildAbsencesInRange(f, t),
      findPlanInRange(f, t),
    ]);
    const conflictingWork = await findWorkEventsForChildrenOnDates(
      absences.map((a) => ({ childId: a.childId, date: a.date })),
    );
    const days = planOfDays(plan.blocks, f, t);
    const childName = (childId: string) => {
      const c = plan.children.get(childId)!;
      return `${c.firstName} ${c.lastName}`;
    };

    // SB_SICK_NO_SUBSTITUTE, read from the Stundenplan of the day (#516):
    // a block the sick Schulbegleiter covers in the regular plan that day,
    // which no Vertretung covers. One flag per child and sick Schulbegleiter:
    // their several blocks with the child that day (e.g. morning and
    // afternoon) are one item. Another Schulbegleiter on the same block is
    // no cover (only a Vertretung is), and their own sick day is an item of
    // its own.
    const sbSickFlags: SbSickNoSubstituteFlag[] = [];
    for (const ev of sickEvents) {
      const date = isoDate(ev.date);
      const profileIds = [...plan.people.values()]
        .filter((p) => p.userId === ev.userId)
        .map((p) => p.id);
      const seen = new Set<string>();
      for (const day of days.get(date) ?? []) {
        if (seen.has(day.childId)) continue;
        if (!day.regularProfileIds.some((id) => profileIds.includes(id))) {
          continue;
        }
        const covered =
          day.isVertretung &&
          day.profileIds.some((id) => !profileIds.includes(id));
        if (covered) continue;
        seen.add(day.childId);
        sbSickFlags.push({
          kind: "SB_SICK_NO_SUBSTITUTE",
          date,
          sbUserId: ev.userId,
          sbName: ev.user.name,
          childId: day.childId,
          childName: childName(day.childId),
        });
      }
    }

    const workByKey = new Map<string, typeof conflictingWork>();
    for (const w of conflictingWork) {
      const k = `${w.childId}|${isoDate(w.date)}`;
      const arr = workByKey.get(k) ?? [];
      arr.push(w);
      workByKey.set(k, arr);
    }

    const conflictFlags: ChildAbsentWorkBookedFlag[] = [];
    const infoFlags: ChildAbsentInfoFlag[] = [];
    for (const ab of absences) {
      const key = `${ab.childId}|${isoDate(ab.date)}`;
      const conflicts = workByKey.get(key) ?? [];
      const childName = `${ab.child.firstName} ${ab.child.lastName}`;
      if (conflicts.length > 0) {
        for (const w of conflicts) {
          conflictFlags.push({
            kind: "CHILD_ABSENT_BUT_WORK_BOOKED",
            date: isoDate(ab.date),
            childId: ab.childId,
            childName,
            workEventId: w.id,
            workUserId: w.userId,
            workUserName: w.user.name,
            workStart: w.startTime,
            workEnd: w.endTime,
            absenceNote: ab.note,
          });
        }
      } else {
        infoFlags.push({
          kind: "CHILD_ABSENT_INFO",
          date: isoDate(ab.date),
          childId: ab.childId,
          childName,
          absenceNote: ab.note,
        });
      }
    }

    // SUBSTITUTE_ALSO_SICK: a Vertretung of a block (#516) names someone
    // who is sick on that date themselves.
    const sickKey = new Set(
      sickEvents.map((e) => `${e.userId}|${isoDate(e.date)}`),
    );
    const substituteSickFlags: SubstituteAlsoSickFlag[] = [];
    const seenSubstitutePair = new Set<string>();
    for (const [date, dayBlocks] of days) {
      for (const day of dayBlocks) {
        if (!day.isVertretung) continue;
        for (const profileId of day.profileIds) {
          if (day.regularProfileIds.includes(profileId)) continue;
          const person = plan.people.get(profileId);
          // A substitute whose invitation is still open has no account, so
          // no sick day either.
          if (!person?.userId) continue;
          const pairKey = `${day.childId}|${date}|${person.userId}`;
          if (seenSubstitutePair.has(pairKey)) continue;
          if (!sickKey.has(`${person.userId}|${date}`)) continue;
          seenSubstitutePair.add(pairKey);
          substituteSickFlags.push({
            kind: "SUBSTITUTE_ALSO_SICK",
            date,
            childId: day.childId,
            childName: childName(day.childId),
            substituteUserId: person.userId,
            substituteName: person.name,
          });
        }
      }
    }

    return [
      ...sortByDateName(sbSickFlags),
      ...sortByDateName(substituteSickFlags),
      ...sortByDateName(conflictFlags),
      ...sortByDateName(infoFlags),
    ];
  },

  /**
   * Restliche problematische Fälle im Fenster (Stundenplan ohne SB, gebuchte
   * Stunden > Stundenplan) + statische Flags wie fehlende Schweigepflicht
   * (date-unabhängig, deshalb ohne Window-Bezug).
   */
  async listOtherFlags({
    from,
    to,
  }: {
    from: Date;
    to: Date;
  }): Promise<ProblemFlag[]> {
    const f = utcDateOnly(from);
    const t = utcDateOnly(to);

    const [plan, workEvents, missingSchweige] = await Promise.all([
      findPlanInRange(f, t),
      findChildWorkEventsInRange(f, t),
      findChildrenMissingSchweigepflicht(),
    ]);
    const days = planOfDays(plan.blocks, f, t);

    // SCHEDULE_BLOCK_UNASSIGNED, per block and date (#516): a block of the
    // Stundenplan valid that day that nobody covers that day (neither the
    // regular plan nor a Vertretung), outside the holidays of the child's
    // school.
    const scheduleUnassignedFlags: ScheduleBlockUnassignedFlag[] = [];
    for (const [date, dayBlocks] of days) {
      for (const day of dayBlocks) {
        if (day.profileIds.length > 0) continue;
        const child = plan.children.get(day.childId)!;
        if (isInHoliday(new Date(`${date}T00:00:00Z`), child.holidays)) {
          continue;
        }
        scheduleUnassignedFlags.push({
          kind: "SCHEDULE_BLOCK_UNASSIGNED",
          date,
          childId: day.childId,
          childName: `${child.firstName} ${child.lastName}`,
          startTime: day.startTime,
          endTime: day.endTime,
        });
      }
    }

    // BOOKED_HOURS_OVER_SCHEDULE
    // Planned minutes per (childId, date): the blocks of that day (#516).
    const scheduledMinutesByChildDate = new Map<string, number>();
    const childNameById = new Map<string, string>();
    for (const [date, dayBlocks] of days) {
      for (const day of dayBlocks) {
        const key = `${day.childId}|${date}`;
        scheduledMinutesByChildDate.set(
          key,
          (scheduledMinutesByChildDate.get(key) ?? 0) +
            (timeToMin(day.endTime) - timeToMin(day.startTime)),
        );
      }
    }
    for (const [childId, c] of plan.children) {
      childNameById.set(childId, `${c.firstName} ${c.lastName}`);
    }

    // Sum booked WORK minutes per (childId, date). Events without explicit
    // times can't contribute to a duration comparison, so they're skipped.
    // Also backfill child names from WORK events: a child can have booked hours
    // without any Schedule row (scheduled = 0), and would otherwise fall back to
    // the raw childId when flagged below.
    const bookedMinutesByPair = new Map<string, number>();
    for (const w of workEvents) {
      if (!w.childId || !w.startTime || !w.endTime) continue;
      if (w.child && !childNameById.has(w.childId)) {
        childNameById.set(
          w.childId,
          `${w.child.firstName} ${w.child.lastName}`,
        );
      }
      const key = `${w.childId}|${isoDate(w.date)}`;
      const min =
        (bookedMinutesByPair.get(key) ?? 0) +
        (timeToMin(w.endTime) - timeToMin(w.startTime));
      bookedMinutesByPair.set(key, min);
    }

    const overScheduleFlags: BookedHoursOverScheduleFlag[] = [];
    for (const [key, booked] of bookedMinutesByPair) {
      const [childId, dateIso] = key.split("|");
      const scheduled = scheduledMinutesByChildDate.get(key) ?? 0;
      if (booked - scheduled <= BOOKED_OVER_SCHEDULE_TOLERANCE_MIN) continue;
      overScheduleFlags.push({
        kind: "BOOKED_HOURS_OVER_SCHEDULE",
        date: dateIso,
        childId,
        childName: childNameById.get(childId) ?? childId,
        bookedMinutes: booked,
        scheduledMinutes: scheduled,
      });
    }

    // MISSING_SCHWEIGEPFLICHT (static, no date)
    const missingSchweigeFlags: MissingSchweigepflichtFlag[] = missingSchweige
      .map((c) => ({
        kind: "MISSING_SCHWEIGEPFLICHT" as const,
        childId: c.id,
        childName: `${c.firstName} ${c.lastName}`,
      }))
      .sort((a, b) => a.childName.localeCompare(b.childName));

    return [
      ...sortByDateName(scheduleUnassignedFlags),
      ...sortByDateName(overScheduleFlags),
      ...missingSchweigeFlags,
    ];
  },
};
