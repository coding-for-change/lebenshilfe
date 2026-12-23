import type { Span } from "@/lib/calendar-fill";

/** A time of day span, "HH:MM" to "HH:MM". */
export type TimeSpan = { startTime: string; endTime: string };

/**
 * What a child's day looked like for WORK_OUTSIDE_SCHEDULE: today's
 * Stundenplan blocks of its weekday, none, or a holiday of the child's school.
 */
export type DayPlan =
  | { kind: "blocks"; blocks: TimeSpan[] }
  | { kind: "none" }
  | { kind: "holiday"; name: string | null };

export type ProblemFlag =
  | SbSickNoSubstituteFlag
  | ChildAbsentWorkBookedFlag
  | ChildAbsentInfoFlag
  | SubstituteAlsoSickFlag
  | ScheduleBlockUnassignedFlag
  | WorkOutsideScheduleFlag
  | TwoSchulbegleiterAtOnceFlag
  | MissingSchweigepflichtFlag;

/**
 * Krankheit: SB is sick on a date but a child they are assigned to that
 * date still has some of their time left that no Vertretung covers.
 */
export type SbSickNoSubstituteFlag = {
  kind: "SB_SICK_NO_SUBSTITUTE";
  /** ISO YYYY-MM-DD */
  date: string;
  sbUserId: string;
  sbName: string;
  /** Whom "Vertretung eintragen" replaces. */
  sbProfileId: string;
  childId: string;
  childName: string;
  /**
   * The time still to cover when a part is covered already; null = all of
   * their time.
   */
  open: Span[] | null;
};

/**
 * Krankheit: child is marked absent but a WORK event was still booked for them.
 */
export type ChildAbsentWorkBookedFlag = {
  kind: "CHILD_ABSENT_BUT_WORK_BOOKED";
  date: string;
  childId: string;
  childName: string;
  workEventId: string;
  workUserId: string;
  workUserName: string;
  workStart: string | null;
  workEnd: string | null;
  absenceNote: string | null;
};

/**
 * Krankheit (info): child is absent, no WORK conflict — informational only.
 */
export type ChildAbsentInfoFlag = {
  kind: "CHILD_ABSENT_INFO";
  date: string;
  childId: string;
  childName: string;
  absenceNote: string | null;
};

/**
 * Krankheit: a Vertretung points at a substitute who is themselves SICK
 * on that date — the substitute can't actually cover the slot.
 */
export type SubstituteAlsoSickFlag = {
  kind: "SUBSTITUTE_ALSO_SICK";
  date: string;
  childId: string;
  childName: string;
  substituteUserId: string;
  substituteName: string;
  /** The Vertretung, for "Vertretung ändern": whom it replaces and when. */
  vertretungId: string;
  replacedProfileId: string;
  replacedName: string;
  startTime: string | null;
  endTime: string | null;
};

/**
 * Weiterer Fall: time of a Stundenplan block that nobody is assigned to, one
 * item per weekday and open time (the whole block, or the part a Zuweisung or
 * Vertretung leaves open). `dates` are its open dates in the period: today or
 * later (never a past day), at most 365 days ahead, not in the school's
 * holidays.
 */
export type ScheduleBlockUnassignedFlag = {
  kind: "SCHEDULE_BLOCK_UNASSIGNED";
  /** The first open date (ISO YYYY-MM-DD), the same as dates[0]. */
  date: string;
  /** Every open date in the period, ascending; never empty. */
  dates: string[];
  /** Monday=0..Sunday=6, as Schedule.weekday. */
  weekday: number;
  childId: string;
  childName: string;
  startTime: string;
  endTime: string;
};

/**
 * Weiterer Fall: a Schulbegleiter's live entry of direct work for a child
 * (a Vertretung included) with time outside the child's Stundenplan blocks of
 * that weekday; one minute counts. A day without any block, or a public or
 * school holiday of the child's school, is outside in full. Compared with
 * today's Stundenplan, which keeps no history. One flag per entry.
 */
export type WorkOutsideScheduleFlag = {
  kind: "WORK_OUTSIDE_SCHEDULE";
  date: string;
  childId: string;
  childName: string;
  workEventId: string;
  sbUserId: string;
  sbName: string;
  /** The entry's time, as booked. */
  startTime: string;
  endTime: string;
  /** Minutes of the entry outside the plan of its day. */
  minutesOutside: number;
  /** The plan of that day it was compared with. */
  plan: DayPlan;
};

/**
 * Weiterer Fall: two different Schulbegleiter have live direct work for the
 * same child at the same time (touching ends don't count). Allowed, but shown
 * to an admin. One flag per pair and day.
 */
export type TwoSchulbegleiterAtOnceFlag = {
  kind: "TWO_SCHULBEGLEITER_AT_ONCE";
  date: string;
  childId: string;
  childName: string;
  /** The two Schulbegleiter, by name. */
  schulbegleiter: [
    { userId: string; name: string },
    { userId: string; name: string },
  ];
  /** The time both were with the child that day, earliest first. */
  sharedTime: TimeSpan[];
};

/**
 * Weiterer Fall: child is missing the Schweigepflichtsentbindung (boolean is
 * still `false`). Static admin task — not date-bound. Surfaced once per child.
 */
export type MissingSchweigepflichtFlag = {
  kind: "MISSING_SCHWEIGEPFLICHT";
  childId: string;
  childName: string;
};
