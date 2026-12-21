import type { IsoDate } from "@/lib/dates";
import { blockOn, planOn, type PlanBlock } from "@/lib/block-plan";
import { formatIsoDateUtc } from "@/lib/utils";
import type { ChildWithRelations } from "./services";

/**
 * The child's Stundenplan blocks with their whole history (#516), and the
 * people they name: profile id → name and linked account (null while the
 * invitation is open).
 */
export type SerializedPlan = {
  blocks: PlanBlock[];
  people: Record<string, { name: string; userId: string | null }>;
};

export type SerializedAssignment = {
  id: string;
  profileId: string;
  userName: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

export type SerializedSchedule = {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
};

export type SerializedAbsence = {
  id: string;
  date: string; // YYYY-MM-DD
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
  date: string; // YYYY-MM-DD
  startTime: string;
  endTime: string;
};

export type SerializedWorkEvent = {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string | null;
  endTime: string | null;
  userName: string;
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
  assignments: SerializedAssignment[];
  schedules: SerializedSchedule[];
  absences: SerializedAbsence[];
  vertretungen: SerializedVertretung[];
  plan: SerializedPlan;
};

const isoOrNull = (d: Date | null) => (d === null ? null : formatIsoDateUtc(d));

export function serializePlan(
  blocks: ChildWithRelations["scheduleBlocks"],
): SerializedPlan {
  const people: SerializedPlan["people"] = {};
  const person = (
    profileId: string,
    profile: { name: string; userId: string | null },
  ) => {
    people[profileId] = { name: profile.name, userId: profile.userId };
    return profileId;
  };
  return {
    blocks: blocks.map((b) => ({
      id: b.id,
      childId: b.childId,
      weekday: b.weekday,
      versions: b.versions.map((v) => ({
        validFrom: isoOrNull(v.validFrom),
        validUntil: isoOrNull(v.validUntil),
        startTime: v.startTime,
        endTime: v.endTime,
      })),
      covers: b.covers.map((c) => ({
        profileId: person(c.profileId, c.profile),
        validFrom: isoOrNull(c.validFrom),
        validUntil: isoOrNull(c.validUntil),
      })),
      exceptions: b.exceptions.map((e) => ({
        id: e.id,
        date: formatIsoDateUtc(e.date),
        startTime: e.startTime,
        endTime: e.endTime,
        cancelled: e.cancelled,
        coverOverride: e.coverOverride,
        profileIds: e.covers.map((c) => person(c.profileId, c.profile)),
      })),
    })),
    people,
  };
}

/**
 * The names of the people who cover the child in the regular plan of
 * `date` (#516), each once: how the admin tells children with the same name
 * apart.
 */
export function regularPeopleOn(plan: SerializedPlan, date: IsoDate): string[] {
  const names = planOn(plan.blocks, date).flatMap((block) =>
    block.regularProfileIds.map((id) => plan.people[id]?.name ?? ""),
  );
  return [...new Set(names)].filter((name) => name !== "");
}

/**
 * "userId|YYYY-MM-DD" for every Vertretung of the plan: a person an
 * exception names on a date who is not in the block's regular plan. People
 * without an account (invitation open) have no entries to mark and are left
 * out.
 */
export function vertretungKeysOf(plan: SerializedPlan): Set<string> {
  const keys = new Set<string>();
  for (const block of plan.blocks) {
    for (const e of block.exceptions) {
      const day = blockOn(block, e.date);
      if (!day?.isVertretung) continue;
      for (const id of day.profileIds) {
        const userId = plan.people[id]?.userId;
        if (userId && !day.regularProfileIds.includes(id)) {
          keys.add(`${userId}|${e.date}`);
        }
      }
    }
  }
  return keys;
}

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
    assignments: c.assignments.map((a) => ({
      id: a.id,
      profileId: a.profileId,
      userName: a.profile.name,
      weekday: a.weekday,
      startTime: a.startTime,
      endTime: a.endTime,
    })),
    schedules: c.schedules.map((s) => ({
      id: s.id,
      weekday: s.weekday,
      startTime: s.startTime,
      endTime: s.endTime,
    })),
    absences: c.absences.map((a) => ({
      id: a.id,
      date: formatIsoDateUtc(a.date),
      note: a.note,
    })),
    vertretungen: c.vertretungen.map((v) => ({
      id: v.id,
      substituteProfileId: v.substituteProfileId,
      substituteUserId: v.substituteProfile.userId,
      substituteUserName: v.substituteProfile.name,
      date: formatIsoDateUtc(v.date),
      startTime: v.startTime,
      endTime: v.endTime,
    })),
    plan: serializePlan(c.scheduleBlocks),
  };
}
