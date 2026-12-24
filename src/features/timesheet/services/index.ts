import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import { EventType, type Prisma } from "@/generated/prisma";
import { entryAudit, recordAudit, type AuditActor } from "@/lib/audit";
import { UserError } from "@/lib/action-result";
import { updatedAtOf } from "@/lib/entry-version";
import { CONFIRMATION_OUTDATED } from "../entries-awaiting-confirmation";
import {
  findOverlappingEntries as findEntriesOverlapping,
  type EntrySlot,
} from "@/lib/entry-overlap";
import {
  findHolidayOfChild as findChildHoliday,
  findHolidayOfPool as findPoolHoliday,
} from "@/lib/entry-holiday";
import {
  countOpenRequestsInMonth as countOpenRequests,
  runInHandOverTransaction as runInHandOverLock,
  runInOwnEntryTransaction as runInOwnEntryLocks,
  type OwnEntryPlace,
} from "@/lib/month-handover";
import {
  findOtherLiveSickDay as findOtherSickDay,
  type SickDaySlot,
} from "@/lib/own-sick-day";
import { insertSharedNameCheck as insertSharedNameMark } from "@/lib/shared-name-check";
import { ENTRY_ORDER } from "@/lib/list-order";
import {
  WEEKDAYS,
  emptyAssignmentsByWeekday,
  type AssignmentsByWeekday,
} from "../weekday";

export async function getAssignedChildren(userId: string) {
  // A Schulbegleiter can have multiple ChildAssignment rows for the same
  // child (one per weekday), so we dedupe by child id before returning. By
  // first name, then last name; two children of the same name, the one made
  // first.
  const rows = await prisma.childAssignment.findMany({
    where: { profile: { userId } },
    // Only the fields its callers use, by name (AGENTS.md section 3).
    select: {
      child: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          vorviertelstunde: true,
          nachviertelstunde: true,
        },
      },
    },
    orderBy: [
      { child: { firstName: "asc" } },
      { child: { lastName: "asc" } },
      { child: { createdAt: "asc" } },
      { childId: "asc" },
    ],
  });
  const seen = new Set<string>();
  const unique: (typeof rows)[number]["child"][] = [];
  for (const r of rows) {
    if (seen.has(r.child.id)) continue;
    seen.add(r.child.id);
    unique.push(r.child);
  }
  return unique;
}

// Returns the per-weekday list of children this Schulbegleiter is assigned
// to. The DB stores `weekday` as Mon=0..Sun=6; we map each row into the
// corresponding key on AssignmentsByWeekday and dedupe ids per day.
export async function getAssignmentsByWeekday(
  userId: string,
): Promise<AssignmentsByWeekday> {
  const rows = await prisma.childAssignment.findMany({
    where: { profile: { userId } },
    select: { childId: true, weekday: true },
  });
  const result = emptyAssignmentsByWeekday();
  const seen: Record<string, Set<string>> = {};
  for (const r of rows) {
    const key = WEEKDAYS[r.weekday];
    if (!key) continue;
    const set = (seen[key] ??= new Set());
    if (set.has(r.childId)) continue;
    set.add(r.childId);
    result[key].push(r.childId);
  }
  return result;
}

