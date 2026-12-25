import {
  intersectSpans,
  minutesOf,
  overlaps,
  spanMinutes,
  unionSpans,
} from "@/lib/calendar-fill";
import type { DayMark } from "@/components/calendar/day-strip";
import type { BlockSection, ChildDay, MissingSpan } from "./child-day";

/**
 * The child's week at a glance, for the calendar's details column: its hours
 * and what an admin should check. Taken from the day views the calendar
 * draws, so the two can't disagree.
 */

export type WeekTotals = {
  /** The Stundenplan's time; none on sick days and in the holidays. */
  planned: number;
  /** Time someone recorded, in the Stundenplan or outside it. */
  recorded: number;
  /** Stundenplan time over without anyone's entry. */
  missing: number;
};

export function weekTotals(days: ChildDay[]): WeekTotals {
  const boxes = days.flatMap((d) => d.planBoxes);
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  return {
    planned: spanMinutes(
      boxes.map((b) => ({ start: b.block.startTime, end: b.block.endTime })),
    ),
    recorded:
      sum(
        boxes.map(
          (b) =>
            minutesOf(b.fills, "planEntry") + minutesOf(b.fills, "entryOnly"),
        ),
      ) + spanMinutes(days.flatMap((d) => d.extraBoxes)),
    missing: sum(boxes.map((b) => minutesOf(b.fills, "planMissing"))),
  };
}

export type WeekCheckKind = "minus" | "unassigned" | "sbSick" | "sickEntry";

/** Where a check shows: the day, and the block and section to open. */
export type WeekCheckPlace = {
  weekday: number;
  /** null: recorded outside the Stundenplan, no block to open. */
  blockId: string | null;
  section: BlockSection | null;
};

/** One thing to check; the same on several days is one check (`places`). */
export type WeekCheck = {
  key: string;
  kind: WeekCheckKind;
  /** The person; "" for time without Zuweisung. */
  name: string;
  spans: MissingSpan[];
  /** Who recorded the time instead of `name`. */
  filledBy: string[];
  noAccount: boolean;
  places: WeekCheckPlace[];
};

/**
 * What to check in the week (`days`: Mo … So), in the order it comes up:
 * someone's time without their entry, time without Zuweisung, a sick
 * Schulbegleiter nobody stands in for, and entries made while sick.
 * Überstunden are left out: they are recorded, nothing is open.
 */
export function weekChecks(days: ChildDay[]): WeekCheck[] {
  const checks = new Map<string, WeekCheck>();
  const add = (
    check: Pick<WeekCheck, "kind" | "name" | "spans"> &
      Partial<Pick<WeekCheck, "filledBy" | "noAccount">>,
    place: WeekCheckPlace,
  ) => {
    const { filledBy = [], noAccount = false } = check;
    const key = [
      check.kind,
      check.name,
      ...check.spans.map((s) => `${s.start}-${s.end}${s.running ? "…" : ""}`),
      ...filledBy,
    ].join("|");
    const known = checks.get(key);
    if (known) known.places.push(place);
    else {
      checks.set(key, { ...check, key, filledBy, noAccount, places: [place] });
    }
  };

  days.forEach((day, weekday) => {
    for (const box of day.planBoxes) {
      const at = (section?: BlockSection): WeekCheckPlace => ({
        weekday,
        blockId: box.block.id,
        section: section ?? null,
      });
      for (const p of box.people) {
        if (p.missing.length === 0) continue;
        add(
          {
            kind: "minus",
            name: p.name,
            spans: p.missing,
            filledBy: p.filledBy,
            noAccount: p.noAccount,
          },
          at(
            box.sections.find(
              (s) =>
                s.name === p.name &&
                (s.kind === "substitute") === p.vertretung &&
                p.missing.some((m) => overlaps(m, s)),
            ),
          ),
        );
      }
      for (const span of box.unassigned) {
        add(
          { kind: "unassigned", name: "", spans: [span] },
          at(box.sections.find((s) => s.kind === "open" && overlaps(s, span))),
        );
      }
      // Per person: two who are sick one after the other are two checks, one
      // person's Zuweisungen that touch are one.
      const sick = box.sections.filter((s) => s.kind === "sick" || s.sick);
      for (const profileId of new Set(sick.map((s) => s.profileId))) {
        const own = sick.filter((s) => s.profileId === profileId);
        for (const span of intersectSpans(box.sickOpen, unionSpans(own))) {
          const section = own.find((s) => overlaps(s, span));
          add(
            { kind: "sbSick", name: own[0].name, spans: [span] },
            at(section),
          );
        }
      }
    }
    for (const e of day.entries) {
      if (!e.whileSick) continue;
      const box = day.planBoxes.find((b) =>
        overlaps(e, { start: b.block.startTime, end: b.block.endTime }),
      );
      add(
        {
          kind: "sickEntry",
          name: e.userName,
          spans: [{ start: e.start, end: e.end }],
        },
        {
          weekday,
          blockId: box?.block.id ?? null,
          section:
            box?.sections.find((s) => s.sickEntryOf?.includes(e.userName)) ??
            null,
        },
      );
    }
  });
  return [...checks.values()];
}

/**
 * How each day stands, for the phone's week strip: something to check
 * (`weekChecks`), still planned, recorded, or only Überstunden; null when
 * there is nothing to say.
 */
export function weekMarks(days: ChildDay[]): (DayMark | null)[] {
  const toCheck = new Set(
    weekChecks(days).flatMap((c) => c.places.map((p) => p.weekday)),
  );
  return days.map((day, weekday) => {
    if (toCheck.has(weekday)) return "check";
    const fills = day.planBoxes.flatMap((b) => b.fills);
    if (fills.some((f) => f.kind === "planAssigned")) return "planned";
    if (fills.some((f) => f.kind === "planEntry")) return "recorded";
    return day.extraBoxes.length > 0 ? "over" : null;
  });
}
