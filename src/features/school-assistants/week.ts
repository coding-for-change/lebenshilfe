import {
  entryOnlyRanges,
  fillPlanBlock,
  intersectSpans,
  overlaps,
  subtractSpans,
  toMin,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import { pastUntilFor } from "@/lib/calendar-fill";
import { weekdayOfIso } from "@/lib/schedule";
import type { SerializedSchoolAssistantWeek } from "./serialize";

/**
 * Week model of the admin's read-only Stundenplan of one Schulbegleiter,
 * with the same look as the child calendar (`@/lib/calendar-fill`):
 * - planned: the child's Stundenplan of the date within the Schulbegleiter's
 *   Zuweisung windows, unless a Vertretung replaces them that day; plus the
 *   time of the Vertretungen they cover (its times within the Stundenplan).
 *   A date with a Stundenplan but no blocks has no school, so nothing is
 *   planned. Only when the child has no Stundenplan at all do the Zuweisung
 *   window / Vertretung times count (never the whole-day placeholder
 *   00:00–23:59);
 * - entries outside the planned time are separate red boxes.
 * Nothing is planned for a child on its holidays or sick days, or when
 * someone else covers it; those show as notes in the day header. When the
 * Schulbegleiter is sick, their blocks stay but without Zuweisung.
 */

export type SbEntry = Span & {
  id: string;
  signed: boolean;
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
};

export type SbExtraBox = Span & {
  key: string;
  childId: string;
  childName: string;
  entries: SbEntry[];
};

export type SbNote = {
  kind: "holiday" | "sick" | "replaced" | "self-sick";
  text: string;
};

export type SbDay = {
  date: string;
  weekday: number;
  planBoxes: SbPlanBox[];
  extraBoxes: SbExtraBox[];
  notes: SbNote[];
  /** Column tint — only when it applies to every child of the day. */
  tint: "holiday" | "sick" | null;
};

const WHOLE_DAY = { start: "00:00", end: "23:59" };

/** The 00:00–23:59 placeholder of Zuweisungen/Vertretungen without times. */
const isWholeDay = (s: Span) =>
  s.start === WHOLE_DAY.start && s.end === WHOLE_DAY.end;

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Intersection of a block with a Zuweisung window, or null. */
function clip(block: Span, window: Span): Span | null {
  const s = Math.max(toMin(block.start), toMin(window.start));
  const e = Math.min(toMin(block.end), toMin(window.end));
  if (e <= s) return null;
  return toMin(block.start) >= toMin(window.start) &&
    toMin(block.end) <= toMin(window.end)
    ? block
    : {
        start: s === toMin(block.start) ? block.start : window.start,
        end: e === toMin(block.end) ? block.end : window.end,
      };
}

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
      notes: selfSick ? [{ kind: "self-sick", text: "Krank" }] : [],
      tint: null,
    };
    // Why each child of the day has nothing planned (for the column tint).
    const reasons: ("holiday" | "sick" | "replaced" | "planned")[] = [];

    for (const child of data.children) {
      const regular = child.slots.filter((s) => s.date === date);
      const dayV = child.vertretungen.filter((v) => v.date === date);
      const own = dayV.filter((v) => v.bySelf);
      const holiday = child.holidays.find(
        (h) => date >= h.startDate && date <= h.endDate,
      );
      const absent = child.absenceDates.includes(date);
      // Someone else's Vertretung for this Schulbegleiter (or, older data,
      // for everyone assigned) takes over their Zuweisung that day.
      const selfReplaced = dayV.some((v) => !v.bySelf && v.replacesSelf);
      const replaced = regular.length > 0 && own.length === 0 && selfReplaced;
      // Not involved today (no Zuweisung that date, no own Vertretung):
      // only entries may show, as entries without Stundenplan.
      const involved = regular.length > 0 || own.length > 0;

      if (involved) {
        if (absent) {
          day.notes.push({ kind: "sick", text: `${child.name} krank` });
          reasons.push("sick");
        } else if (holiday) {
          day.notes.push({
            kind: "holiday",
            text: `Ferien · ${child.name}`,
          });
          reasons.push("holiday");
        } else if (replaced) {
          day.notes.push({
            kind: "replaced",
            text: `${child.name}: vertreten`,
          });
          reasons.push("replaced");
        } else {
          reasons.push("planned");
        }
      }

      // Planned time for this child today. The child's Stundenplan of the
      // date says WHEN; Zuweisung and Vertretung only say WHO. A date with a
      // Stundenplan but no blocks has no school: nothing is planned.
      const planned: (Span & { vertretung: boolean })[] = [];
      if (involved && !absent && !holiday) {
        const schedule = child.scheduleDays.find((d) => d.date === date);
        const blocks = (schedule?.blocks ?? []).map((b) => ({
          start: b.startTime,
          end: b.endTime,
        }));
        if (!selfReplaced) {
          for (const a of regular) {
            const window = { start: a.startTime, end: a.endTime };
            if (schedule) {
              for (const b of blocks) {
                const c = clip(b, window);
                if (c) planned.push({ ...c, vertretung: false });
              }
            } else if (!isWholeDay(window)) {
              // No Stundenplan at all: the Zuweisung's own window.
              planned.push({ ...window, vertretung: false });
            }
          }
        }
        // Covering a Vertretung: its times within the Stundenplan of the
        // date. Without any Stundenplan, its own times (not the whole-day
        // placeholder).
        const ownTimes = own.map((v) => ({
          start: v.startTime,
          end: v.endTime,
        }));
        const spans = schedule
          ? intersectSpans(ownTimes, blocks)
          : ownTimes.filter((v) => !isWholeDay(v));
        for (const p of spans) planned.push({ ...p, vertretung: true });
      }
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
        day.notes.push({ kind: "replaced", text: `${child.name}: vertreten` });
      }

      const entries: SbEntry[] = data.entries
        .filter((e) => e.childId === child.id && e.date === date)
        .map((e) => ({
          id: e.id,
          start: e.startTime,
          end: e.endTime,
          signed: e.signed,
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
          // The Schulbegleiter's own sick day: the block has no Zuweisung.
          fills: fillPlanBlock(p, selfSick ? [] : [p], inBlock, pastUntil),
          entries: inBlock,
          vertretung: p.vertretung,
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

    if (reasons.length > 0 && reasons.every((r) => r === "holiday")) {
      day.tint = "holiday";
    } else if (reasons.length > 0 && reasons.every((r) => r === "sick")) {
      day.tint = "sick";
    }
    day.planBoxes.sort((a, b) => a.start.localeCompare(b.start));
    days.push(day);
  }
  return days;
}