export async function getSchedulesForChildren(childIds: string[]) {
  if (childIds.length === 0) return [];
  return prisma.schedule.findMany({
    where: { childId: { in: childIds } },
    orderBy: [
      { weekday: "asc" },
      { startTime: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
}

/**
 * The user's live entries from `start` up to `endExclusive`: the entries the
 * start page loads, and the hand-over dialog counts for a month. The
 * hand-over compares the month's with what the dialog counted
 * (listEntryVersionsInMonth), so both use this one condition.
 */
function liveEntriesBetween(userId: string, start: Date, endExclusive: Date) {
  return {
    userId,
    deleted: false,
    date: { gte: start, lt: endExclusive },
  } satisfies Prisma.EventWhereInput;
}

export async function getEventsForUserInRange(
  userId: string,
  start: Date,
  endExclusive: Date,
) {
  return prisma.event.findMany({
    where: liveEntriesBetween(userId, start, endExclusive),
    include: {
      child: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: ENTRY_ORDER,
  });
}

/**
 * The entries that wait for the Schulbegleiter's confirming signature: live
 * work and indirect entries and own sick days without one, because an admin
 * created, corrected or restored them. They are billed, or counted as sick
 * days, only once confirmed (signWorkEvents). The list and the signing share
 * this condition, so every listed entry can be confirmed. A sick day joined
 * on 2026-12-21, when admins began to enter and correct them; before, every
 * sick day was the Schulbegleiter's own and signed.
 */
const AWAITING_CONFIRMATION = {
  type: { in: [EventType.WORK, EventType.INDIRECT, EventType.SICK] },
  signatureKey: null,
  deleted: false,
} satisfies Prisma.EventWhereInput;

/**
 * All of the Schulbegleiter's entries awaiting confirmation, whatever their
 * date. An admin can create, correct or restore an entry in any month, and it
 * is billed only once confirmed, so this list must not be cut to the range the
 * start page loads (review of #380, N1). The (userId, date) index serves it.
 */
export async function getEntriesAwaitingConfirmation(userId: string) {
  return prisma.event.findMany({
    where: { userId, ...AWAITING_CONFIRMATION },
    include: {
      child: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: ENTRY_ORDER,
  });
}

/**
 * How many of the Schulbegleiter's entries in a month wait for their
 * confirmation, with the same condition as the list above. The hand-over of
 * the month waits for them (#466).
 */
export async function countEntriesAwaitingConfirmationInMonth(
  userId: string,
  year: number,
  month: number,
  db: Db = prisma,
) {
  return db.event.count({
    where: {
      userId,
      ...AWAITING_CONFIRMATION,
      date: {
        gte: new Date(Date.UTC(year, month - 1, 1)),
        lt: new Date(Date.UTC(year, month, 1)),
      },
    },
  });
}

/**
 * How many of the Schulbegleiter's Vertretung and indirect-service requests
 * for a day in the month an admin has still to decide
 * (src/lib/month-handover.ts). The hand-over of the month waits for them
 * (F11).
 */
export async function countOpenRequestsInMonth(
  userId: string,
  year: number,
  month: number,
  db: Db = prisma,
) {
  return countOpenRequests(db, userId, year, month);
}

export async function getEventsForUserInMonth(
  userId: string,
  year: number,
  month: number,
) {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return getEventsForUserInRange(userId, start, end);
}

/**
 * The user's live entries of the month, each with its id and `updatedAt`
 * (its version, src/lib/entry-version.ts): what the hand-over compares with
 * the entries its dialog counted (#524).
 */
export async function listEntryVersionsInMonth(
  userId: string,
  year: number,
  month: number,
  db: Db = prisma,
) {
  return db.event.findMany({
    where: liveEntriesBetween(
      userId,
      new Date(Date.UTC(year, month - 1, 1)),
      new Date(Date.UTC(year, month, 1)),
    ),
    select: { id: true, updatedAt: true },
  });
}

/** The transaction client the facade hands back to these services. */
export type { Db };

/** Where an own entry is, for its locks (runInOwnEntryTransaction). */
export type { OwnEntryPlace };

/**
 * Runs `fn` in one transaction whose first statements lock the place of one
 * of the Schulbegleiter's own entries, its children or its pool, as every
 * write of such an entry that checks the others does (#412), and then the
 * Schulbegleiter's hand-over lock, under which `fn` checks that the month is
 * not handed over (#526, src/lib/month-handover.ts). For an own sick day the
 * hand-over lock is its own lock too (src/lib/own-sick-day.ts).
 */
export async function runInOwnEntryTransaction<T>(
  userId: string,
  place: OwnEntryPlace,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInOwnEntryLocks(prisma, userId, place, fn);
}

/**
 * Runs `fn` in one transaction whose first statement takes the
 * Schulbegleiter's hand-over lock, which every submission of a request takes
 * too (src/lib/month-handover.ts, F11).
 */
export async function runInHandOverTransaction<T>(
  userId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInHandOverLock(prisma, userId, fn);
}

/**
 * The person's live sick day on the slot's day, other than the slot's
 * `excludeIds`, or null (src/lib/own-sick-day.ts).
 */
export async function findOtherLiveSickDay(slot: SickDaySlot, db: Db = prisma) {
  return findOtherSickDay(db, slot);
}

/**
 * The person's live entries on the day that overlap the slot's time,
 * earliest first: work and indirect entries for the slot's child, or pool
 * work in the slot's pool (src/lib/entry-overlap.ts).
 */
export async function findOverlappingEntries(slot: EntrySlot, db: Db = prisma) {
  return findEntriesOverlapping(db, slot);
}

/**
 * The holiday of the plan of the child's school that covers the day, or null
 * (src/lib/entry-holiday.ts, #424).
 */
export async function findHolidayOfChild(
  childId: string,
  date: Date,
  db: Db = prisma,
) {
  return findChildHoliday(db, childId, date);
}

/**
 * The holiday of the plan of the pool's school that covers the day, or null
 * (src/lib/entry-holiday.ts).
 */
export async function findHolidayOfPool(
  poolId: string,
  date: Date,
  db: Db = prisma,
) {
  return findPoolHoliday(db, poolId, date);
}

/**
 * The holidays of the plan of the school of the Schulbegleiter's pool, by
 * start date; none for someone in no pool, or a school without a plan.
 */
export async function listPoolSchoolHolidays(userId: string) {
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where: { userId },
    select: {
      pool: {
        select: {
          school: {
            select: {
              holidayPlan: {
                select: {
                  holidays: {
                    select: { name: true, startDate: true, endDate: true },
                    orderBy: { startDate: "asc" },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  return profile?.pool?.school.holidayPlan?.holidays ?? [];
}

// One row per child, created one by one (not createMany) so every entry's id
// goes into its audit record.
export async function insertWorkEvents(
  args: {
    userId: string;
    childIds: string[];
    date: Date;
    startTime: string;
    endTime: string;
    note?: string | null;
    signatureKey: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const events = [];
    for (const childId of args.childIds) {
      events.push(
        await tx.event.create({
          data: {
            userId: args.userId,
            childId,
            type: EventType.WORK,
            date: args.date,
            startTime: args.startTime,
            endTime: args.endTime,
            note: args.note ?? null,
            signatureKey: args.signatureKey,
          },
        }),
      );
    }
    await recordAudit(
      tx,
      events.map((event) => entryAudit("ENTRY_CREATED", actor, event)),
    );
    return events;
  });
}

export async function getUserPoolId(userId: string): Promise<string | null> {
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where: { userId },
    select: { poolId: true },
  });
  return profile?.poolId ?? null;
}

type NewEvent = {
  userId: string;
  childId: string | null;
  poolId?: string | null;
  type: EventType;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  signatureKey: string;
};

// Creates one entry and its audit record in one transaction.
async function insertEventWithAudit(
  data: NewEvent,
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const event = await tx.event.create({ data });
    await recordAudit(tx, entryAudit("ENTRY_CREATED", actor, event));
    return event;
  });
}

export async function insertPoolWorkEvent(
  args: {
    userId: string;
    poolId: string;
    date: Date;
    startTime: string;
    endTime: string;
    note?: string | null;
    signatureKey: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return insertEventWithAudit(
    {
      userId: args.userId,
      poolId: args.poolId,
      childId: null,
      type: EventType.WORK,
      date: args.date,
      startTime: args.startTime,
      endTime: args.endTime,
      note: args.note ?? null,
      signatureKey: args.signatureKey,
    },
    actor,
    db,
  );
}

export async function insertSickEvent(
  args: {
    userId: string;
    date: Date;
    note?: string | null;
    signatureKey: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return insertEventWithAudit(
    {
      userId: args.userId,
      childId: null,
      type: EventType.SICK,
      date: args.date,
      startTime: null,
      endTime: null,
      note: args.note ?? null,
      signatureKey: args.signatureKey,
    },
    actor,
    db,
  );
}

export async function insertIndirectEvent(
  args: {
    userId: string;
    childId: string;
    date: Date;
    startTime: string;
    endTime: string;
    note: string;
    signatureKey: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return insertEventWithAudit(
    {
      userId: args.userId,
      childId: args.childId,
      type: EventType.INDIRECT,
      date: args.date,
      startTime: args.startTime,
      endTime: args.endTime,
      note: args.note,
      signatureKey: args.signatureKey,
    },
    actor,
    db,
  );
}

/**
 * Notes an entry for the admins' list in Handlungsbedarf: another child has
 * the name it was typed with (src/lib/shared-name-check.ts). In the transaction that
 * writes the entry.
 */
export async function insertSharedNameCheck(eventId: string, db: Db) {
  await insertSharedNameMark(db, eventId);
}

export async function getEventsForChildInRange(
  childId: string,
  start: Date,
  endExclusive: Date,
) {
  return prisma.event.findMany({
    where: { childId, date: { gte: start, lt: endExclusive } },
    include: {
      user: { select: { id: true, name: true } },
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

export async function findEventById(id: string) {
  return prisma.event.findUnique({ where: { id } });
}

/** An entry as the Schulbegleiter was shown it: its id and version. */
export type ShownEntry = { id: string; version: string };

/**
 * The user's entries awaiting confirmation that are still the versions in
 * `entries` (entryVersion).
 */
function awaitingAsShown(userId: string, entries: ShownEntry[]) {
  return {
    userId,
    ...AWAITING_CONFIRMATION,
    OR: entries.map((entry) => ({
      id: entry.id,
      updatedAt: updatedAtOf(entry.version),
    })),
  } satisfies Prisma.EventWhereInput;
}

/**
 * Every entry awaiting the user's confirmation, with its id and `updatedAt`
 * (its version, src/lib/entry-version.ts): what the confirmation compares
 * with the list the dialog showed (getEntriesAwaitingConfirmation).
 */
export async function listEntryVersionsAwaitingConfirmation(userId: string) {
  return prisma.event.findMany({
    where: { userId, ...AWAITING_CONFIRMATION },
    select: { id: true, updatedAt: true },
  });
}

/**
 * Signs `entries` with `signatureKey` only if they are still exactly the
 * entries awaiting the user's confirmation, as they were shown (#491): every
 * one of them in its version, and no other. Otherwise nothing is signed and
 * it refuses (CONFIRMATION_OUTDATED).
 *
 * The rows are claimed on their version in the write itself, so an entry
 * changed, deleted or confirmed before the write is not claimed, and it
 * refuses. The count after the write sees every entry awaiting confirmation
 * that was saved before the count; such an entry was not shown, and it
 * refuses. An entry saved in the instant between the count and the commit is
 * not seen: the entries shown are signed, and the new one keeps waiting for
 * its own confirmation. Either way, nothing that was not shown is signed.
 */
export async function signWorkEvents(
  userId: string,
  entries: ShownEntry[],
  signatureKey: string,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.event.updateMany({
      where: awaitingAsShown(userId, entries),
      data: { signatureKey },
    });
    if (count !== entries.length) throw new UserError(CONFIRMATION_OUTDATED);
    // Every entry shown is signed now; one still awaiting confirmation was
    // not shown. A plain read: it sees what was saved before it, not an entry
    // saved between it and the commit (see above).
    if (
      (await tx.event.count({ where: { userId, ...AWAITING_CONFIRMATION } })) >
      0
    ) {
      throw new UserError(CONFIRMATION_OUTDATED);
    }
    // The key is new for every confirmation, so exactly the rows this call
    // signed carry it. Recorded in the order of the list they were confirmed
    // from (getEntriesAwaitingConfirmation).
    const signed = await tx.event.findMany({
      where: { id: { in: entries.map((entry) => entry.id) }, signatureKey },
      orderBy: ENTRY_ORDER,
    });
    await recordAudit(
      tx,
      signed.map((event) => entryAudit("ENTRY_SIGNED", actor, event)),
    );
    return { count };
  });
}

// A withdrawn entry is kept as a soft delete (hidden everywhere but the
// admin's history), so the audit log keeps pointing at it. Only deleting the
// Schulbegleiter removes their entries; the audit records stay. The row is
// claimed on the state the caller checked: live, and signed with
// `signatureKey` (or unsigned, for null) as it was read.
export async function softDeleteEventById(
  id: string,
  actor: AuditActor,
  signatureKey: string | null,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const { count } = await tx.event.updateMany({
      where: { id, deleted: false, signatureKey },
      data: { deleted: true },
    });
    if (count === 0) throw new UserError("Eintrag nicht gefunden.");
    const event = await tx.event.findUniqueOrThrow({ where: { id } });
    await recordAudit(
      tx,
      entryAudit("ENTRY_DELETED", actor, event, { mode: "soft" }),
    );
  });
}

export async function findMonthlyReport(
  userId: string,
  year: number,
  month: number,
  db: Db = prisma,
) {
  return db.monthlyReport.findUnique({
    where: { userId_year_month: { userId, year, month } },
  });
}

export async function listMonthlyReportsForUser(userId: string) {
  return prisma.monthlyReport.findMany({
    where: { userId },
    select: { year: true, month: true },
  });
}

export async function insertMonthlyReport(
  args: {
    userId: string;
    year: number;
    month: number;
    supervisorName: string;
    supervisorSignatureKey: string;
  },
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const report = await tx.monthlyReport.create({ data: args });
    await recordAudit(tx, {
      actor,
      action: "MONTHLY_REPORT_SUBMITTED",
      objectType: "MonthlyReport",
      objectId: report.id,
      subjectUserId: report.userId,
      details: { year: report.year, month: report.month },
    });
    return report;
  });
}

export async function uploadSignature(key: string, pngBase64: string) {
  return uploadSignaturePng(key, pngBase64);
}

/**
 * Every entry of a user for a data-subject export, soft-deleted ones included,
 * with the name of the child or pool it was for, and the signature an admin's
 * restore took off it (`previousSignatureKey`).
 */
export async function listAllEntriesForDataExport(userId: string) {
  return prisma.event.findMany({
    where: { userId },
    select: {
      id: true,
      type: true,
      date: true,
      startTime: true,
      endTime: true,
      note: true,
      signatureKey: true,
      previousSignatureKey: true,
      deleted: true,
      replacesEventId: true,
      createdAt: true,
      updatedAt: true,
      child: { select: { firstName: true, lastName: true } },
      pool: { select: { name: true } },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * The kept image of the signature a restore took off each of the given
 * entries (`previousSignatureKey`), whoever the entries belong to now. For a
 * data-subject export of the person who drew them.
 */
export async function listRemovedSignaturesForDataExport(eventIds: string[]) {
  if (eventIds.length === 0) return [];
  const events = await prisma.event.findMany({
    where: { id: { in: eventIds }, previousSignatureKey: { not: null } },
    select: { id: true, previousSignatureKey: true },
    orderBy: { id: "asc" },
  });
  return events.flatMap((event) =>
    event.previousSignatureKey
      ? [{ eventId: event.id, key: event.previousSignatureKey }]
      : [],
  );
}

/**
 * A user's monthly reports for a data-subject export. The storage key of the
 * supervisor's signature is not read: that image is the supervisor's data.
 */
export async function listMonthlyReportsForDataExport(userId: string) {
  return prisma.monthlyReport.findMany({
    where: { userId },
    select: {
      year: true,
      month: true,
      supervisorName: true,
      createdAt: true,
    },
    orderBy: [{ year: "asc" }, { month: "asc" }],
  });
}
