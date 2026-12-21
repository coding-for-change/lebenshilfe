import "server-only";

import {
  addDays,
  parseIsoDate,
  startOfDayUtc,
  todayBerlinUtcMidnight,
  weekdayIndex,
  type IsoDate,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import {
  findAllAssignments,
  findAllSchedulesWithHolidayPlan,
  findAssignmentsByUserIds,
  findChildAbsencesInRange,
  findChildNames,
  findChildrenMissingSchweigepflicht,
  findChildWorkEventsInRange,
  findDataDateBounds,
  findSickEventsInRange,
  findVertretungenInRange,
  findWorkEventsForChildrenOnDates,
} from "./services";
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
import {
  presetPeriod,
  scheduleHorizon,
  type Period,
  type PeriodChoice,
} from "./period";

// Tolerance applied to BOOKED_HOURS_OVER_SCHEDULE: only flag when daily booked
// minutes exceed scheduled minutes by more than this. Covers the routine
// vor-/nachviertelstunde without spamming the queue.
const BOOKED_OVER_SCHEDULE_TOLERANCE_MIN = 30;

/**
 * A day of the period: a `YYYY-MM-DD` date, or a Date whose UTC day counts
 * (its time of day is ignored).
 */
type Day = Date | IsoDate;

function toDay(day: Day): Date {
  return typeof day === "string" ? parseIsoDate(day) : startOfDayUtc(day);
}

/** Today's Berlin date at `now`. */
function berlinToday(now: Date): IsoDate {
  return formatIsoDateUtc(todayBerlinUtcMidnight(now));
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ChildAssignment.weekday: Monday=0..Sunday=6.
const isoWeekday = weekdayIndex;

function timeToMin(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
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

/** The later of two days. */
function later(a: Date, b: Date): Date {
  return a.getTime() >= b.getTime() ? a : b;
}

/** The earlier of two days. */
function earlier(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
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
   * The days /admin/handlungsbedarf shows for what its URL asks for
   * (parsePeriodParams in period.ts), and today's Berlin date. A preset is
   * counted from today. "Gesamter Zeitraum" runs from the first to the last
   * day in the data (findDataDateBounds), up to the Stundenplan horizon when
   * there are blocks, and at least over the default period, so it never shows
   * less than the page does without a choice or than "Nächste 365 Tage".
   * Pass the result to the list methods below.
   */
  async resolvePeriod(
    choice: PeriodChoice,
    now: Date = new Date(),
  ): Promise<Period & { today: IsoDate }> {
    const today = berlinToday(now);
    if (choice.preset === null) {
      return { preset: null, from: choice.from, to: choice.to, today };
    }
    if (choice.preset !== "all") {
      return {
        preset: choice.preset,
        ...presetPeriod(choice.preset, today),
        today,
      };
    }
    const around = presetPeriod("around-7", today);
    const { days, scheduleBlocks } = await findDataDateBounds();
    // YYYY-MM-DD dates sort as text. A Stundenplan block is checked up to
    // the horizon, so with blocks the period reaches that far, as far as
    // "Nächste 365 Tage" does.
    const all = [
      around.from,
      around.to,
      ...days.map(formatIsoDateUtc),
      ...(scheduleBlocks > 0 ? [scheduleHorizon(today)] : []),
    ].sort();
    return { preset: "all", from: all[0], to: all[all.length - 1], today };
  },

  /**
   * Krankheits-Flags im [from, to]-Fenster (inklusive Endpunkt). Decken die
   * Top-Section auf /admin/handlungsbedarf ab. Every query is bounded by the
   * period, and each flag comes from a stored row, so a long period costs as
   * much as the rows it holds.
   */
  async listKrankheitFlags({
    from,
    to,
  }: {
    from: Day;
    to: Day;
  }): Promise<ProblemFlag[]> {
    const f = toDay(from);
    const t = toDay(to);

    const [sickEvents, absences, vertretungen] = await Promise.all([
      findSickEventsInRange(f, t),
      findChildAbsencesInRange(f, t),
      findVertretungenInRange(f, t),
    ]);

    const sickUserIds = Array.from(new Set(sickEvents.map((e) => e.userId)));
    const [assignments, conflictingWork] = await Promise.all([
      findAssignmentsByUserIds(sickUserIds),
      findWorkEventsForChildrenOnDates(
        absences.map((a) => ({ childId: a.childId, date: a.date })),
      ),
    ]);

    const coverageKey = new Set(
      vertretungen.map((v) => `${v.childId}|${isoDate(v.date)}`),
    );

    const assignmentsByUser = new Map<string, typeof assignments>();
    for (const a of assignments) {
      const arr = assignmentsByUser.get(a.userId) ?? [];
      arr.push(a);
      assignmentsByUser.set(a.userId, arr);
    }

    const sbSickFlags: SbSickNoSubstituteFlag[] = [];
    for (const ev of sickEvents) {
      const weekday = isoWeekday(ev.date);
      const dayAssignments =
        assignmentsByUser
          .get(ev.userId)
          ?.filter((a) => a.weekday === weekday) ?? [];

      // One flag per child and sick Schulbegleiter: their several blocks with
      // the child that weekday (e.g. morning and afternoon) are one item.
      // Another Schulbegleiter of the child that day is no cover (only a
      // Vertretung is), and their own sick day is an item of its own.
      const seen = new Set<string>();
      for (const a of dayAssignments) {
        if (seen.has(a.child.id)) continue;
        seen.add(a.child.id);
        if (coverageKey.has(`${a.child.id}|${isoDate(ev.date)}`)) continue;
        sbSickFlags.push({
          kind: "SB_SICK_NO_SUBSTITUTE",
          date: isoDate(ev.date),
          sbUserId: ev.userId,
          sbName: ev.user.name,
          childId: a.child.id,
          childName: `${a.child.firstName} ${a.child.lastName}`,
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

    // SUBSTITUTE_ALSO_SICK: ChildVertretung weist auf einen Vertreter, der am
    // gleichen Datum selbst SICK ist.
    const sickKey = new Set(
      sickEvents.map((e) => `${e.userId}|${isoDate(e.date)}`),
    );
    const substituteSickFlags: SubstituteAlsoSickFlag[] = [];
    const seenSubstitutePair = new Set<string>();
    for (const v of vertretungen) {
      const pairKey = `${v.childId}|${isoDate(v.date)}|${v.substituteUserId}`;
      if (seenSubstitutePair.has(pairKey)) continue;
      if (!sickKey.has(`${v.substituteUserId}|${isoDate(v.date)}`)) continue;
      seenSubstitutePair.add(pairKey);
      substituteSickFlags.push({
        kind: "SUBSTITUTE_ALSO_SICK",
        date: isoDate(v.date),
        childId: v.childId,
        childName: `${v.child.firstName} ${v.child.lastName}`,
        substituteUserId: v.substituteUserId,
        substituteName: v.substituteUser.name,
      });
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
   *
   * A Stundenplan block repeats every week, so its missing Schulbegleiter is
   * one item per block, checked from today (`now`, Berlin) to
   * SCHEDULE_HORIZON_DAYS after it, never on past days, and only on its own
   * weekday: a period of any length costs at most one step per week and
   * block.
   */
  async listOtherFlags(
    {
      from,
      to,
    }: {
      from: Day;
      to: Day;
    },
    now: Date = new Date(),
  ): Promise<ProblemFlag[]> {
    const f = toDay(from);
    const t = toDay(to);
    const today = parseIsoDate(berlinToday(now));
    const horizon = parseIsoDate(scheduleHorizon(berlinToday(now)));

    const [schedules, assignments, vertretungen, workEvents, missingSchweige] =
      await Promise.all([
        findAllSchedulesWithHolidayPlan(),
        findAllAssignments(),
        findVertretungenInRange(f, t),
        findChildWorkEventsInRange(f, t),
        findChildrenMissingSchweigepflicht(),
      ]);

    // assignedKey = `${childId}|${weekday}` for any (child, weekday) that has
    // at least one regular assignment.
    const assignedKey = new Set<string>();
    for (const a of assignments) {
      assignedKey.add(`${a.childId}|${a.weekday}`);
    }
    // covered (by Vertretung) for the day.
    const vertretungKey = new Set(
      vertretungen.map((v) => `${v.childId}|${isoDate(v.date)}`),
    );

    // Holiday ranges per child (collected from the school's HolidayPlan).
    const holidayRangesByChild = new Map<
      string,
      { startDate: Date; endDate: Date }[]
    >();
    for (const s of schedules) {
      if (holidayRangesByChild.has(s.childId)) continue;
      const ranges = s.child.school?.holidayPlan?.holidays ?? [];
      holidayRangesByChild.set(s.childId, ranges);
    }

    // SCHEDULE_BLOCK_UNASSIGNED: one item per block, with its open dates.
    // Only today and later (today's Zuweisungen say nothing about a past
    // day), up to the horizon, on the block's weekday: one step per week.
    const first = later(f, today);
    const last = earlier(t, horizon);
    const scheduleUnassignedFlags: ScheduleBlockUnassignedFlag[] = [];
    for (const s of schedules) {
      // An assignment on the weekday covers the block on every date.
      if (assignedKey.has(`${s.childId}|${s.weekday}`)) continue;
      const ranges = holidayRangesByChild.get(s.childId) ?? [];
      const dates: string[] = [];
      // The block's first weekday on or after `first`, then every 7 days.
      const offset = (s.weekday - isoWeekday(first) + 7) % 7;
      for (
        let d = addDays(first, offset);
        d.getTime() <= last.getTime();
        d = addDays(d, 7)
      ) {
        if (isInHoliday(d, ranges)) continue;
        if (vertretungKey.has(`${s.childId}|${isoDate(d)}`)) continue;
        dates.push(isoDate(d));
      }
      if (dates.length === 0) continue;
      scheduleUnassignedFlags.push({
        kind: "SCHEDULE_BLOCK_UNASSIGNED",
        date: dates[0],
        dates,
        weekday: s.weekday,
        childId: s.childId,
        childName: `${s.child.firstName} ${s.child.lastName}`,
        startTime: s.startTime,
        endTime: s.endTime,
      });
    }

    // BOOKED_HOURS_OVER_SCHEDULE
    // Sum scheduled minutes per (childId, weekday).
    const scheduledMinutesByChildWeekday = new Map<string, number>();
    const childNameById = new Map<string, string>();
    for (const s of schedules) {
      const key = `${s.childId}|${s.weekday}`;
      const min =
        (scheduledMinutesByChildWeekday.get(key) ?? 0) +
        (timeToMin(s.endTime) - timeToMin(s.startTime));
      scheduledMinutesByChildWeekday.set(key, min);
      childNameById.set(s.childId, `${s.child.firstName} ${s.child.lastName}`);
    }

    // Sum booked WORK minutes per (childId, date). Events without explicit
    // times can't contribute to a duration comparison, so they're skipped.
    const bookedMinutesByPair = new Map<string, number>();
    for (const w of workEvents) {
      if (!w.childId || !w.startTime || !w.endTime) continue;
      const key = `${w.childId}|${isoDate(w.date)}`;
      const min =
        (bookedMinutesByPair.get(key) ?? 0) +
        (timeToMin(w.endTime) - timeToMin(w.startTime));
      bookedMinutesByPair.set(key, min);
    }

    const overSchedule: Omit<BookedHoursOverScheduleFlag, "childName">[] = [];
    for (const [key, booked] of bookedMinutesByPair) {
      const [childId, dateIso] = key.split("|");
      const weekday = isoWeekday(new Date(`${dateIso}T00:00:00Z`));
      const scheduled =
        scheduledMinutesByChildWeekday.get(`${childId}|${weekday}`) ?? 0;
      if (booked - scheduled <= BOOKED_OVER_SCHEDULE_TOLERANCE_MIN) continue;
      overSchedule.push({
        kind: "BOOKED_HOURS_OVER_SCHEDULE",
        date: dateIso,
        childId,
        bookedMinutes: booked,
        scheduledMinutes: scheduled,
      });
    }
    // A child can have booked hours without any Schedule row (scheduled = 0):
    // name such a flagged child from the child itself.
    const unnamed = [
      ...new Set(
        overSchedule
          .map((flag) => flag.childId)
          .filter((id) => !childNameById.has(id)),
      ),
    ];
    for (const c of await findChildNames(unnamed)) {
      childNameById.set(c.id, `${c.firstName} ${c.lastName}`);
    }
    const overScheduleFlags: BookedHoursOverScheduleFlag[] = overSchedule.map(
      (flag) => ({
        ...flag,
        childName: childNameById.get(flag.childId) ?? flag.childId,
      }),
    );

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
