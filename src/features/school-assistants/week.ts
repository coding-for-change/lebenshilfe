import {
  entryOnlyRanges,
  fillPlanBlock,
  overlaps,
  subtractSpans,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import { pastUntilFor } from "@/lib/calendar-fill";
import { TIME_UNKNOWN, type PartlyOutside } from "@/lib/assignments";
import { weekdayOfIso } from "@/lib/schedule";
import { holidayTitle } from "@/components/calendar/holiday-title";
import type { SerializedSchoolAssistantWeek } from "./serialize";

/**
 * Week model of the admin's calendar of one Schulbegleiter,
 * with the same look as the child calendar (`@/lib/calendar-fill`):
 * - planned: one block per Zuweisung (or Vertretung) and Stundenplan block,
 *   the time the shared cover rules (`@/lib/assignments`) give this
 *   Schulbegleiter with each child, with the child's name;
 * - the child's Stundenplan of the day, faint behind (`lessons`);
 * - their weekly Zuweisung where a change for that day took it away, as a
 *   ghost to add back (`ghosts`, decided 2026-12-24);
 * - entries outside the planned time are separate violet boxes (Überstunden).
 * Nothing is planned for a child on its holidays or sick days, or when
 * someone else covers it; those show as chips in the day header (icon and
 * the child's name). When the Schulbegleiter is sick, the day is warm grey
 * and their blocks stay, greyed out; time they recorded all the same keeps
 * its colour.
 */

export type SbEntry = Span & {
  id: string;
  signed: boolean;
  indirect: boolean;
  note: string | null;
};

export type SbPlanBox = Span & {
  key: string;
  /** The planned part; the box may be longer with joined Überstunden. */
  plan: Span;
  childId: string;
  childName: string;
  schoolName: string | null;
  fills: Fill[];
  entries: SbEntry[];
  vertretung: boolean;
  /**
   * The Schulbegleiter is sick that day: nothing is planned ("Geplant" 0),
   * the block only shows what the day would have been.
   */
  sbSick: boolean;
  /**
   * Their Zuweisung windows behind the block that reach beyond the
   * Stundenplan, shortened later: marked "teilweise außerhalb des
   * Stundenplans", so nothing is cut without a mark. None for a Vertretung.
   */
  partlyOutside: PartlyOutside[];
};

export type SbExtraBox = Span & {
  key: string;
  childId: string;
  childName: string;
  entries: SbEntry[];
};

/** A chip of the day head: short `text`, the full wording in `title`. */
export type SbNote = {
  kind: "holiday" | "sick" | "replaced" | "self-sick" | "time-unknown";
  text: string;
  title: string;
};

/** A child's Stundenplan block, faint behind the day's blocks. */
export type SbLesson = Span & { key: string; childName: string };

/** Their weekly Zuweisung time a change for that day took away. */
export type SbGhost = Span & {
  key: string;
  childId: string;
  childName: string;
};

export type SbDay = {
  date: string;
  weekday: number;
  planBoxes: SbPlanBox[];
  extraBoxes: SbExtraBox[];
  lessons: SbLesson[];
  ghosts: SbGhost[];
  notes: SbNote[];
  /**
   * The children who are sick that day, so "Neue Zuweisung" says up front
   * that their Stundenplan can't be changed (it shows the chip already).
   */
  sickChildIds: string[];
  /**
   * Column tint: the Schulbegleiter is sick ("sbSick", warm grey), or every
   * child of the day has holidays. A sick child is only a chip: there may be
   * others that day.
   */
  tint: "holiday" | "sbSick" | null;
};

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * A block on the Schulbegleiter's own sick day: the time without an entry
 * in grey, and time they recorded all the same as Überstunden ("+"), since
 * nothing was planned that day (decided by the developer 2026-12-24), so
 * the totals add up and the admin sees it.
 */
const sickDayFills = (fills: Fill[]): Fill[] =>
  fills.map((f) =>
    f.kind === "planUnassigned"
      ? { ...f, kind: "greyedOut" }
      : f.kind === "planEntry"
        ? { ...f, kind: "entryOnly" }
        : f,
  );

export function buildSchoolAssistantWeek(
  data: SerializedSchoolAssistantWeek,
  now: { todayIso: string; nowMin: number },
): SbDay[] {
  const sickDates = new Set(data.sickDates);
  const days: SbDay[] = [];

  for (let i = 0; i < 7; i++) {
    const date = addDaysIso(data.weekStart, i);
    const weekday = weekdayOfIso(date);
    const selfSick = sickDates.has(date);
    const pastUntil = pastUntilFor(date, now.todayIso, now.nowMin);
    const day: SbDay = {
      date,
      weekday,
      planBoxes: [],
      extraBoxes: [],
      lessons: [],
      ghosts: [],
      sickChildIds: [],
      notes: selfSick
        ? [
            {
              kind: "self-sick",
              text: "Schulbegleiter krank",
              title: "Schulbegleiter krank",
            },
          ]
        : [],
      tint: null,
    };
    // Why each child of the day has nothing planned (for the column tint).
    const reasons: ("holiday" | "sick" | "replaced" | "planned")[] = [];

    for (const child of data.children) {
      // Not planned with the child today: only entries may show, as entries
      // without Stundenplan.
      const planDay = child.days.find((d) => d.date === date);
      const holiday = child.holidays.find(
        (h) => date >= h.startDate && date <= h.endDate,
      );
      const absent = child.absenceDates.includes(date);
      if (absent) day.sickChildIds.push(child.id);
      // Only their weekly time, taken away for this day: nothing planned.
      const onlyGhost =
        planDay !== undefined &&
        planDay.planned.length === 0 &&
        !planDay.replaced &&
        !planDay.timeUnknown;
      if (planDay && !onlyGhost) {
        if (absent) {
          day.notes.push({
            kind: "sick",
            text: child.name,
            title: `Kind krank: ${child.name}`,
          });
          reasons.push("sick");
        } else if (holiday) {
          day.notes.push({
            kind: "holiday",
            text: child.name,
            title: `${holidayTitle(holiday)}: ${child.name}`,
          });
          reasons.push("holiday");
        } else if (planDay.replaced) {
          day.notes.push({
            kind: "replaced",
            text: `${child.name}: vertreten`,
            title: `${child.name}: vertreten`,
          });
          reasons.push("replaced");
        } else {
          reasons.push("planned");
          if (planDay.timeUnknown) {
            day.notes.push({
              kind: "time-unknown",
              text: `${child.name}: ${TIME_UNKNOWN}`,
              title: `${child.name}: ${TIME_UNKNOWN}`,
            });
          }
        }
      }
      if (planDay && !absent && !holiday) {
        for (const l of planDay.lessons) {
          day.lessons.push({
            key: `${child.id}:lesson:${l.start}`,
            start: l.start,
            end: l.end,
            childName: child.name,
          });
        }
        for (const g of planDay.regular) {
          day.ghosts.push({
            key: `${child.id}:ghost:${g.start}`,
            start: g.start,
            end: g.end,
            childId: child.id,
            childName: child.name,
          });
        }
      }

      const planned = planDay && !absent && !holiday ? planDay.planned : [];
      // Someone else reported a Vertretung for part of the planned time: that
      // part is covered, unless the Schulbegleiter recorded it as well.
      const ownEntries = data.entries
        .filter((e) => e.childId === child.id && e.date === date)
        .map((e) => ({ start: e.startTime, end: e.endTime }));
      const coveredByOthers = subtractSpans(
        child.reported
          .filter((r) => r.date === date)
          .map((r) => ({ start: r.startTime, end: r.endTime })),
        ownEntries,
      );
      const stillPlanned = planned.flatMap((p) =>
        subtractSpans([{ start: p.start, end: p.end }], coveredByOthers).map(
          (span) => ({ ...span, vertretung: p.vertretung }),
        ),
      );
      if (planned.length > 0 && stillPlanned.length === 0) {
        day.notes.push({
          kind: "replaced",
          text: `${child.name}: vertreten`,
          title: `${child.name}: vertreten`,
        });
      }

      const entries: SbEntry[] = data.entries
        .filter((e) => e.childId === child.id && e.date === date)
        .map((e) => ({
          id: e.id,
          start: e.startTime,
          end: e.endTime,
          signed: e.signed,
          indirect: e.indirect,
          note: e.note,
        }));

      for (const p of stillPlanned) {
        const inBlock = entries.filter((e) => overlaps(e, p));
        day.planBoxes.push({
          key: `${child.id}:${p.start}`,
          start: p.start,
          end: p.end,
          plan: { start: p.start, end: p.end },
          childId: child.id,
          childName: child.name,
          schoolName: child.schoolName,
          fills: selfSick
            ? sickDayFills(fillPlanBlock(p, [], inBlock))
            : fillPlanBlock(p, [p], inBlock, pastUntil),
          entries: inBlock,
          vertretung: p.vertretung,
          sbSick: selfSick,
          partlyOutside: p.vertretung
            ? []
            : (planDay?.partlyOutside ?? []).filter((o) =>
                overlaps(o.window, p),
              ),
        });
      }
      const childBoxes = day.planBoxes.filter((b) => b.childId === child.id);
      for (const r of entryOnlyRanges(stillPlanned, entries)) {
        const rEntries = entries.filter((e) => overlaps(e, r));
        // Überstunden directly before/after a planned block of this child
        // join that box — one continuous Einsatz, no gap.
        const touching = childBoxes.find(
          (b) => b.end === r.start || b.start === r.end,
        );
        if (touching) {
          touching.start = r.start < touching.start ? r.start : touching.start;
          touching.end = r.end > touching.end ? r.end : touching.end;
          touching.fills = [
            ...touching.fills,
            { ...r, kind: "entryOnly" as const },
          ].sort((a, b) => a.start.localeCompare(b.start));
          for (const e of rEntries) {
            if (!touching.entries.some((x) => x.id === e.id)) {
              touching.entries.push(e);
            }
          }
          continue;
        }
        day.extraBoxes.push({
          key: `${child.id}:extra:${r.start}`,
          ...r,
          childId: child.id,
          childName: child.name,
          entries: rEntries,
        });
      }
    }

    if (selfSick) {
      day.tint = "sbSick";
    } else if (reasons.length > 0 && reasons.every((r) => r === "holiday")) {
      day.tint = "holiday";
    }
    day.planBoxes.sort((a, b) => a.start.localeCompare(b.start));
    days.push(day);
  }
  return days;
}
