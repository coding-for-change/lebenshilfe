import {
  entryOnlyRanges,
  fillPlanBlock,
  overlaps,
  type DayTint as CalendarTint,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import type { DayBlock } from "@/lib/schedule";
import type {
  SerializedAssignment,
  SerializedVertretung,
  SerializedWorkEvent,
} from "./serialize";

/**
 * Day model of the child calendar (see `@/lib/calendar-fill` for the look):
 * Stundenplan blocks filled by Zuweisung and entries, plus recorded time
 * outside the Stundenplan as separate boxes. On a sick day or in the
 * holidays nothing is planned: the column is tinted and stays empty except
 * for entries recorded anyway.
 */

export type EntryView = Span & {
  id: string;
  userName: string;
  /** Signed by the Schulbegleiter (own entry or confirmed). */
  signed: boolean;
  note: string | null;
};

export type Coverer = { name: string; tandem: boolean; vertretung: boolean };

export type PlanBox = Span & {
  /** The Stundenplan block; the box (start–end) may be longer when
   *  Überstunden directly before/after it are joined in. */
  block: DayBlock;
  /** Who covers the block; empty = no Zuweisung (also: SB sick, no Vertretung). */
  coverers: Coverer[];
  fills: Fill[];
  entries: EntryView[];
};

export type ExtraBox = Span & { key: string; entries: EntryView[] };

export type DayTint = CalendarTint | null;

export type ChildDay = {
  tint: DayTint;
  planBoxes: PlanBox[];
  extraBoxes: ExtraBox[];
  /** Assigned Schulbegleiter reported sick that day (header note). */
  sickCoverers: string[];
};

type Input = {
  weekday: number; // Mon=0..Sun=6
  /** The Stundenplan of this date (weekly plan or the day's own). */
  blocks: DayBlock[];
  assignments: SerializedAssignment[];
  vertretungen: SerializedVertretung[]; // of this date
  entries: SerializedWorkEvent[]; // of this date
  sickUserIds: Set<string>;
  absent: boolean;
  holiday: boolean;
  /** "now" on this date in minutes (see `pastUntilFor`): open parts before
   *  it are Minusstunden. */
  pastUntil: number;
};

export function buildChildDay(input: Input): ChildDay {
  const isSick = (userId: string | null) =>
    userId !== null && input.sickUserIds.has(userId);
  const noWorkPlanned = input.absent || input.holiday;

  const entries: EntryView[] = input.entries.flatMap((e) =>
    e.startTime && e.endTime
      ? [
          {
            id: e.id,
            start: e.startTime,
            end: e.endTime,
            userName: e.userName,
            signed: e.signed,
            note: e.note,
          },
        ]
      : [],
  );

  const blocks = noWorkPlanned ? [] : input.blocks;
  const planBoxes: PlanBox[] = blocks.map((block) => {
    const span = { start: block.startTime, end: block.endTime };
    // A Vertretung replaces the Zuweisung that day. A sick Schulbegleiter
    // without Vertretung leaves the block without Zuweisung.
    const coverers: Coverer[] =
      input.vertretungen.length > 0
        ? input.vertretungen
            .filter(
              (v) =>
                overlaps({ start: v.startTime, end: v.endTime }, span) &&
                !isSick(v.substituteUserId),
            )
            .map((v) => ({
              name: v.substituteUserName,
              tandem: false,
              vertretung: true,
            }))
        : input.assignments
            .filter(
              (a) =>
                a.weekday === input.weekday &&
                overlaps({ start: a.startTime, end: a.endTime }, span) &&
                !isSick(a.userId),
            )
            .map((a) => ({
              name: a.userName,
              tandem: a.tandem,
              vertretung: false,
            }));
    const blockEntries = entries.filter((e) => overlaps(e, span));
    return {
      ...span,
      block,
      coverers,
      fills: fillPlanBlock(
        span,
        coverers.length > 0 ? [span] : [],
        blockEntries,
        input.pastUntil,
      ),
      entries: blockEntries,
    };
  });

  const planned = blocks.map((b) => ({ start: b.startTime, end: b.endTime }));
  const extraBoxes: ExtraBox[] = [];
  for (const range of entryOnlyRanges(planned, entries)) {
    const rangeEntries = entries.filter((e) => overlaps(e, range));
    // Überstunden directly before/after a Stundenplan block join that box,
    // so the two read as one continuous Einsatz without a gap.
    const touching = planBoxes.find(
      (p) => p.end === range.start || p.start === range.end,
    );
    if (touching) {
      touching.start =
        range.start < touching.start ? range.start : touching.start;
      touching.end = range.end > touching.end ? range.end : touching.end;
      touching.fills = [
        ...touching.fills,
        { ...range, kind: "entryOnly" as const },
      ].sort((a, b) => a.start.localeCompare(b.start));
      for (const e of rangeEntries) {
        if (!touching.entries.some((x) => x.id === e.id)) {
          touching.entries.push(e);
        }
      }
      continue;
    }
    extraBoxes.push({
      key: `extra:${range.start}`,
      ...range,
      entries: rangeEntries,
    });
  }

  const sickCoverers = [
    ...new Set([
      ...input.assignments
        .filter((a) => a.weekday === input.weekday && isSick(a.userId))
        .map((a) => a.userName),
      ...input.vertretungen
        .filter((v) => isSick(v.substituteUserId))
        .map((v) => v.substituteUserName),
    ]),
  ];

  const tint: DayTint = input.absent
    ? "sick"
    : input.holiday
      ? "holiday"
      : input.vertretungen.length > 0
        ? "vertretung"
        : null;

  return { tint, planBoxes, extraBoxes, sickCoverers };
}
