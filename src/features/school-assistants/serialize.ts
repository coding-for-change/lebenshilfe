import type { SchulbegleiterStatus } from "@/generated/prisma";
import type { IsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import type { ProfileWithAttendances } from "./services";

export type SerializedAttendance = {
  workshopId: string;
  attendedOn: IsoDate;
};

export type SerializedProfile = {
  id: string;
  userId: string | null;
  email: string;
  name: string;
  status: SchulbegleiterStatus;
  leosOne: boolean;
  outlook: boolean;
  weeklyHours: number | null;
  zvNeuNachBescheid: boolean;
  zvNeuNote: string | null;
  introductionDay: IsoDate | null;
  pool: { id: string; name: string } | null;
  attendances: SerializedAttendance[];
};

export function serializeProfile(p: ProfileWithAttendances): SerializedProfile {
  return {
    id: p.id,
    userId: p.userId,
    email: p.email,
    name: p.name,
    status: p.status,
    leosOne: p.leosOne,
    outlook: p.outlook,
    weeklyHours: p.weeklyHours == null ? null : Number(p.weeklyHours),
    zvNeuNachBescheid: p.zvNeuNachBescheid,
    zvNeuNote: p.zvNeuNote,
    introductionDay: p.introductionDay
      ? formatIsoDateUtc(p.introductionDay)
      : null,
    pool: p.pool ? { id: p.pool.id, name: p.pool.name } : null,
    attendances: p.attendances.map((a) => ({
      workshopId: a.workshopId,
      attendedOn: formatIsoDateUtc(a.attendedOn),
    })),
  };
}

/** Payload of the admin's read-only Stundenplan of one Schulbegleiter. */
export type SerializedSchoolAssistantWeek = {
  weekStart: string; // YYYY-MM-DD, a Monday
  children: {
    id: string;
    name: string;
    schoolName: string | null;
    holidays: { name: string | null; startDate: string; endDate: string }[];
    /** The dates of the week this Schulbegleiter is planned with the child. */
    days: {
      date: string;
      /** Their time, by Stundenplan block; as substitute or as assigned. */
      planned: { start: string; end: string; vertretung: boolean }[];
      /** Vertretungen take over all of their time. */
      replaced: boolean;
      /** The child has no Stundenplan that says when. */
      timeUnknown: boolean;
      /** The child's Stundenplan that date (drawn faint behind). */
      lessons: { start: string; end: string }[];
      /**
       * Time of their weekly Zuweisung that a change for that day took away
       * (a ghost with "Wieder hinzufügen").
       */
      regular: { start: string; end: string }[];
      /**
       * Their Zuweisung windows that reach beyond the date's Stundenplan,
       * shortened later, with the time outside: marked "teilweise außerhalb
       * des Stundenplans".
       */
      partlyOutside: {
        window: { start: string; end: string };
        outside: { start: string; end: string }[];
      }[];
    }[];
    /** Times someone else reported a Vertretung for (their entry). */
    reported: { date: string; startTime: string; endTime: string }[];
    absenceDates: string[];
  }[];
  /** Work and indirect entries of the Schulbegleiter with a child and times. */
  entries: {
    id: string;
    childId: string;
    date: string;
    startTime: string;
    endTime: string;
    signed: boolean;
    /** An indirect service; it fills the plan like work. */
    indirect: boolean;
    note: string | null;
  }[];
  /** Dates the Schulbegleiter reported sick. */
  sickDates: string[];
};
