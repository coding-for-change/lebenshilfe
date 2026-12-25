import {
  entryOnlyRanges,
  fillPlanBlock,
  intersectSpans,
  missingEntrySpans,
  overlaps,
  recolour,
  spanMinutes,
  subtractSpans,
  toMin,
  unionSpans,
  type DayTint as CalendarTint,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import {
  coverDay,
  effectiveTime,
  toCoverVertretung,
  toWindow,
  weeklyTimeLeftOut,
} from "@/lib/assignments";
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
 *
 * The Stundenplan block is the frame; its sections say who is there when
 * (decided 2026-12-24): one per Zuweisung window, Vertretung or the time
 * nobody is assigned to, so the day head needs no name chips. Where the day
 * differs from the weekly plan, the weekly Zuweisung shows as a ghost on
 * the sections at its time (decided by the developer 2026-12-24: no column
 * of its own) and can be added back.
 */

export type EntryView = Span & {
  id: string;
  userId: string;
  userName: string;
  /** An indirect service: counts like a work entry, its reason is shown. */
  indirect: boolean;
  /** A Vertretung the Schulbegleiter reported themselves. */
  reported: boolean;
  /** Recorded by someone reported sick that day: one of the two is wrong. */
  whileSick?: true;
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
  missing: MissingSpan[];
  /** Who recorded in that time instead (another's entry fills it). */
  filledBy?: string[];
  /** Without an account they cannot record anything yet. */
  noAccount?: true;
};

/**
 * A person's time in a section that is over without an entry of their own
 * while someone else's entry fills it (`by`: who recorded it). Shown like
 * any missing hours, the violet "−", with "kein Eintrag – erfasst von …"
 * (decided by the developer 2026-12-24).
 */
export type Unrecorded = {
  spans: Span[];
  by: string[];
  /** The person has no account, so they cannot record it yet. */
  noAccount?: true;
};

/**
 * Time over without an entry. `running`: it ends now, today, while the
 * planned time goes on ("10:00–10:59 (bis jetzt)", decided by the developer
 * 2026-12-24).
 */
export type MissingSpan = Span & { running?: true };

/** Marks the span that ends at `pastUntil` while `planned` goes on. */
function markRunning(
  missing: Span[],
  planned: Span[],
  pastUntil: number,
): MissingSpan[] {
  const goesOn = planned.some(
    (p) => toMin(p.start) < pastUntil && toMin(p.end) > pastUntil,
  );
  return missing.map((m) =>
    goesOn && toMin(m.end) === pastUntil ? { ...m, running: true } : m,
  );
}

export type PlanBox = Span & {
  /** The Stundenplan block; the box (start–end) may be longer when
   *  Überstunden directly before/after it are joined in. */
  block: DayBlock;
  /** Who is there when, as the block's parts (see BlockSection). */
  sections: BlockSection[];
  /** The weekly Zuweisung time this day leaves out, within the block. */
  ghosts: GhostPart[];
  /** Time of a sick Schulbegleiter nobody stands in for. */
  sickOpen: Span[];
  /** Who covers the block; empty = no Zuweisung (also: SB sick, no Vertretung). */
  coverers: Coverer[];
  /** Everyone with time in the block, in order: assigned, then substitutes. */
  people: BlockPerson[];
  fills: Fill[];
  /** The block's time without Zuweisung and without an entry, on any
   *  date (shown as "!", the colour stays). */
  unassigned: Span[];
  entries: EntryView[];
};

export type ExtraBox = Span & { key: string; entries: EntryView[] };

export type DayTint = CalendarTint | null;

/**
 * Time the weekly Zuweisung gives someone that this day's own Zuweisung
 * does not (`profileId`), within one block: "Wieder hinzufügen".
 */
export type GhostPart = Span & {
  profileId: string;
  name: string;
  userId: string | null;
};

/**
 * A part of a Stundenplan block:
 * - "assigned": a Schulbegleiter's Zuweisung window (`assignmentId`);
 * - "sick": the same while they are reported sick and nobody stands in;
 * - "substitute": a Vertretung (`vertretungId`), sick or not (`sick`);
 * - "open": time nobody is assigned to ("ohne Zuweisung").
 * Sections at the same time sit side by side: `lane` of `lanes`. A ghost of
 * the weekly Zuweisung at a section's time is carried by that section
 * (`ghosts`), never a section of its own.
 */
export type BlockSection = Span & {
  key: string;
  kind: "assigned" | "sick" | "substitute" | "open";
  /** The person's name; "" for open time. */
  name: string;
  profileId: string | null;
  userId: string | null;
  assignmentId: string | null;
  vertretungId: string | null;
  /** A substitute reported sick. */
  sick: boolean;
  /** The ghosts at the section's time (see GhostPart), whole within the
   *  block. */
  ghosts: GhostPart[];
  lane: number;
  lanes: number;
  /** Its person's time without an entry of their own that another's entry
   *  fills (see Unrecorded). */
  unrecorded?: Unrecorded;
  /** Who stood in for its person by a Vertretung they reported themselves:
   *  no hours are missing, but its person was not there. */
  standIn?: string[];
  /** Who recorded at its time although reported sick, on one section per
   *  entry: their own, else the first at its time. */
  sickEntryOf?: string[];
};

/**
 * A block of the weekly Stundenplan that the date's own Stundenplan leaves
 * out, entirely or in part (`missing`): drawn as a ghost behind.
 */
export type ScheduleGhost = Span & { key: string; missing: Span[] };

/**
 * What has no place in the grid, so the day head lists it: Zuweisungen with
 * no time in the date's Stundenplan (or no Stundenplan to say when), and
 * Vertretungen with nothing to cover or no known time. On the child's sick
 * day nothing is planned, so all of them: they stay to be changed. In the
 * holidays none: the day head has no chips then.
 */
export type Unplaced = {
  assignments: (SerializedAssignment & { reason: string })[];
  vertretungen: (SerializedVertretung & { reason: string; empty: boolean })[];
};

export type ChildDay = {
  tint: DayTint;
  planBoxes: PlanBox[];
  extraBoxes: ExtraBox[];
  scheduleGhosts: ScheduleGhost[];
  unplaced: Unplaced;
  /** The day's entries with times, for the forms that list them. */
  entries: EntryView[];
};

type Input = {
  /** The Stundenplan of this date (weekly plan or the day's own). */
  blocks: DayBlock[];
  /**
   * The weekly Stundenplan's blocks of this date when the date has a
   * Stundenplan of its own (else null): their time the day leaves out shows
   * as a ghost.
   */
  weeklyBlocks?: DayBlock[] | null;
  /**
   * Whether the child has a Stundenplan at all on this date
   * (`hasStundenplan`); without one, no time is known. Default: true.
   */
  hasPlan?: boolean;
  /** The Zuweisung windows of this date (see `assignmentsOn`). */
  assignments: SerializedAssignment[];
  /** The same without this date's own changes (`weeklyAssignmentsOn`). */
  weeklyAssignments?: SerializedAssignment[];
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
            userId: e.userId,
            userName: e.userName,
            indirect: e.kind === "indirect",
            reported: e.reported,
            ...(isSick(e.userId) ? { whileSick: true as const } : {}),
            signed: e.signed,
            note: e.note,
          },
        ]
      : [],
  );

  const blocks = noWorkPlanned ? [] : input.blocks;
  const home = homeBlocks(entries, blocks);
  const person = new Map(
    [
      ...input.assignments.map((a) => ({
        id: a.profileId,
        userId: a.userId,
        name: a.userName,
      })),
      ...input.vertretungen.map((v) => ({
        id: v.substituteProfileId,
        userId: v.substituteUserId,
        name: v.substituteUserName,
      })),
    ].map((p) => [p.id, p]),
  );
  // Who is there when. Only the time someone is there for is covered: a
  // window over part of a block leaves the rest without Zuweisung.
  const dayCoverers = coverDay({
    schedule: {
      blocks: blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
    },
    slots: input.assignments.map((a) => ({
      profileId: a.profileId,
      ...toWindow(a),
    })),
    vertretungen: input.vertretungen.map(toCoverVertretung),
    sickProfileIds: new Set(
      [...person.values()].filter((p) => isSick(p.userId)).map((p) => p.id),
    ),
  }).coverers;

  const scheduleSpans = blocks.map((b) => ({
    start: b.startTime,
    end: b.endTime,
  }));
  const ghosts = noWorkPlanned
    ? []
    : assignmentGhosts(
        input.assignments,
        input.weeklyAssignments ?? input.assignments,
        scheduleSpans,
      );

  const planBoxes: PlanBox[] = blocks.map((block) => {
    const span = { start: block.startTime, end: block.endTime };
    const inBlock = dayCoverers
      .filter((c) => !c.sick)
      .flatMap((c) =>
        c.spans.map((s) => ({
          ...s,
          name: person.get(c.profileId)!.name,
          vertretung: c.role === "substitute",
        })),
      )
      .filter((c) => overlaps(c, span));
    const coverers: Coverer[] = [
      ...new Map(
        inBlock.map((c) => [
          `${c.name}|${c.vertretung}`,
          { name: c.name, vertretung: c.vertretung },
        ]),
      ).values(),
    ];
    const blockEntries = entries.filter((e) => overlaps(e, span));
    // The open time of someone reported sick is theirs, not "ohne
    // Zuweisung": it shows in warm grey (decided 2026-12-24).
    const sickOpen = subtractSpans(
      intersectSpans(
        dayCoverers.filter((c) => c.sick).flatMap((c) => c.spans),
        [span],
      ),
      inBlock,
    );
    const fills = recolour(
      fillPlanBlock(span, inBlock, blockEntries, input.pastUntil),
      sickOpen,
      "planUnassigned",
      "greyedOut",
    );

    // A substitute replacing two people is one person here.
    const people = new Map<string, BlockPerson>();
    const accounts = new Map<string, string | null>();
    for (const c of dayCoverers) {
      const there = intersectSpans(c.spans, [span]);
      const taken = intersectSpans(c.takenOver, [span]);
      if (there.length === 0 && taken.length === 0) continue;
      const { name, userId } = person.get(c.profileId)!;
      const key = `${c.role}|${c.profileId}`;
      people.set(key, {
        name,
        vertretung: c.role === "substitute",
        spans: unionSpans([
          ...(people.get(key)?.spans ?? []),
          ...(there.length > 0 ? there : taken),
        ]),
        out: there.length === 0 ? "vertreten" : c.sick ? "krank" : null,
        missing: [],
      });
      accounts.set(key, userId);
    }

    // Entries that count as someone's own: theirs, and a Vertretung someone
    // reported, which stands in for its own times.
    const ownEntriesOf = (userId: string | null) =>
      blockEntries.filter((e) => e.userId === userId || e.reported);
    const minus = fills.filter((f) => f.kind === "planMissing");
    /** Who recorded in `spans` instead of `userId`. */
    const recordedBy = (userId: string | null, spans: Span[]) => [
      ...new Set(
        blockEntries
          .filter(
            (e) =>
              e.userId !== userId &&
              !e.reported &&
              spans.some((m) => overlaps(m, e)),
          )
          .map((e) => e.userName),
      ),
    ];
    /** A section's time without its person's own entry that another fills. */
    const unrecordedIn = (s: BlockSection): Unrecorded | undefined => {
      if (s.kind !== "assigned" && s.kind !== "substitute") return undefined;
      if (s.sick) return undefined;
      const spans = subtractSpans(
        missingEntrySpans(
          [{ start: s.start, end: s.end }],
          ownEntriesOf(s.userId),
          input.pastUntil,
        ),
        minus,
      );
      return spans.length > 0
        ? {
            spans,
            by: recordedBy(s.userId, spans),
            ...(s.userId === null ? { noAccount: true } : {}),
          }
        : undefined;
    };
    /** Time a reported Vertretung stood in for `userId`, and by whom. */
    const standInFor = (userId: string | null, time: Span[]) => {
      const others = blockEntries.filter(
        (e) => e.reported && e.userId !== userId,
      );
      const spans = subtractSpans(
        intersectSpans(time, others),
        blockEntries.filter((e) => e.userId === userId),
      );
      const by = others.filter((e) => spans.some((s) => overlaps(s, e)));
      return { spans, by: [...new Set(by.map((e) => e.userName))] };
    };

    const blockGhosts = ghosts.flatMap((g) =>
      intersectSpans([g], [span]).map((s) => ({
        ...s,
        profileId: g.profileId,
        name: g.name,
        userId: g.userId,
      })),
    );
    return {
      ...span,
      block,
      sections: withSickEntries(
        blockSections(span, dayCoverers, blockGhosts, {
          person,
          assignments: input.assignments,
        }).map((s) => {
          const unrecorded = unrecordedIn(s);
          const standIn = s.kind === "open" ? [] : standInFor(s.userId, [s]).by;
          return {
            ...s,
            ...(unrecorded ? { unrecorded } : {}),
            ...(standIn.length > 0 ? { standIn } : {}),
          };
        }),
        blockEntries.filter((e) => e.whileSick),
      ),
      ghosts: blockGhosts,
      sickOpen: subtractSpans(
        sickOpen,
        blockEntries.filter((e) => !e.indirect),
      ),
      coverers,
      people: [...people.entries()].map(([key, p]) => {
        const userId = accounts.get(key) ?? null;
        // Someone who is there: what of their time is over without an entry
        // of their own, even if someone else's entry fills the block. Only a
        // reported Vertretung stands in.
        const missing =
          p.out === null
            ? missingEntrySpans(p.spans, ownEntriesOf(userId), input.pastUntil)
            : [];
        const filledBy = recordedBy(userId, subtractSpans(missing, minus));
        return {
          ...p,
          missing: markRunning(missing, p.spans, input.pastUntil),
          ...(filledBy.length > 0 ? { filledBy } : {}),
          ...(userId === null ? { noAccount: true as const } : {}),
          // A reported Vertretung for all of their time: they were not there.
          ...(p.out === null &&
          subtractSpans(p.spans, standInFor(userId, p.spans).spans).length === 0
            ? { out: "vertreten" as const }
            : {}),
        };
      }),
      fills,
      unassigned: fills
        .filter((f) => f.kind === "planUnassigned")
        .map((f) => ({ start: f.start, end: f.end })),
      // Listed under its home block only; it still fills every block.
      entries: blockEntries.filter((e) => home.get(e.id) === block.id),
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

  const hasPlan = input.hasPlan ?? true;
  const scheduleGhosts: ScheduleGhost[] =
    noWorkPlanned || !input.weeklyBlocks
      ? []
      : input.weeklyBlocks.flatMap((w) => {
          const missing = subtractSpans(
            [{ start: w.startTime, end: w.endTime }],
            scheduleSpans,
          );
          return missing.length > 0
            ? [{ key: w.id, start: w.startTime, end: w.endTime, missing }]
            : [];
        });

  const unplaced: Unplaced = { assignments: [], vertretungen: [] };
  if (input.absent && !input.holiday) {
    const reason = "Kind krank, kein Einsatz geplant";
    unplaced.assignments.push(
      ...input.assignments.map((a) => ({ ...a, reason })),
    );
    unplaced.vertretungen.push(
      ...input.vertretungen.map((v) => ({ ...v, reason, empty: false })),
    );
  } else if (!noWorkPlanned) {
    const schedule = hasPlan ? { blocks: scheduleSpans } : null;
    for (const a of input.assignments) {
      const { spans: time, unknown } = effectiveTime([toWindow(a)], schedule);
      if (unknown) {
        unplaced.assignments.push({ ...a, reason: "kein Stundenplan" });
      } else if (time.length === 0) {
        unplaced.assignments.push({
          ...a,
          reason:
            blocks.length === 0
              ? "laut Stundenplan kein Unterricht"
              : "außerhalb des Stundenplans",
        });
      }
    }
    for (const v of input.vertretungen) {
      const c = dayCoverers.find((x) => x.vertretung?.id === v.id);
      if (c?.empty) {
        unplaced.vertretungen.push({
          ...v,
          reason: "an diesem Tag gibt es nichts zu vertreten",
          empty: true,
        });
      } else if (c?.timeUnknown) {
        unplaced.vertretungen.push({
          ...v,
          reason: "kein Stundenplan",
          empty: false,
        });
      }
    }
  }

  // In the holidays a sick day does not matter: nothing is planned anyway.
  const tint: DayTint = input.holiday
    ? "holiday"
    : input.absent
      ? "sick"
      : input.vertretungen.length > 0
        ? "vertretung"
        : null;

  return { tint, planBoxes, extraBoxes, scheduleGhosts, unplaced, entries };
}

type Ghost = Span & { profileId: string; name: string; userId: string | null };

/**
 * Per Schulbegleiter, the time the weekly Zuweisung gives them within the
 * date's Stundenplan that this date's own Zuweisung does not.
 */
function assignmentGhosts(
  day: SerializedAssignment[],
  weekly: SerializedAssignment[],
  schedule: Span[],
): Ghost[] {
  const profiles = [...new Set(weekly.map((a) => a.profileId))];
  return profiles.flatMap((profileId) => {
    const own = day.filter((a) => a.profileId === profileId);
    const regular = weekly.filter((a) => a.profileId === profileId);
    // Changed for the day: its own windows (none = taken off the day).
    const changed = own.length === 0 || own.some((a) => a.source === "day");
    const { userName, userId } = regular[0];
    return weeklyTimeLeftOut(
      regular.map(toWindow),
      changed ? own.map(toWindow) : null,
      { blocks: schedule },
    ).map((s) => ({ ...s, profileId, name: userName, userId }));
  });
}

type Person = { id: string; userId: string | null; name: string };

/**
 * The sections of one block (see BlockSection): each person's time by
 * window or Vertretung, and the time nobody is assigned to; each carries
 * the ghosts at its time.
 */
function blockSections(
  block: Span,
  coverers: ReturnType<typeof coverDay>["coverers"],
  ghosts: GhostPart[],
  {
    person,
    assignments,
  }: {
    person: Map<string, Person>;
    assignments: SerializedAssignment[];
  },
): BlockSection[] {
  const placed: Omit<BlockSection, "lane" | "lanes" | "ghosts">[] = [];
  for (const c of coverers) {
    const who = person.get(c.profileId)!;
    const base = {
      name: who.name,
      profileId: c.profileId,
      userId: who.userId,
      sick: c.sick,
    };
    if (c.role === "substitute") {
      for (const s of intersectSpans(c.spans, [block])) {
        placed.push({
          ...s,
          ...base,
          key: `v:${c.vertretung!.id}:${s.start}`,
          kind: "substitute",
          assignmentId: null,
          vertretungId: c.vertretung!.id,
        });
      }
      continue;
    }
    // One section per window, so each can be changed on its own.
    for (const a of assignments.filter((x) => x.profileId === c.profileId)) {
      const window = toWindow(a);
      const time =
        window.start === null || window.end === null
          ? c.spans
          : intersectSpans(c.spans, [{ start: window.start, end: window.end }]);
      for (const s of intersectSpans(time, [block])) {
        placed.push({
          ...s,
          ...base,
          key: `a:${a.id}:${s.start}`,
          kind: c.sick ? "sick" : "assigned",
          assignmentId: a.id,
          vertretungId: null,
        });
      }
    }
  }
  const open = subtractSpans([block], placed).map((s) => ({
    ...s,
    key: `o:${s.start}`,
    kind: "open" as const,
    name: "",
    profileId: null,
    userId: null,
    sick: false,
    assignmentId: null,
    vertretungId: null,
  }));
  return withLanes([...placed, ...open]).map((s) => ({
    ...s,
    ghosts: ghosts.filter((g) => overlaps(g, s)),
  }));
}

/**
 * Marks each entry someone recorded while reported sick on one section at
 * its time: the person's own, else the first.
 */
function withSickEntries(
  sections: BlockSection[],
  entries: EntryView[],
): BlockSection[] {
  const marked = new Map<BlockSection, string[]>();
  for (const e of entries) {
    const there = sections
      .filter((s) => overlaps(s, e))
      .sort((a, b) => a.start.localeCompare(b.start) || a.lane - b.lane);
    const at = there.find((s) => s.userId === e.userId) ?? there[0];
    const names = at ? (marked.get(at) ?? []) : null;
    if (at && names && !names.includes(e.userName)) {
      marked.set(at, [...names, e.userName]);
    }
  }
  return sections.map((s) => {
    const sickEntryOf = marked.get(s);
    return sickEntryOf ? { ...s, sickEntryOf } : s;
  });
}

/** Side by side what overlaps: the first free lane, by start. */
function withLanes(list: Omit<BlockSection, "lane" | "lanes" | "ghosts">[]) {
  const sorted = [...list].sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      spanMinutes([b]) - spanMinutes([a]) ||
      a.key.localeCompare(b.key),
  );
  const laneEnds: string[] = [];
  const placed = sorted.map((s) => {
    let lane = laneEnds.findIndex((end) => end <= s.start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = s.end;
    return { ...s, lane };
  });
  // Each section is as wide as the most sections it overlaps allow.
  return placed.map((s) => ({
    ...s,
    lanes:
      Math.max(...placed.filter((o) => overlaps(o, s)).map((o) => o.lane)) + 1,
  }));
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
