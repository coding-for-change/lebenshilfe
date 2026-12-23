import {
  entryOnlyRanges,
  fillPlanBlock,
  intersectSpans,
  missingEntrySpans,
  overlaps,
  toMin,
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
  userId: string;
  userName: string;
  /** An indirect service: counts like a work entry, its reason is shown. */
  indirect: boolean;
  /** A Vertretung the Schulbegleiter reported themselves. */
  reported: boolean;
  /** Signed by the Schulbegleiter (own entry or confirmed). */
  signed: boolean;
  note: string | null;
};

export type Coverer = { name: string; vertretung: boolean };

/**
 * Someone with a Zuweisung or Vertretung in a block, for the block's
 * details: their time within the block, and why they are not there (a
 * Vertretung replaces them, or they are sick).
 */
export type BlockPerson = {
  name: string;
  vertretung: boolean;
  spans: Span[];
  out: "vertreten" | "krank" | null;
  /** Their time already over without an entry of their own (only for
   *  someone there, with an account). */
  missing: Span[];
};

export type PlanBox = Span & {
  /** The Stundenplan block; the box (start–end) may be longer when
   *  Überstunden directly before/after it are joined in. */
  block: DayBlock;
  /** Who covers the block; empty = no Zuweisung (also: SB sick, no Vertretung). */
  coverers: Coverer[];
  /** Everyone with time in the block, in order: assigned, then substitutes. */
  people: BlockPerson[];
  fills: Fill[];
  /** The block's time without Zuweisung and without an entry, on any
   *  date (shown as "!", the colour stays). */
  unassigned: Span[];
  entries: EntryView[];
  /** Something off, shown as "!": time over without an entry, time
   *  recorded outside the Stundenplan, someone there without an entry of
   *  their own, or time without Zuweisung. */
  alert: boolean;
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
  /** The Stundenplan of this date (weekly plan or the day's own). */
  blocks: DayBlock[];
  /** The Zuweisung windows of this date (see `assignmentsOn`). */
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
  const replacesAll = input.vertretungen.some(
    (v) => v.replacedProfileId === null,
  );
  const replaced = new Set(input.vertretungen.map((v) => v.replacedProfileId));
  const isReplaced = (profileId: string) =>
    replacesAll || replaced.has(profileId);

  const entries: EntryView[] = input.entries.flatMap((e) =>
    e.startTime && e.endTime
      ? [
          {
            id: e.id,
            start: e.startTime,
            end: e.endTime,
            userId: e.userId,
            userName: e.userName,
            indirect: e.kind === "indirect",
            reported: e.reported,
            signed: e.signed,
            note: e.note,
          },
        ]
      : [],
  );

  const blocks = noWorkPlanned ? [] : input.blocks;
  const home = homeBlocks(entries, blocks);
  const planBoxes: PlanBox[] = blocks.map((block) => {
    const span = { start: block.startTime, end: block.endTime };
    // A Vertretung replaces the Schulbegleiter it names (an older one
    // without a name replaces everyone); the substitute covers that time.
    // A sick Schulbegleiter or substitute covers nothing. Only the time
    // someone is there for is covered: a window over part of the block
    // leaves the rest without Zuweisung.
    const covering: (Span & Coverer)[] = [
      ...input.assignments
        .filter((a) => !isReplaced(a.profileId) && !isSick(a.userId))
        .map((a) => ({
          start: a.startTime,
          end: a.endTime,
          name: a.userName,
          vertretung: false,
        })),
      ...input.vertretungen
        .filter((v) => !isSick(v.substituteUserId))
        .map((v) => ({
          start: v.startTime,
          end: v.endTime,
          name: v.substituteUserName,
          vertretung: true,
        })),
    ];
    const inBlock = covering.filter((c) => overlaps(c, span));
    const coverers: Coverer[] = [
      ...new Map(
        inBlock.map((c) => [
          `${c.name}|${c.vertretung}`,
          { name: c.name, vertretung: c.vertretung },
        ]),
      ).values(),
    ];
    const blockEntries = entries.filter((e) => overlaps(e, span));
    const fills = fillPlanBlock(span, inBlock, blockEntries, input.pastUntil);

    const people = new Map<string, BlockPerson>();
    const accounts = new Map<string, string | null>();
    const addPerson = (
      key: string,
      userId: string | null,
      name: string,
      vertretung: boolean,
      window: Span,
      out: BlockPerson["out"],
    ) => {
      const within = intersectSpans([window], [span]);
      if (within.length === 0) return;
      const person = people.get(key) ?? {
        name,
        vertretung,
        spans: [],
        out,
        missing: [],
      };
      person.spans.push(...within);
      people.set(key, person);
      accounts.set(key, userId);
    };
    for (const a of input.assignments) {
      addPerson(
        `a|${a.profileId}`,
        a.userId,
        a.userName,
        false,
        { start: a.startTime, end: a.endTime },
        isReplaced(a.profileId)
          ? "vertreten"
          : isSick(a.userId)
            ? "krank"
            : null,
      );
    }
    for (const v of input.vertretungen) {
      addPerson(
        `v|${v.substituteProfileId}`,
        v.substituteUserId,
        v.substituteUserName,
        true,
        { start: v.startTime, end: v.endTime },
        isSick(v.substituteUserId) ? "krank" : null,
      );
    }

    return {
      ...span,
      block,
      coverers,
      people: [...people.entries()].map(([key, p]) => {
        const userId = accounts.get(key) ?? null;
        // A Vertretung someone reported covers its own times for them.
        const ownEntries = blockEntries.filter(
          (e) => e.userId === userId || e.reported,
        );
        return {
          ...p,
          spans: p.spans.sort((x, y) => x.start.localeCompare(y.start)),
          // Someone who is there and can record: what of their time is
          // over without an entry of their own, even if someone else's
          // entry fills the block. Only a reported Vertretung stands in.
          missing:
            p.out === null && userId !== null
              ? missingEntrySpans(p.spans, ownEntries, input.pastUntil)
              : [],
        };
      }),
      fills,
      unassigned: fills
        .filter((f) => f.kind === "planUnassigned")
        .map((f) => ({ start: f.start, end: f.end })),
      // Listed under its home block only; it still fills every block.
      entries: blockEntries.filter((e) => home.get(e.id) === block.id),
      alert: false,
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
      // An entry listed under a block already stays there.
      for (const e of rangeEntries) {
        if (!home.has(e.id) && !touching.entries.some((x) => x.id === e.id)) {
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

  for (const box of planBoxes) {
    box.alert =
      box.fills.some(
        (f) => f.kind === "planMissing" || f.kind === "entryOnly",
      ) ||
      box.people.some((p) => p.missing.length > 0) ||
      box.unassigned.length > 0;
  }

  const sickCoverers = [
    ...new Set([
      ...input.assignments
        .filter((a) => isSick(a.userId))
        .map((a) => a.userName),
      ...input.vertretungen
        .filter((v) => isSick(v.substituteUserId))
        .map((v) => v.substituteUserName),
    ]),
  ];

  // In the holidays a sick day does not matter: nothing is planned anyway.
  const tint: DayTint = input.holiday
    ? "holiday"
    : input.absent
      ? "sick"
      : input.vertretungen.length > 0
        ? "vertretung"
        : null;

  return { tint, planBoxes, extraBoxes, sickCoverers };
}

/**
 * The block each entry is listed under: the one it overlaps most (ties: the
 * earlier block), so an entry across two blocks is listed once. An entry
 * overlapping no block has none: it is a box of its own, or joins the block
 * its time touches.
 */
function homeBlocks(entries: EntryView[], blocks: DayBlock[]) {
  const home = new Map<string, string>();
  for (const e of entries) {
    let best: { block: DayBlock; minutes: number } | null = null;
    for (const block of blocks) {
      const minutes =
        Math.min(toMin(e.end), toMin(block.endTime)) -
        Math.max(toMin(e.start), toMin(block.startTime));
      if (minutes <= 0) continue;
      const earlier =
        best !== null &&
        (block.startTime < best.block.startTime ||
          (block.startTime === best.block.startTime &&
            block.endTime < best.block.endTime));
      if (
        best === null ||
        minutes > best.minutes ||
        (minutes === best.minutes && earlier)
      ) {
        best = { block, minutes };
      }
    }
    if (best) home.set(e.id, best.block.id);
  }
  return home;
}
