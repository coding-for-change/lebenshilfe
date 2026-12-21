import "server-only";

import {
  findAssignmentSourcesInRange,
  findScheduleSourcesInRange,
  findChildAbsencesInRange,
  findChildrenMissingSchweigepflicht,
  findChildWorkEventsInRange,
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
import { upcomingWindow } from "./window";
import { resolveRange, resolveRangeDays } from "@/lib/schedule";
import { resolveAssignmentRange } from "@/lib/assignments";
import { intersectSpans, type Span } from "@/lib/calendar-fill";
import { formatIsoDateUtc } from "@/lib/utils";

/**
 * Stundenplan blocks of every child on every date of the range (the date's
 * own Stundenplan, else the weekly plan version in effect), with the child's
 * name and school holidays. Resolution via the shared `@/lib/schedule`.
 */
async function datedSchedulesWithHolidays(from: Date, to: Date) {
  const { children, plans, days } = await findScheduleSourcesInRange(from, to);
  const sources = children.map((c) => ({
    childId: c.id,
    versions: plans
      .filter((p) => p.childId === c.id)
      .map((p) => ({
        id: p.id,
        validFrom: formatIsoDateUtc(p.validFrom),
        blocks: p.blocks,
      })),
    days: days
      .filter((d) => d.childId === c.id)
      .map((d) => ({ date: formatIsoDateUtc(d.date), blocks: d.blocks })),
  }));
  const fromIso = formatIsoDateUtc(from);
  const toIso = formatIsoDateUtc(to);
  return {
    children: children.map((c) => ({
      id: c.id,
      name: `${c.firstName} ${c.lastName}`,
      holidays: c.school?.holidayPlan?.holidays ?? [],
    })),
    blocks: resolveRange(sources, fromIso, toIso),
    /** Every child and date with a Stundenplan, also without blocks. */
    days: resolveRangeDays(sources, fromIso, toIso),
  };
}

/**
 * Zuweisung windows of every child on every date of the range (the version
 * in effect, or that Schulbegleiter's change of the date), with the
 * Schulbegleiter's account and the child's name. Optionally only of some
 * accounts. Resolution via the shared `@/lib/assignments`.
 */
async function datedAssignments(from: Date, to: Date, userIds?: string[]) {
  const { plans, days } = await findAssignmentSourcesInRange(from, to, userIds);
  type Row = (typeof plans)[number] | (typeof days)[number];
  const pairs = new Map<string, Row>();
  for (const row of [...plans, ...days]) {
    pairs.set(`${row.childId}|${row.profileId}`, row);
  }
  const slots = resolveAssignmentRange(
    [...pairs.values()].map((pair) => ({
      childId: pair.childId,
      profileId: pair.profileId,
      versions: plans
        .filter(
          (p) => p.childId === pair.childId && p.profileId === pair.profileId,
        )
        .map((p) => ({
          id: p.id,
          validFrom: formatIsoDateUtc(p.validFrom),
          blocks: p.blocks,
        })),
      days: days
        .filter(
          (d) => d.childId === pair.childId && d.profileId === pair.profileId,
        )
        .map((d) => ({ date: formatIsoDateUtc(d.date), blocks: d.blocks })),
    })),
    formatIsoDateUtc(from),
    formatIsoDateUtc(to),
  );
  return slots.map((slot) => {
    const pair = pairs.get(`${slot.childId}|${slot.profileId}`)!;
    return {
      ...slot,
      userId: pair.profile.userId,
      childName: `${pair.child.firstName} ${pair.child.lastName}`,
    };
  });
}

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

    const [sickEvents, absences, vertretungen] = await Promise.all([
      findSickEventsInRange(f, t),
      findChildAbsencesInRange(f, t),
      findVertretungenInRange(f, t),
    ]);

    const sickUserIds = Array.from(new Set(sickEvents.map((e) => e.userId)));
    const [slots, schedules, conflictingWork] = await Promise.all([
      datedAssignments(f, t, sickUserIds),
      datedSchedulesWithHolidays(f, t),
      findWorkEventsForChildrenOnDates(
        absences.map((a) => ({ childId: a.childId, date: a.date })),
      ),
    ]);

    // Who is replaced per (child, date): a Vertretung covers the
    // Schulbegleiter it names; an older one without a name covers everyone.
    const replacedByChildDate = new Map<string, Set<string | null>>();
    for (const v of vertretungen) {
      const key = `${v.childId}|${isoDate(v.date)}`;
      const replaced = replacedByChildDate.get(key) ?? new Set();
      replaced.add(v.replacedProfileId);
      replacedByChildDate.set(key, replaced);
    }
    const isReplaced = (childId: string, date: string, profileId: string) => {
      const replaced = replacedByChildDate.get(`${childId}|${date}`);
      return !!replaced && (replaced.has(null) || replaced.has(profileId));
    };
    // The child's Stundenplan of a date, where it has one.
    const scheduleByChildDate = new Map(
      schedules.days.map((d) => [
        `${d.childId}|${d.date}`,
        d.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
      ]),
    );

    // Zuweisung windows per (account, date, child).
    const windows = new Map<
      string,
      { childId: string; childName: string; profileId: string; spans: Span[] }
    >();
    for (const s of slots) {
      if (!s.userId) continue;
      const key = `${s.userId}|${s.date}|${s.childId}`;
      const entry = windows.get(key) ?? {
        childId: s.childId,
        childName: s.childName,
        profileId: s.profileId,
        spans: [],
      };
      entry.spans.push({ start: s.start, end: s.end });
      windows.set(key, entry);
    }

    const sbSickFlags: SbSickNoSubstituteFlag[] = [];
    for (const ev of sickEvents) {
      const date = isoDate(ev.date);
      for (const [key, w] of windows) {
        if (!key.startsWith(`${ev.userId}|${date}|`)) continue;
        if (isReplaced(w.childId, date, w.profileId)) continue;
        // Nothing to cover when the child's Stundenplan that date lies
        // outside the Zuweisung (or there is no school). Without any
        // Stundenplan the Zuweisung alone counts.
        const schedule = scheduleByChildDate.get(`${w.childId}|${date}`);
        if (schedule && intersectSpans(w.spans, schedule).length === 0) {
          continue;
        }
        sbSickFlags.push({
          kind: "SB_SICK_NO_SUBSTITUTE",
          date,
          sbUserId: ev.userId,
          sbName: ev.user.name,
          childId: w.childId,
          childName: w.childName,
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

    const [dated, slots, vertretungen, workEvents, missingSchweige] =
      await Promise.all([
        datedSchedulesWithHolidays(f, t),
        datedAssignments(f, t),
        findVertretungenInRange(f, t),
        findChildWorkEventsInRange(f, t),
        findChildrenMissingSchweigepflicht(),
      ]);

    // assignedKey = `${childId}|${date}` for any child with a Zuweisung
    // window that date.
    const assignedKey = new Set(slots.map((s) => `${s.childId}|${s.date}`));
    // covered (by Vertretung) for the day.
    const vertretungKey = new Set(
      vertretungen.map((v) => `${v.childId}|${isoDate(v.date)}`),
    );

    const childById = new Map(dated.children.map((c) => [c.id, c]));

    // SCHEDULE_BLOCK_UNASSIGNED — per date, from the Stundenplan of that date
    // (weekly plan version in effect, or the date's own Stundenplan).
    const scheduleUnassignedFlags: ScheduleBlockUnassignedFlag[] = [];
    // Scheduled minutes per (childId, date), for BOOKED_HOURS_OVER_SCHEDULE.
    const scheduledMinutesByChildDate = new Map<string, number>();
    const childNameById = new Map<string, string>();
    for (const b of dated.blocks) {
      const child = childById.get(b.childId);
      if (!child) continue;
      childNameById.set(b.childId, child.name);
      const key = `${b.childId}|${b.date}`;
      scheduledMinutesByChildDate.set(
        key,
        (scheduledMinutesByChildDate.get(key) ?? 0) +
          (timeToMin(b.endTime) - timeToMin(b.startTime)),
      );
      const day = new Date(`${b.date}T00:00:00Z`);
      if (isInHoliday(day, child.holidays)) continue;
      if (assignedKey.has(key)) continue;
      if (vertretungKey.has(key)) continue;
      scheduleUnassignedFlags.push({
        kind: "SCHEDULE_BLOCK_UNASSIGNED",
        date: b.date,
        childId: b.childId,
        childName: child.name,
        startTime: b.startTime,
        endTime: b.endTime,
      });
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
