import type { IsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import type { DayBlock, DayOverride, PlanVersion } from "@/lib/schedule";
import type { Span } from "@/lib/calendar-fill";
import type { AssignmentSource } from "@/lib/assignments";
import { entryVersion } from "@/lib/entry-version";
import type { ChildWithRelations } from "./services";

export type SerializedAssignment = {
  id: string;
  profileId: string;
  // Linked account (null while the invitation is pending); matches sick days.
  userId: string | null;
  userName: string;
  weekday: number;
  /** Both null = "Ganzer Tag": the whole Stundenplan of the day. */
  startTime: string | null;
  endTime: string | null;
  /** "day" = changed for this date only, "plan" = the weekly Zuweisung. */
  source: "day" | "plan";
};

/**
 * Zuweisungen of one Schulbegleiter with the child: weekly versions and
 * dates changed for them only (see `@/lib/assignments`).
 */
export type SerializedAssignmentSource = AssignmentSource & {
  userId: string | null;
  userName: string;
};

export type SerializedSchedule = {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

export type SerializedAbsence = {
  id: string;
  /**
   * What "Notiz bearbeiten" sends back, so a save after another change of
   * the note is refused (ChildrenFacade.updateAbsenceNote).
   */
  version: string;
  date: IsoDate;
  note: string | null;
};

export type SerializedVertretung = {
  id: string;
  substituteProfileId: string;
  // Linked account of the substitute, null while the profile is still
  // invitation-pending. Used to correlate signed WORK Events (keyed by User)
  // with the Vertretung; the picker uses substituteProfileId instead.
  substituteUserId: string | null;
  substituteUserName: string;
  /** Whom it replaces. */
  replacedProfileId: string;
  replacedUserName: string;
  date: string; // YYYY-MM-DD
  /** Both null = all of the replaced person's time that day. */
  startTime: string | null;
  endTime: string | null;
};

export type SerializedWorkEvent = {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string | null;
  endTime: string | null;
  /** The account the entry is for (matches Zuweisungen and Vertretungen). */
  userId: string;
  /**
   * "indirect": an indirect service (Lehrergespräch, …). Shown like time
   * outside the Stundenplan until indirect entries get approved; inside a
   * Zuweisung it counts like a work entry.
   */
  kind: "work" | "indirect";
  userName: string;
  /**
   * A Vertretung the Schulbegleiter reported themselves: not planned, but it
   * counts as cover for its own times.
   */
  reported: boolean;
  /** Signed by the Schulbegleiter; false = entered by the Verwaltung. */
  signed: boolean;
  /** Begründung / Notiz of the entry. */
  note: string | null;
};

/** Entries and Schulbegleiter sick days of one week in the child calendar. */
export type SerializedChildWeekEntries = {
  entries: SerializedWorkEvent[];
  sick: { userId: string; date: string }[];
};

/**
 * When a Schulbegleiter is planned with another child that date ("Wer
 * springt ein?"): times only; null times = that child has no Stundenplan to
 * say when.
 */
export type BusyTime = {
  profileId: string;
  childName: string;
  start: string | null;
  end: string | null;
};

/**
 * One date of a child's plan, for the Schulbegleiter calendar's
 * tap-to-place: the inputs of `buildChildDay` and the Zuweisung form.
 */
export type SerializedChildDay = {
  childId: string;
  /** "First Last". */
  childName: string;
  /** The date's Stundenplan (the weekly version in effect or its own). */
  blocks: DayBlock[];
  /** The weekly blocks when the date has its own Stundenplan, else null. */
  weeklyBlocks: DayBlock[] | null;
  /** Whether the child has a Stundenplan at all then (`hasStundenplan`). */
  hasPlan: boolean;
  /** The Stundenplan as the Zuweisung form checks it (`formLessons`). */
  lessons: { day: Span[] | null; weekly: Span[] | null };
  /** The Zuweisung windows of the date (`assignmentsOn`). */
  assignments: SerializedAssignment[];
  /** The same without the date's own changes (`weeklyAssignmentsOn`). */
  weeklyAssignments: SerializedAssignment[];
  vertretungen: SerializedVertretung[];
  /** Accounts of the child's Schulbegleiter reported sick that date. */
  sickUserIds: string[];
  /** The child is sick that date. */
  absent: boolean;
  /** The child's school has a holiday that date. */
  holiday: boolean;
};

export type SerializedCostBearer = {
  id: string;
  name: string;
  email: string | null;
  address: string | null;
};

export type SerializedSchoolHoliday = {
  id: string;
  name: string | null;
  startDate: IsoDate;
  endDate: IsoDate;
};

export type SerializedChildSchool = {
  id: string;
  name: string;
  address: string | null;
  placeId: string | null;
  lat: number | null;
  lng: number | null;
  // Holiday ranges from the school's assigned plan (empty when no plan).
  holidays: SerializedSchoolHoliday[];
};

export type SerializedChild = {
  id: string;
  firstName: string;
  lastName: string;
  leosOne: boolean;
  bescheid: string | null;
  sbIb: string | null;
  approvedDirectHours: number | null;
  approvedIndirectHours: number | null;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
  ausflugSchullandheim: boolean;
  schweigepflichtsentbindung: boolean;
  bemerkung: string | null;
  school: SerializedChildSchool | null;
  costBearer: SerializedCostBearer | null;
  pool: { id: string; name: string } | null;
  /** Zuweisungen per Schulbegleiter; `assignmentsOn` resolves a date. */
  assignmentSources: SerializedAssignmentSource[];
  /** Stundenplan versions per weekday ("gültig ab"), oldest first. */
  schedulePlans: PlanVersion[];
  /** Dates with their own Stundenplan (replacing the weekly plan). */
  scheduleDays: DayOverride[];
  absences: SerializedAbsence[];
  vertretungen: SerializedVertretung[];
};

export function serializeChild(c: ChildWithRelations): SerializedChild {
  return {
    id: c.id,
    firstName: c.firstName,
    lastName: c.lastName,
    leosOne: c.leosOne,
    bescheid: c.bescheid,
    sbIb: c.sbIb,
    approvedDirectHours:
      c.approvedDirectHours == null ? null : Number(c.approvedDirectHours),
    approvedIndirectHours:
      c.approvedIndirectHours == null ? null : Number(c.approvedIndirectHours),
    vorviertelstunde: c.vorviertelstunde,
    nachviertelstunde: c.nachviertelstunde,
    ausflugSchullandheim: c.ausflugSchullandheim,
    schweigepflichtsentbindung: c.schweigepflichtsentbindung,
    bemerkung: c.bemerkung,
    school: c.school
      ? {
          id: c.school.id,
          name: c.school.name,
          address: c.school.address,
          placeId: c.school.placeId,
          lat: c.school.lat == null ? null : Number(c.school.lat),
          lng: c.school.lng == null ? null : Number(c.school.lng),
          holidays: (c.school.holidayPlan?.holidays ?? []).map((h) => ({
            id: h.id,
            name: h.name,
            startDate: formatIsoDateUtc(h.startDate),
            endDate: formatIsoDateUtc(h.endDate),
          })),
        }
      : null,
    costBearer: c.kostentraeger
      ? {
          id: c.kostentraeger.id,
          name: c.kostentraeger.name,
          email: c.kostentraeger.email,
          address: c.kostentraeger.address,
        }
      : null,
    pool: c.pool ? { id: c.pool.id, name: c.pool.name } : null,
    assignmentSources: serializeAssignmentSources(c),
    schedulePlans: c.schedulePlans.map((p) => ({
      id: p.id,
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map((b) => ({
        id: b.id,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    })),
    scheduleDays: c.scheduleDays.map((d) => ({
      date: formatIsoDateUtc(d.date),
      blocks: d.blocks.map((b) => ({
        id: b.id,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    })),
    absences: c.absences.map((a) => ({
      id: a.id,
      version: entryVersion(a),
      date: formatIsoDateUtc(a.date),
      note: a.note,
    })),
    vertretungen: c.vertretungen.map(serializeVertretung),
  };
}

/** A stored Vertretung with its two people's names, as the calendars take it. */
export function serializeVertretung(v: {
  id: string;
  substituteProfileId: string;
  substituteProfile: { userId: string | null; name: string };
  replacedProfileId: string;
  replacedProfile: { name: string };
  date: Date;
  startTime: string | null;
  endTime: string | null;
}): SerializedVertretung {
  return {
    id: v.id,
    substituteProfileId: v.substituteProfileId,
    substituteUserId: v.substituteProfile.userId,
    substituteUserName: v.substituteProfile.name,
    replacedProfileId: v.replacedProfileId,
    replacedUserName: v.replacedProfile.name,
    date: formatIsoDateUtc(v.date),
    startTime: v.startTime,
    endTime: v.endTime,
  };
}

/** One source per Schulbegleiter with versions or changed dates. */
function serializeAssignmentSources(
  c: ChildWithRelations,
): SerializedAssignmentSource[] {
  const sources = new Map<string, SerializedAssignmentSource>();
  const sourceOf = (profile: {
    id: string;
    userId: string | null;
    name: string;
  }) => {
    let source = sources.get(profile.id);
    if (!source) {
      source = {
        childId: c.id,
        profileId: profile.id,
        userId: profile.userId,
        userName: profile.name,
        versions: [],
        days: [],
      };
      sources.set(profile.id, source);
    }
    return source;
  };
  for (const p of c.assignmentPlans) {
    sourceOf(p.profile).versions.push({
      id: p.id,
      weekday: p.weekday,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks.map((b) => ({
        id: b.id,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    });
  }
  for (const d of c.assignmentDays) {
    sourceOf(d.profile).days.push({
      date: formatIsoDateUtc(d.date),
      blocks: d.blocks.map((b) => ({
        id: b.id,
        startTime: b.startTime,
        endTime: b.endTime,
      })),
    });
  }
  return [...sources.values()];
}

/** A child's lessons on a day, and one Schulbegleiter's windows with it. */
export type PlanningDay = {
  lessons: { start: string; end: string }[];
  /** Both times null = "Ganzer Tag". */
  windows: { start: string | null; end: string | null }[];
};

/** A child an admin can plan a Schulbegleiter with, as of one date. */
export type PlanningChild = {
  id: string;
  name: string;
  /**
   * Whether the child has a Stundenplan on the date at all (a weekly one or
   * the date's own); without one, no lessons say when.
   */
  hasSchedule: boolean;
  /** The weekly plans in effect on the date, Mon = 0. */
  week: PlanningDay[];
  /** The date itself, with changes made for that day only. */
  day: PlanningDay & {
    /** The Schulbegleiter's Zuweisung was changed for that day only. */
    changed: boolean;
    holiday: boolean;
  };
};

export type PlanningChildren = {
  children: PlanningChild[];
  /**
   * The other children they could be planned with, which have no lessons
   * then and nothing of theirs: names only. "+" → Zuweisung lists them, to
   * say that a Stundenplan comes first (decided by the developer
   * 2026-12-24).
   */
  withoutStundenplan: { id: string; name: string }[];
  /** The Schulbegleiter's Zuweisung versions that start after the date. */
  later: { childId: string; weekday: number; validFrom: string }[];
};
