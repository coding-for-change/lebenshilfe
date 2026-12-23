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
  findChildrenMissingSchweigepflicht,
  findChildrenWithWorkInRange,
  findChildWorkEventsInRange,
  findDataDateBounds,
  findSickEventsInRange,
  findUserNames,
  findVertretungenInRange,
  findWorkEventsForChildrenOnDates,
} from "./services";
import type {
  ChildAbsentInfoFlag,
  TimeSpan,
  ChildAbsentWorkBookedFlag,
  MissingSchweigepflichtFlag,
  ProblemFlag,
  SbSickNoSubstituteFlag,
  ScheduleBlockUnassignedFlag,
  SubstituteAlsoSickFlag,
  TwoSchulbegleiterAtOnceFlag,
  WorkOutsideScheduleFlag,
} from "./schemas";
import {
  presetPeriod,
  scheduleHorizon,
  type Period,
  type PeriodChoice,
} from "./period";
import {
  findTwoAtOnce,
  findWorkOutsideSchedule,
  type DirectWork,
} from "./work-checks";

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

/**
 * Text in code point order: for `YYYY-MM-DD` dates, "HH:MM" times and ids,
 * where it is the right order and much faster than localeCompare.
 */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * By date and child name, then the child (two children of the same name),
 * then `then`, which orders two items of one child on one day.
 */
const sortByDateName = <
  T extends { date: string; childName: string; childId: string },
