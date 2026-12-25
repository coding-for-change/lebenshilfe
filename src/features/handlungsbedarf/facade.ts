import "server-only";

import {
  parseIsoDate,
  startOfDayUtc,
  todayBerlinUtcMidnight,
  type IsoDate,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { resolveRange, resolveRangeDays } from "@/lib/schedule";
import {
  coverDay,
  resolveAssignmentRange,
  toCoverVertretung,
  type CoverVertretung,
  type TimeWindow,
} from "@/lib/assignments";
import { spanMinutes, subtractSpans, type Span } from "@/lib/calendar-fill";
import {
  findAssignmentSourcesInRange,
  findChildAbsencesInRange,
  findChildrenMissingSchweigepflicht,
  findChildrenWithWorkInRange,
  findChildWorkEventsInRange,
  findDataDateBounds,
  findReportedVertretungenInRange,
  findScheduleSourcesInRange,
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

/** Monday=0..Sunday=6 of a YYYY-MM-DD date. */
function weekdayOfIso(date: string): number {
  return (parseIsoDate(date).getUTCDay() + 6) % 7;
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
        weekday: p.weekday,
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
 * accounts or profiles. Resolution via the shared `@/lib/assignments`.
 */
async function datedAssignments(
  from: Date,
  to: Date,
  only?: { userIds: string[] } | { profileIds: string[] },
) {
  const { plans, days } = await findAssignmentSourcesInRange(from, to, only);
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
          weekday: p.weekday,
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
      school: pair.child.school,
    };
  });
}

/**
 * The times someone reported a Vertretung for, per child and date
 * (`childId|date`): they count as cover, like a planned Vertretung.
 */
async function reportedCover(from: Date, to: Date) {
  const cover = new Map<string, Span[]>();
  for (const r of await findReportedVertretungenInRange(from, to)) {
    if (!r.startTime || !r.endTime) continue;
    const key = `${r.childId}|${isoDate(r.date)}`;
    const spans = cover.get(key) ?? [];
    spans.push({ start: r.startTime, end: r.endTime });
    cover.set(key, spans);
  }
  return cover;
}

