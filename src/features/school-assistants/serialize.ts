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
    /**
     * The child's Stundenplan per date of the week (weekly plan or the day's
     * own) — only dates that have one. No blocks = no school that day.
     */
    scheduleDays: {
      date: string;
      blocks: { startTime: string; endTime: string }[];
    }[];
    /**
     * This Schulbegleiter's Zuweisung windows with the child per date of
     * the week (00:00–23:59 = the whole Stundenplan).
     */
    slots: { date: string; startTime: string; endTime: string }[];
    vertretungen: {
      date: string;
      startTime: string;
      endTime: string;
      /** true = this Schulbegleiter covers; false = someone else does. */
      bySelf: boolean;
      /**
       * Someone else's Vertretung that replaces this Schulbegleiter (or,
       * older data, everyone assigned that day).
       */
      replacesSelf: boolean;
    }[];
    /** Times someone else reported a Vertretung for (their entry). */
    reported: { date: string; startTime: string; endTime: string }[];
    absenceDates: string[];
  }[];
  /** WORK entries of the Schulbegleiter with a child and times. */
  entries: {
    id: string;
    childId: string;
    date: string;
    startTime: string;
    endTime: string;
    signed: boolean;
    note: string | null;
  }[];
  /** Dates the Schulbegleiter reported sick. */
  sickDates: string[];
};