>(
  arr: T[],
  then?: (a: T, b: T) => number,
): T[] =>
  arr.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.childName.localeCompare(b.childName) ||
      byText(a.childId, b.childId) ||
      (then?.(a, b) ?? 0),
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
      findAssignmentsByUserIds(sickUserIds, f, t),
      findWorkEventsForChildrenOnDates(
        absences.map((a) => ({ childId: a.childId, date: a.date })),
      ),
    ]);

    const coverageKey = new Set(
      vertretungen.map((v) => `${v.childId}|${isoDate(v.date)}`),
    );
    const absentKey = new Set(
      absences.map((a) => `${a.childId}|${isoDate(a.date)}`),
    );
    // A child who needs nobody that day needs no cover (#437), so neither a
    // missing nor a sick substitute is an item: the child is reported sick
    // itself (its absence is an item of its own below), or its school is off
    // (today's school and its plan, as for the Zuweisungen).
    const needsNobody = (
      childId: string,
      date: Date,
      school: {
        holidayPlan: { holidays: { startDate: Date; endDate: Date }[] } | null;
      } | null,
    ) =>
      absentKey.has(`${childId}|${isoDate(date)}`) ||
      isInHoliday(date, school?.holidayPlan?.holidays ?? []);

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
        if (needsNobody(a.child.id, ev.date, a.child.school)) continue;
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

    // SUBSTITUTE_ALSO_SICK: the substitute of a Vertretung is sick that day
    // themselves, and the child needs someone that day (needsNobody).
    const sickKey = new Set(
      sickEvents.map((e) => `${e.userId}|${isoDate(e.date)}`),
    );
    const substituteSickFlags: SubstituteAlsoSickFlag[] = [];
    const seenSubstitutePair = new Set<string>();
    for (const v of vertretungen) {
      const pairKey = `${v.childId}|${isoDate(v.date)}|${v.substituteUserId}`;
      if (seenSubstitutePair.has(pairKey)) continue;
      if (!sickKey.has(`${v.substituteUserId}|${isoDate(v.date)}`)) continue;
      if (needsNobody(v.childId, v.date, v.child.school)) continue;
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
      ...sortByDateName(
        sbSickFlags,
        (a, b) =>
          a.sbName.localeCompare(b.sbName) || byText(a.sbUserId, b.sbUserId),
      ),
      ...sortByDateName(
        substituteSickFlags,
        (a, b) =>
          a.substituteName.localeCompare(b.substituteName) ||
          byText(a.substituteUserId, b.substituteUserId),
      ),
      ...sortByDateName(
        conflictFlags,
        (a, b) =>
          byText(a.workStart ?? "", b.workStart ?? "") ||
          byText(a.workEnd ?? "", b.workEnd ?? "") ||
          a.workUserName.localeCompare(b.workUserName) ||
          byText(a.workEventId, b.workEventId),
      ),
      // One sick day per child and day.
      ...sortByDateName(infoFlags),
    ];
  },

  /**
   * Restliche problematische Fälle im Fenster (Stundenplan ohne SB, Einsatz
   * außerhalb des Stundenplans, zwei Schulbegleiter gleichzeitig beim Kind) +
   * statische Flags wie fehlende Schweigepflicht (date-unabhängig, deshalb
   * ohne Window-Bezug).
   *
   * A Stundenplan block repeats every week, so its missing Schulbegleiter is
   * one item per block, checked from today (`now`, Berlin) to
   * SCHEDULE_HORIZON_DAYS after it, never on past days, and only on its own
   * weekday: a period of any length costs at most one step per week and
   * block. The checks of the direct work (work-checks.ts) read each live
   * entry of the period once, and today's Stundenplan, whose past versions
   * are not kept.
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

    const [
      schedules,
      assignments,
      vertretungen,
      workEvents,
      workChildren,
      missingSchweige,
    ] = await Promise.all([
      findAllSchedulesWithHolidayPlan(),
      findAllAssignments(),
      findVertretungenInRange(f, t),
      findChildWorkEventsInRange(f, t),
      findChildrenWithWorkInRange(f, t),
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

    // WORK_OUTSIDE_SCHEDULE and TWO_SCHULBEGLEITER_AT_ONCE (work-checks.ts):
    // the live direct work of the period, against today's Stundenplan.
    const work: DirectWork[] = workEvents.flatMap((w) =>
      w.childId
        ? [
            {
              id: w.id,
              childId: w.childId,
              userId: w.userId,
              date: isoDate(w.date),
              startTime: w.startTime,
              endTime: w.endTime,
            },
          ]
        : [],
    );
    const blocksByChildWeekday = new Map<string, TimeSpan[]>();
    for (const s of schedules) {
      const key = `${s.childId}|${s.weekday}`;
      const blocks = blocksByChildWeekday.get(key) ?? [];
      blocks.push({ startTime: s.startTime, endTime: s.endTime });
      blocksByChildWeekday.set(key, blocks);
    }
    const childById = new Map(
      workChildren.map((c) => [
        c.id,
        {
          name: `${c.firstName} ${c.lastName}`,
          holidays: (c.school?.holidayPlan?.holidays ?? []).map((h) => ({
            name: h.name,
            startDate: isoDate(h.startDate),
            endDate: isoDate(h.endDate),
          })),
        },
      ]),
    );
    // A period has far fewer days than entries: each day's weekday once.
    const weekdayByDate = new Map<string, number>();
    const weekdayOf = (date: string) => {
      let weekday = weekdayByDate.get(date);
      if (weekday === undefined) {
        weekday = isoWeekday(parseIsoDate(date));
        weekdayByDate.set(date, weekday);
      }
      return weekday;
    };
    const outside = findWorkOutsideSchedule(
      work,
      (childId, date) =>
        blocksByChildWeekday.get(`${childId}|${weekdayOf(date)}`) ?? [],
      (childId) => childById.get(childId)?.holidays ?? [],
    );
    const atOnce = findTwoAtOnce(work);

    const userIds = new Set([
      ...outside.map((o) => o.entry.userId),
      ...atOnce.flatMap((a) => a.userIds),
    ]);
    const userNameById = new Map(
      (await findUserNames([...userIds])).map((u) => [u.id, u.name]),
    );
    const userName = (id: string) => userNameById.get(id) ?? id;
    const childName = (id: string) => childById.get(id)?.name ?? id;

    const outsideFlags: WorkOutsideScheduleFlag[] = outside
      .map(({ entry, plan, minutesOutside }) => ({
        kind: "WORK_OUTSIDE_SCHEDULE" as const,
        date: entry.date,
        childId: entry.childId,
        childName: childName(entry.childId),
        workEventId: entry.id,
        sbUserId: entry.userId,
        sbName: userName(entry.userId),
        startTime: entry.startTime,
        endTime: entry.endTime,
        minutesOutside,
        plan,
      }))
      .sort(
        (a, b) =>
          byText(a.date, b.date) ||
          a.childName.localeCompare(b.childName) ||
          byText(a.startTime, b.startTime) ||
          byText(a.endTime, b.endTime) ||
          a.sbName.localeCompare(b.sbName) ||
          byText(a.workEventId, b.workEventId),
      );

    const atOnceFlags: TwoSchulbegleiterAtOnceFlag[] = atOnce
      .map(({ childId, date, userIds: pair, sharedTime }) => {
        const [first, second] = pair
          .map((userId) => ({ userId, name: userName(userId) }))
          .sort(
            (a, b) =>
              a.name.localeCompare(b.name) || byText(a.userId, b.userId),
          );
        return {
          kind: "TWO_SCHULBEGLEITER_AT_ONCE" as const,
          date,
          childId,
          childName: childName(childId),
          schulbegleiter: [first, second] as [typeof first, typeof second],
          sharedTime,
        };
      })
      .sort(
        (a, b) =>
          byText(a.date, b.date) ||
          a.childName.localeCompare(b.childName) ||
          byText(a.sharedTime[0].startTime, b.sharedTime[0].startTime) ||
          a.schulbegleiter[0].name.localeCompare(b.schulbegleiter[0].name) ||
          a.schulbegleiter[1].name.localeCompare(b.schulbegleiter[1].name) ||
          byText(a.childId, b.childId) ||
          byText(a.schulbegleiter[0].userId, b.schulbegleiter[0].userId) ||
          byText(a.schulbegleiter[1].userId, b.schulbegleiter[1].userId),
      );

    // MISSING_SCHWEIGEPFLICHT (static, no date)
    const missingSchweigeFlags: MissingSchweigepflichtFlag[] = missingSchweige
      .map((c) => ({
        kind: "MISSING_SCHWEIGEPFLICHT" as const,
        childId: c.id,
        childName: `${c.firstName} ${c.lastName}`,
      }))
      // Two children of the same name keep the query's order
      // (CHILD_NAME_ORDER).
      .sort((a, b) => a.childName.localeCompare(b.childName));

    return [
      ...sortByDateName(
        scheduleUnassignedFlags,
        (a, b) =>
          byText(a.startTime, b.startTime) || byText(a.endTime, b.endTime),
      ),
      ...outsideFlags,
      ...atOnceFlags,
      ...missingSchweigeFlags,
    ];
  },
};