/** Vertretungen per child and date (`childId|date`), for `coverDay`. */
function coverByChildDate(
  rows: Awaited<ReturnType<typeof findVertretungenInRange>>,
) {
  const byKey = new Map<string, CoverVertretung[]>();
  for (const v of rows) {
    const key = `${v.childId}|${isoDate(v.date)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), toCoverVertretung(v)]);
  }
  return byKey;
}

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

    const [sickEvents, absences, vertretungen, reported] = await Promise.all([
      findSickEventsInRange(f, t),
      findChildAbsencesInRange(f, t),
      findVertretungenInRange(f, t),
      reportedCover(f, t),
    ]);

    const sickUserIds = Array.from(new Set(sickEvents.map((e) => e.userId)));
    const [slots, schedules, conflictingWork] = await Promise.all([
      datedAssignments(f, t, { userIds: sickUserIds }),
      datedSchedulesWithHolidays(f, t),
      findWorkEventsForChildrenOnDates(
        absences.map((a) => ({ childId: a.childId, date: a.date })),
      ),
    ]);

    const vertretungenOn = coverByChildDate(vertretungen);
    // The child's Stundenplan of a date, where it has one.
    const scheduleByChildDate = new Map(
      schedules.days.map((d) => [
        `${d.childId}|${d.date}`,
        {
          blocks: d.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
        },
      ]),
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

    // Zuweisung windows per (account, date, child).
    const windows = new Map<
      string,
      {
        childId: string;
        childName: string;
        school: (typeof slots)[number]["school"];
        profileId: string;
        slots: (TimeWindow & { profileId: string })[];
      }
    >();
    for (const s of slots) {
      if (!s.userId) continue;
      const key = `${s.userId}|${s.date}|${s.childId}`;
      const entry = windows.get(key) ?? {
        childId: s.childId,
        childName: s.childName,
        school: s.school,
        profileId: s.profileId,
        slots: [],
      };
      entry.slots.push({
        profileId: s.profileId,
        start: s.start,
        end: s.end,
      });
      windows.set(key, entry);
    }

    const sbSickFlags: SbSickNoSubstituteFlag[] = [];
    for (const ev of sickEvents) {
      const date = isoDate(ev.date);
      for (const [key, w] of windows) {
        if (!key.startsWith(`${ev.userId}|${date}|`)) continue;
        if (needsNobody(w.childId, ev.date, w.school)) continue;
        const childDate = `${w.childId}|${date}`;
        const [own] = coverDay({
          schedule: scheduleByChildDate.get(childDate) ?? null,
          slots: w.slots,
          vertretungen: vertretungenOn.get(childDate) ?? [],
        }).coverers;
        // Nothing left to cover: Vertretungen, planned or reported, take
        // over all of their time, or the child's Stundenplan that date lies
        // outside the Zuweisung (or there is no school). Without any
        // Stundenplan the Zuweisung alone counts.
        const reportedThen = reported.get(childDate) ?? [];
        const left = subtractSpans(own.spans, reportedThen);
        const unknownLeft = own.timeUnknown && reportedThen.length === 0;
        if (left.length === 0 && !unknownLeft) continue;
        sbSickFlags.push({
          kind: "SB_SICK_NO_SUBSTITUTE",
          date,
          sbUserId: ev.userId,
          sbName: ev.user.name,
          sbProfileId: w.profileId,
          childId: w.childId,
          childName: w.childName,
          open:
            left.length > 0 &&
            (own.takenOver.length > 0 ||
              spanMinutes(left) < spanMinutes(own.spans))
              ? left
              : null,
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

    // SUBSTITUTE_ALSO_SICK: one per Vertretung whose substitute is sick on its
    // date, when the child needs someone that day (needsNobody).
    const sickKey = new Set(
      sickEvents.map((e) => `${e.userId}|${isoDate(e.date)}`),
    );
    const substituteSickFlags: SubstituteAlsoSickFlag[] = [];
    const bySickSubstitute = vertretungen.filter((v) =>
      sickKey.has(`${v.substituteUserId}|${isoDate(v.date)}`),
    );
    const replacedSlots = await datedAssignments(f, t, {
      profileIds: [
        ...new Set(bySickSubstitute.map((v) => v.replacedProfileId)),
      ],
    });
    for (const v of bySickSubstitute) {
      if (needsNobody(v.childId, v.date, v.child.school)) continue;
      // A Vertretung that covers nothing (any more), such as on a day whose
      // lessons were removed, needs no other substitute.
      const date = isoDate(v.date);
      const covering = coverDay({
        schedule: scheduleByChildDate.get(`${v.childId}|${date}`) ?? null,
        slots: replacedSlots.filter(
          (s) => s.childId === v.childId && s.date === date,
        ),
        vertretungen: [toCoverVertretung(v)],
      }).coverers.find((c) => c.vertretung);
      if (covering?.empty) continue;
      substituteSickFlags.push({
        kind: "SUBSTITUTE_ALSO_SICK",
        date: isoDate(v.date),
        childId: v.childId,
        childName: `${v.child.firstName} ${v.child.lastName}`,
        substituteUserId: v.substituteUserId,
        substituteName: v.substituteUser.name,
        vertretungId: v.id,
        replacedProfileId: v.replacedProfileId,
        replacedName: v.replacedProfile.name,
        startTime: v.startTime,
        endTime: v.endTime,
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
   * A Stundenplan block without Zuweisung is one item per block (child,
   * weekday and times) with its open dates, checked from today (`now`,
   * Berlin) to SCHEDULE_HORIZON_DAYS after it, never on past days. Each date
   * is resolved as the calendar does it: the Stundenplan and Zuweisungen in
   * effect that date (`@/lib/schedule`, `@/lib/assignments`). The checks of
   * the direct work (work-checks.ts) read each live entry of the period once,
   * against the Stundenplan of its own date.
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

    const [inPeriod, workEvents, workChildren, missingSchweige] =
      await Promise.all([
        datedSchedulesWithHolidays(f, t),
        findChildWorkEventsInRange(f, t),
        findChildrenWithWorkInRange(f, t),
        findChildrenMissingSchweigepflicht(),
      ]);

    // SCHEDULE_BLOCK_UNASSIGNED: one item per open time (child, weekday,
    // times) with its dates, from today on up to the horizon. Open is the
    // part of a Stundenplan block no Zuweisung and no Vertretung, planned or
    // reported, covers, outside the school holidays. Who is sick still counts
    // here: SB_SICK_NO_SUBSTITUTE has that.
    const first = later(f, today);
    const last = earlier(t, horizon);
    const scheduleUnassignedFlags: ScheduleBlockUnassignedFlag[] = [];
    if (first.getTime() <= last.getTime()) {
      const [planned, slots, vertretungen, reported] = await Promise.all([
        datedSchedulesWithHolidays(first, last),
        datedAssignments(first, last),
        findVertretungenInRange(first, last),
        reportedCover(first, last),
      ]);
      const slotsOn = new Map<string, typeof slots>();
      for (const slot of slots) {
        const key = `${slot.childId}|${slot.date}`;
        slotsOn.set(key, [...(slotsOn.get(key) ?? []), slot]);
      }
      const vertretungenOn = coverByChildDate(vertretungen);
      const childById = new Map(planned.children.map((c) => [c.id, c]));
      const blocksOn = new Map<string, Span[]>();
      for (const b of planned.blocks) {
        const key = `${b.childId}|${b.date}`;
        const span = { start: b.startTime, end: b.endTime };
        blocksOn.set(key, [...(blocksOn.get(key) ?? []), span]);
      }
      // Who is there is decided for the whole day, as in the calendar: a
      // Vertretung with nothing left to cover that day covers no block.
      const coveredOn = new Map<string, Span[]>();
      const coveredOf = (key: string) => {
        let covered = coveredOn.get(key);
        if (!covered) {
          covered = coverDay({
            schedule: { blocks: blocksOn.get(key) ?? [] },
            slots: slotsOn.get(key) ?? [],
            vertretungen: vertretungenOn.get(key) ?? [],
            reported: reported.get(key),
          }).covered;
          coveredOn.set(key, covered);
        }
        return covered;
      };
      const byBlock = new Map<string, ScheduleBlockUnassignedFlag>();
      for (const b of planned.blocks) {
        const child = childById.get(b.childId);
        if (!child) continue;
        const key = `${b.childId}|${b.date}`;
        if (isInHoliday(parseIsoDate(b.date), child.holidays)) continue;
        const open = subtractSpans(
          [{ start: b.startTime, end: b.endTime }],
          coveredOf(key),
        );
        const weekday = weekdayOfIso(b.date);
        for (const { start, end } of open) {
          const blockKey = `${b.childId}|${weekday}|${start}|${end}`;
          const flag = byBlock.get(blockKey);
          if (flag) {
            flag.dates.push(b.date);
            continue;
          }
          byBlock.set(blockKey, {
            kind: "SCHEDULE_BLOCK_UNASSIGNED",
            date: b.date,
            dates: [b.date],
            weekday,
            childId: b.childId,
            childName: child.name,
            startTime: start,
            endTime: end,
          });
        }
      }
      for (const flag of byBlock.values()) {
        flag.dates.sort(byText);
        flag.date = flag.dates[0];
        scheduleUnassignedFlags.push(flag);
      }
    }

    // WORK_OUTSIDE_SCHEDULE and TWO_SCHULBEGLEITER_AT_ONCE (work-checks.ts):
    // the live direct work of the period, against the Stundenplan of its date.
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
    // The Stundenplan of each child and date of the period.
    const blocksByChildDate = new Map<string, TimeSpan[]>();
    for (const b of inPeriod.blocks) {
      const key = `${b.childId}|${b.date}`;
      const blocks = blocksByChildDate.get(key) ?? [];
      blocks.push({ startTime: b.startTime, endTime: b.endTime });
      blocksByChildDate.set(key, blocks);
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
    const outside = findWorkOutsideSchedule(
      work,
      (childId, date) => blocksByChildDate.get(`${childId}|${date}`) ?? [],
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

    const outsideFlags: WorkOutsideScheduleFlag[] = sortByDateName(
      outside.map(({ entry, plan, minutesOutside }) => ({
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
      })),
      (a, b) =>
        byText(a.startTime, b.startTime) ||
        byText(a.endTime, b.endTime) ||
        a.sbName.localeCompare(b.sbName) ||
        byText(a.workEventId, b.workEventId),
    );

    const atOnceFlags: TwoSchulbegleiterAtOnceFlag[] = sortByDateName(
      atOnce.map(({ childId, date, userIds: pair, sharedTime }) => {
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
      }),
      (a, b) =>
        byText(a.sharedTime[0].startTime, b.sharedTime[0].startTime) ||
        a.schulbegleiter[0].name.localeCompare(b.schulbegleiter[0].name) ||
        a.schulbegleiter[1].name.localeCompare(b.schulbegleiter[1].name) ||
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
