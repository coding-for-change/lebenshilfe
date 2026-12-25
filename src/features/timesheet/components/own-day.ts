import type { Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import { formatIsoDateUtc } from "@/lib/utils";
import { overlaps, type Span } from "@/lib/calendar-fill";
import type { ChildOption } from "./children-filter";
import type {
  ChildSchoolHolidayItem,
  PendingIndirectRequestItem,
  PendingVertretungRequestItem,
  VertretungDay,
} from "./timesheet-shell";
import type { AssignedChildIdsByDate } from "../weekday";

/**
 * One day of the Schulbegleiter's own week, for the rows of the week view and
 * the day view's week strip: what they recorded, and what is on the plan.
 *
 * The plan is the child's whole Stundenplan on a day the Schulbegleiter is
 * assigned: the app isn't given which part of it is theirs. So nothing here
 * calls a time "missing" (decided 2026-12-25).
 */

export type OwnDayEntry = Pick<
  Event,
  "id" | "date" | "type" | "startTime" | "endTime" | "childId"
>;

export type OwnDayLine = {
  key: string;
  kind: "recorded" | "planned";
  /** null: the time is not known. */
  time: Span | null;
  /** The child; null for work without one (pool, some indirect hours). */
  name: string | null;
  indirect: boolean;
  vertretung: boolean;
  /** Recorded by a typed name the admins still have to check. */
  inCheck: boolean;
  entry: OwnDayEntry | null;
};

export type OwnDay = {
  iso: string;
  sick: boolean;
  /** Names of the holidays of the shown children. */
  holidays: string[];
  /** By time; those without a known time first. */
  lines: OwnDayLine[];
};

export type OwnWeekPlan = {
  assignedChildren: ChildOption[];
  events: OwnDayEntry[];
  schedules: DatedBlock[];
  childSchoolHolidays: ChildSchoolHolidayItem[];
  assignedChildIdsByDate: AssignedChildIdsByDate;
  substituteOn: VertretungDay[];
  /**
   * Work by a typed name the admins still have to check. The month leaves it
   * out: the teacher signs only what counts already.
   */
  pendingVertretungRequests?: PendingVertretungRequestItem[];
  pendingIndirectRequests?: PendingIndirectRequestItem[];
};

const spanOf = (t: {
  startTime: string | null;
  endTime: string | null;
}): Span | null =>
  t.startTime && t.endTime ? { start: t.startTime, end: t.endTime } : null;

/** `shows`: the children the filter shows (all of them in the day view). */
export function ownDay(
  iso: string,
  plan: OwnWeekPlan,
  shows: (childId: string) => boolean = () => true,
): OwnDay {
  const events = plan.events.filter((e) => formatIsoDateUtc(e.date) === iso);
  const sick = events.some((e) => e.type === "SICK");
  const off = plan.childSchoolHolidays.filter(
    (h) => shows(h.childId) && iso >= h.startDate && iso <= h.endDate,
  );
  const vertretungen = plan.substituteOn.filter(
    (v) => v.date === iso && shows(v.childId),
  );
  const nameOf = (childId: string | null) => {
    const child = plan.assignedChildren.find((c) => c.id === childId);
    return child
      ? `${child.firstName} ${child.lastName}`
      : (vertretungen.find((v) => v.childId === childId)?.childName ?? null);
  };

  // Hours without a child show whatever the filter says.
  const entries = events.filter(
    (e) => e.type !== "SICK" && (!e.childId || shows(e.childId)),
  );
  /** Recorded with this child at that time: the entry stands for the plan. */
  const isRecorded = (childId: string, time: Span | null) =>
    entries.some((e) => {
      const at = spanOf(e);
      return e.childId === childId && (!time || !at || overlaps(at, time));
    });

  const lines: OwnDayLine[] = entries.map((e) => {
    const time = spanOf(e);
    return {
      key: `entry-${e.id}`,
      kind: "recorded",
      time,
      name: nameOf(e.childId),
      indirect: e.type === "INDIRECT",
      vertretung:
        e.type === "WORK" &&
        vertretungen.some((v) => {
          const at = spanOf(v);
          return (
            v.childId === e.childId && (!at || !time || overlaps(at, time))
          );
        }),
      inCheck: false,
      entry: e,
    };
  });
  // No child is known yet, so these show whatever the filter says.
  const inCheck = (
    r: PendingVertretungRequestItem | PendingIndirectRequestItem,
    indirect: boolean,
  ): OwnDayLine => ({
    key: `request-${r.id}`,
    kind: "recorded",
    time: spanOf(r),
    name: r.childNameText,
    indirect,
    vertretung: !indirect,
    inCheck: true,
    entry: null,
  });
  lines.push(
    ...(plan.pendingVertretungRequests ?? [])
      .filter((r) => r.date === iso && r.status === "PENDING")
      .map((r) => inCheck(r, false)),
    ...(plan.pendingIndirectRequests ?? [])
      .filter((r) => r.date === iso)
      .map((r) => inCheck(r, true)),
  );
  // Nothing is planned on their own sick day.
  if (!sick) {
    for (const v of vertretungen) {
      const time = spanOf(v);
      if (isRecorded(v.childId, time)) continue;
      lines.push({
        key: `vertretung-${v.id}`,
        // One they reported themselves is their entry already.
        kind: v.sbRequestId ? "recorded" : "planned",
        time,
        name: v.childName,
        indirect: false,
        vertretung: true,
        inCheck: false,
        entry: null,
      });
    }
    const assigned = plan.assignedChildIdsByDate[iso] ?? [];
    for (const s of plan.schedules) {
      if (s.date !== iso || !shows(s.childId)) continue;
      if (!assigned.includes(s.childId)) continue;
      if (off.some((h) => h.childId === s.childId)) continue;
      const time = { start: s.startTime, end: s.endTime };
      if (isRecorded(s.childId, time)) continue;
      lines.push({
        key: `plan-${s.childId}-${s.id}`,
        kind: "planned",
        time,
        name: nameOf(s.childId),
        indirect: false,
        vertretung: false,
        inCheck: false,
        entry: null,
      });
    }
  }
  const order = (l: OwnDayLine) => l.time?.start ?? "";
  lines.sort((a, b) => order(a).localeCompare(order(b)));
  return {
    iso,
    sick,
    holidays: [...new Set(off.map((h) => h.name ?? "Schulferien"))],
    lines,
  };
}
