import "server-only";

import { prisma, withTransaction, type Db } from "@/lib/prisma";
import { EventType, type Event, type Prisma } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { updatedAtOf } from "@/lib/entry-version";
import { OPEN_CORRECTION } from "@/lib/open-correction";
import { deleteObjects } from "@/lib/storage";
import { signatureKeysInUse } from "@/lib/signature-references";
import {
  findOverlappingEntries as findEntriesOverlapping,
  lockChildren,
  runInChildrenTransaction,
  type EntrySlot,
} from "@/lib/entry-overlap";
import {
  runInOwnEntryTransaction,
  type OwnEntryPlace,
} from "@/lib/month-handover";
import {
  findHolidayOfChild as findChildHoliday,
  findHolidayOfPool as findPoolHoliday,
} from "@/lib/entry-holiday";
import {
  findOtherLiveSickDay as findOtherSickDay,
  lockOwnSickDays,
  type SickDaySlot,
} from "@/lib/own-sick-day";
import { ENTRY_ORDER } from "@/lib/list-order";
import { releaseMatchOfDeletedEntry } from "@/lib/unchecked-match";
import { isBilledEntryType } from "../billed-entries";
import {
  entryAudit,
  entryChanges,
  recordAudit,
  type AuditActor,
} from "@/lib/audit";
import type { WorkEventInput, UpdateWorkEventInput } from "../schemas";

/** The transaction client the facade hands back to these services. */
export type { Db };

export type ChildWorkEvent = Prisma.EventGetPayload<{
  include: { user: true };
}>;

export async function listWorkEventsForChild(
  childId: string,
  range?: { from: Date; to: Date },
  order: Prisma.SortOrder = "desc",
): Promise<ChildWorkEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
      // `range` bounds the query to one month (or one year for "Alle") so the
      // history view never loads a child's entire event history at once.
      ...(range ? { date: { gte: range.from, lt: range.to } } : {}),
    },
    include: { user: true },
    orderBy: [{ date: order }, { createdAt: order }, { id: order }],
  });
}

/**
 * Earliest and latest work/indirect event dates for a child, or null when the
 * child has none. Drives the history period picker's year range and its
 * default selection (most recent month with data) without loading every row.
 */
export async function getEventDateBoundsForChild(
  childId: string,
): Promise<{ earliest: Date; latest: Date } | null> {
  const { _min, _max } = await prisma.event.aggregate({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
    },
    _min: { date: true },
    _max: { date: true },
  });
  if (!_min.date || !_max.date) return null;
  return { earliest: _min.date, latest: _max.date };
}

/**
 * Stores an admin's new entry for the account `userId` (the facade found it
 * from the profile the admin picked), unsigned.
 */
export async function createWorkEventAsAdmin(
  input: Omit<WorkEventInput, "profileId"> & { userId: string },
  actor: AuditActor,
  db?: Db,
) {
  return withTransaction(db, async (tx) => {
    const event = await tx.event.create({
      data: {
        childId: input.childId,
        userId: input.userId,
        type: EventType.WORK,
        date: new Date(`${input.date}T00:00:00.000Z`),
        startTime: input.startTime,
        endTime: input.endTime,
        note: input.note ?? null,
      },
    });
    await recordAudit(tx, entryAudit("ENTRY_CREATED", actor, event));
    return event;
  });
}

/**
 * Locks the child's row until the transaction ends (SELECT … FOR UPDATE).
 * The admin changes that touch two versions of an entry (an edit of a signed
 * entry, a restore, taking back a correction) take it first, before they read
 * or lock any entry (runInEntryTransaction). So two of them never lock the
 * same two entries in opposite order, which would deadlock: they run one
 * after the other for a child. A new entry for the child waits for the lock
 * too, since its foreign-key check reads the locked row; so what a take-back
 * checks after taking it is everything there is.
 */
export async function lockChildEntries(childId: string, tx: Db) {
  await lockChildren(tx, [childId]);
}

/**
 * Runs `fn` in one transaction whose first statement locks the child
 * (runInChildrenTransaction): for a new entry, which has no row to start
 * from yet.
 */
export async function runInChildTransaction<T>(
  childId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInChildrenTransaction(prisma, [childId], fn);
}

/** As runInChildTransaction, for a change of several children's plans. */
export async function runInPlanTransaction<T>(
  childIds: string[],
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return runInChildrenTransaction(prisma, childIds, fn);
}

/**
 * Runs `fn` in one transaction that first takes, in the app's order (pool,
 * child, profile, user, entries), the locks of the entry `id`: its child
 * (lockChildren), for pool work its pool (lockPool, decided 2026-12-21), for
 * a sick day neither; then, for every entry, the person's profile (shared)
 * and user row (runInOwnEntryTransaction, the locks of the person's own
 * writes; the user row is also the lock of their sick days, lockOwnSickDays,
 * decided 2026-12-21). Only then does `fn` read or lock an entry. Deleting
 * the Schulbegleiter locks the profile and the user row before it deletes
 * their entries; an admin's edit that held the entry first and reached the
 * user row afterwards, through its correction's foreign key, waited for the
 * deletion in a circle, and MySQL cancelled one of them (#587).
 *
 * The entry is read before the transaction starts: a read inside it would
 * fix the transaction's snapshot before the locks are held, and later reads
 * would miss entries added while it waited. An entry's child and person
 * never change, nor does its pool (only deleting the pool clears it; then
 * there is no pool to lock).
 */
export async function runInEntryTransaction<T>(
  id: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  const entry = await prisma.event.findUnique({
    where: { id },
    select: { childId: true, poolId: true, userId: true },
  });
  if (!entry) return prisma.$transaction(fn);
  const place: OwnEntryPlace = entry.childId
    ? { childIds: [entry.childId] }
    : entry.poolId
      ? { poolId: entry.poolId }
      : { nowhere: true };
  return runInOwnEntryTransaction(prisma, entry.userId, place, fn);
}

/**
 * Runs `fn` in one transaction whose first statement locks the person's sick
 * days (src/lib/own-sick-day.ts): for a new sick day, which has no row to
 * start from yet.
 */
export async function runInSickDayTransaction<T>(
  userId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockOwnSickDays(tx, userId);
    return fn(tx);
  });
}

/**
 * The person's live sick day on the slot's day, other than the slot's
 * `excludeIds`, or null (src/lib/own-sick-day.ts).
 */
export async function findOtherLiveSickDay(slot: SickDaySlot, db: Db = prisma) {
  return findOtherSickDay(db, slot);
}

/**
 * The account of the Schulbegleiter with the profile `profileId`: null when
 * there is no such profile, or its invitation is still open (no account
 * yet, so no entries).
 */
export async function findSchoolAssistantUser(profileId: string) {
  const profile = await prisma.schoolAssistantProfile.findUnique({
    where: { id: profileId },
    select: { userId: true },
  });
  return profile?.userId ?? null;
}

/**
 * An own sick day an admin enters for a Schulbegleiter (decided 2026-12-21):
 * unsigned, so it waits in the Schulbegleiter's "Änderungen bestätigen" and
 * counts once they sign it. Its audit record has the date and whether there
 * is a note, never the note. Runs in the caller's transaction, which locked
 * the person first (runInSickDayTransaction).
 */
export async function createSickDayAsAdmin(
  input: { userId: string; date: Date; note: string | null },
  actor: AuditActor,
  tx: Db,
) {
  const event = await tx.event.create({
    data: {
      userId: input.userId,
      childId: null,
      type: EventType.SICK,
      date: input.date,
      startTime: null,
      endTime: null,
      note: input.note,
    },
  });
  await recordAudit(tx, entryAudit("ENTRY_CREATED", actor, event));
  return event;
}

/**
 * A person's live sick days from `from` (inclusive) to `to` (exclusive), by
 * day, for the admin's list on the Schulbegleiter's page.
 */
export async function listSickDaysOfUser(userId: string, from: Date, to: Date) {
  return prisma.event.findMany({
    where: {
      userId,
      type: EventType.SICK,
      deleted: false,
      date: { gte: from, lt: to },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * An admin's edit of the entry `existing`, read in the transaction `tx`
 * (runInEntryTransaction, taken by the facade, which checks the edit first).
 * A signed entry is replaced by an unsigned correction, an unsigned one is
 * changed in place. Each write claims the row on the version the admin's
 * dialog showed (`input.version`, entryVersion): live, and unchanged since.
 * If it changed (the Schulbegleiter withdrew or confirmed it, or someone else
 * edited it, while the dialog was open or at that very moment), nothing
 * changes and null comes back. The claim also keeps the signature as read, so
 * a signed entry is never changed in place, not even by a confirmation in the
 * same millisecond. A deleted entry is never edited: a "correction" of an
 * entry the Schulbegleiter withdrew could be taken back, and the withdrawn
 * hours would count again with the old signature (review of #380, D1).
 * The entry keeps its Schulbegleiter: `input.userId` is never written (the
 * facade refuses a different one). It keeps its child, or for pool work its
 * pool: a correction of signed pool work stays in the pool, so the pool
 * export bills it once confirmed.
 */
export async function updateWorkEventAsAdmin(
  existing: Event,
  input: Omit<UpdateWorkEventInput, "userId">,
  actor: AuditActor,
  tx: Db,
) {
  const { id } = existing;
  const claim = {
    id,
    deleted: false,
    signatureKey: existing.signatureKey,
    updatedAt: updatedAtOf(input.version),
  };
  // we care about what the original event looks like, not what admins moved around.
  if (existing.signatureKey) {
    const { count } = await tx.event.updateMany({
      where: claim,
      data: { deleted: true },
    });
    if (count === 0) return null;

    const replacement = await tx.event.create({
      data: {
        childId: existing.childId,
        poolId: existing.poolId,
        userId: existing.userId,
        type: existing.type,
        date: input.date
          ? new Date(`${input.date}T00:00:00.000Z`)
          : existing.date,
        startTime:
          input.startTime !== undefined ? input.startTime : existing.startTime,
        endTime: input.endTime !== undefined ? input.endTime : existing.endTime,
        note: input.note !== undefined ? input.note : existing.note,
        signatureKey: null,
        deleted: false,
        replacesEventId: existing.id,
        // A version of a Vertretung's entry stays linked to its request, so
        // undoing the Vertretung withdraws the correction too.
        requestId: existing.requestId,
      },
    });
    await recordAudit(tx, [
      entryAudit("ENTRY_UPDATED", actor, existing, {
        mode: "replaced",
        replacementEventId: replacement.id,
        ...entryChanges(existing, replacement),
      }),
      entryAudit("ENTRY_CREATED", actor, replacement),
    ]);
    return replacement;
  }

  // An unsigned entry (created or corrected by an admin) is changed in
  // place; the audit record keeps the old values of the structured fields.
  const { count } = await tx.event.updateMany({
    where: claim,
    data: {
      date: input.date ? new Date(`${input.date}T00:00:00.000Z`) : undefined,
      startTime: input.startTime !== undefined ? input.startTime : undefined,
      endTime: input.endTime !== undefined ? input.endTime : undefined,
      note: input.note !== undefined ? input.note : undefined,
    },
  });
  if (count === 0) return null;
  const updated = await tx.event.findUniqueOrThrow({ where: { id } });
  await recordAudit(
    tx,
    entryAudit("ENTRY_UPDATED", actor, existing, {
      mode: "in-place",
      ...entryChanges(existing, updated),
    }),
  );
  return updated;
}

// Every delete by an admin is a soft delete, signed or not: the row stays (and
// shows as deleted in the child's history, where it can be restored), so the
// audit log keeps pointing at it and a deleted entry keeps its full content,
// the note included (issue #81). Only deleting the Schulbegleiter removes
// their entries; the audit records stay.
// The entry of a Vertretung or indirect service matched by its typed name on
// submission, which waits for an admin's confirmation: when it was the
// request's last live entry, the match is taken back (decided 2026-12-23),
// so the request is open again in Handlungsbedarf and the Vertretung's
// blocks go (src/lib/unchecked-match.ts). That changes the Schulbegleiter's
// Vertretung, so the delete takes the locks of an admin's change of an
// entry first (runInEntryTransaction).
export async function deleteWorkEventAsAdmin(id: string, actor: AuditActor) {
  return runInEntryTransaction(id, async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({ where: { id } });
    if (existing.deleted) return;
    await tx.event.update({ where: { id }, data: { deleted: true } });
    await recordAudit(
      tx,
      entryAudit("ENTRY_DELETED", actor, existing, { mode: "soft" }),
    );
    await releaseMatchOfDeletedEntry(tx, existing, actor);
  });
}

/** A restore refuses with this when the versions it would withdraw changed. */
const VERSIONS_CHANGED =
  "Der Eintrag wurde inzwischen geändert. Bitte die Ansicht neu laden.";

function sameWithdrawals(
  withdrawn: Pick<Event, "id" | "signatureKey">[],
  expected: ExpectedWithdrawal[],
) {
  const key = (v: ExpectedWithdrawal) => `${v.id}:${v.signed}`;
  const actual = withdrawn
    .map((v) => key({ id: v.id, signed: v.signatureKey !== null }))
    .sort();
  const told = expected.map(key).sort();
  return actual.length === told.length && actual.every((k, i) => k === told[i]);
}

/**
 * Why a restore withdrew another version of the entry, for its audit record:
 * the restored row's own correction ("original-restored"), the original the
 * restored correction replaced ("replacement-restored"), or a version further
 * along the chain of corrections.
 */
function withdrawnOnRestore(
  version: Pick<Event, "id" | "replacesEventId">,
  restored: Pick<Event, "id" | "replacesEventId">,
) {
  if (version.replacesEventId === restored.id) {
    return {
      mode: "soft",
      reason: "original-restored",
      originalEventId: restored.id,
    };
  }
  if (restored.replacesEventId === version.id) {
    return {
      mode: "soft",
      reason: "replacement-restored",
      replacementEventId: restored.id,
    };
  }
  return {
    mode: "soft",
    reason: "other-version-restored",
    restoredEventId: restored.id,
  };
}

/**
 * Brings a deleted entry back. A billed entry (work, indirect) comes back
 * without its signature: a signed entry the Schulbegleiter withdrew and then
 * entered again would otherwise be billed twice. Like an admin's correction,
 * it is billed only after the Schulbegleiter confirms it with a new signature
 * (`signWorkEvents`). An entry that is never billed (a sick day) keeps its
 * signature.
 * The signature image is not deleted: its key moves to
 * `previousSignatureKey`, so the image stays as evidence that the entry was
 * once signed (billing records may have to be kept for years, #75). It goes
 * with the Schulbegleiter (listSignatureKeysForUser and their storage
 * folders). Only the latest such key is kept on the row: the key it replaces
 * comes back as `replacedSignatureKey`, for the caller to delete its image
 * once no row points at it (ChildrenFacade.restoreWorkEventAsAdmin).
 * The restored row becomes the only live version of its entry: every other
 * version is withdrawn (#396, see below).
 * Runs in the caller's transaction `tx` (runInEntryTransaction, taken by the
 * facade, which checks for an overlapping entry first, #412).
 */
/**
 * The live versions of an entry other than `id` itself: every live row linked
 * to it through `replacesEventId`, both ways, along the whole chain of
 * corrections (listEntryVersions), oldest first, with the person's name. What
 * a restore of `id` withdraws (restoreWorkEventAsAdmin), and what the admin is
 * told before it. None for an unknown id.
 */
export async function listOtherLiveVersions(id: string, db: Db = prisma) {
  const entry = await db.event.findUnique({
    where: { id },
    select: { id: true, deleted: true, replacesEventId: true },
  });
  if (!entry) return [];
  const ids = (await listEntryVersions(entry, db))
    .filter((v) => v.id !== id && !v.deleted)
    .map((v) => v.id);
  if (ids.length === 0) return [];
  return db.event.findMany({
    where: { id: { in: ids } },
    include: { user: { select: { name: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * The month of `date` when `userId` has handed it over to the teacher (a
 * monthly report exists for it), else null.
 */
export async function findHandedOverMonthOf(
  userId: string,
  date: Date,
  db: Db = prisma,
) {
  return db.monthlyReport.findFirst({
    where: {
      userId,
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
    },
    select: { year: true, month: true },
  });
}

/**
 * Every month `userId` has handed over to the teacher, for the warning when
 * an admin enters or moves a sick day into one (decided 2026-12-21). A few
 * rows per person and year.
 */
export async function listHandedOverMonthsOfUser(userId: string) {
  return prisma.monthlyReport.findMany({
    where: { userId },
    select: { year: true, month: true },
    orderBy: [{ year: "asc" }, { month: "asc" }],
  });
}

/** A version the admin was told a restore withdraws, and whether it was signed. */
export type ExpectedWithdrawal = { id: string; signed: boolean };

export async function restoreWorkEventAsAdmin(
  id: string,
  actor: AuditActor,
  tx: Db,
  expected?: ExpectedWithdrawal[],
) {
  const target = await tx.event.findUniqueOrThrow({ where: { id } });
  const removedSignatureKey = isBilledEntryType(target.type)
    ? target.signatureKey
    : null;

  // Claims the row: a live entry is never "restored", which would strip its
  // signature, and of two restores sent at once only the first goes through.
  const { count } = await tx.event.updateMany({
    where: { id, deleted: true },
    data: removedSignatureKey
      ? {
          deleted: false,
          signatureKey: null,
          previousSignatureKey: removedSignatureKey,
        }
      : { deleted: false },
  });
  if (count === 0) {
    throw new UserError("Dieser Eintrag ist nicht gelöscht.");
  }

  // After a restore exactly one version of the entry is live: the restored
  // one (#396). Every other version, that is every row linked to it through
  // `replacesEventId` along the whole chain of corrections, leaves the
  // calendar, signed or not. Undoing an edit withdraws its correction, also
  // one the Schulbegleiter already confirmed; restoring a correction
  // re-applies it and withdraws the original and any later correction.
  // Otherwise two versions would be billed once both are signed. They are
  // soft-deleted, so they stay on record. The locks taken first, the child's
  // or for pool work the pool's, then the person's profile and user row
  // (runInEntryTransaction), make two restores of the same entry run one
  // after the other, so the second sees what the first brought back.
  // `expected` is what the admin was told before confirming
  // (listOtherLiveVersions): if another version became live, or one was
  // confirmed or withdrawn since, nothing is restored.
  const withdrawn = await listOtherLiveVersions(id, tx);
  if (expected && !sameWithdrawals(withdrawn, expected)) {
    throw new UserError(VERSIONS_CHANGED);
  }
  // Each version is claimed on the state read just now: live, and signed
  // or not as it was. The Schulbegleiter's confirmation takes no child
  // lock, so it can sign a version between that read and this write. Then
  // nothing is restored, so the admin is never told less than what happens
  // and the audit records below describe the rows as they were withdrawn.
  if (withdrawn.length > 0) {
    const { count: claimed } = await tx.event.updateMany({
      where: {
        OR: withdrawn.map((v) => ({
          id: v.id,
          deleted: false,
          signatureKey: v.signatureKey,
        })),
      },
      data: { deleted: true },
    });
    if (claimed !== withdrawn.length) {
      throw new UserError(VERSIONS_CHANGED);
    }
  }

  const restored = await tx.event.findUniqueOrThrow({ where: { id } });
  await recordAudit(tx, [
    entryAudit("ENTRY_RESTORED", actor, restored, {
      signatureRemoved: removedSignatureKey !== null,
      // The image is kept (previousSignatureKey); its key stays out of the
      // log like every storage key.
      ...(removedSignatureKey ? { signatureImageKept: true } : {}),
    }),
    ...withdrawn.map((version) =>
      entryAudit(
        "ENTRY_DELETED",
        actor,
        version,
        withdrawnOnRestore(version, restored),
      ),
    ),
  ]);
  return {
    restored,
    replacedSignatureKey: removedSignatureKey
      ? target.previousSignatureKey
      : null,
  };
}

/**
 * Whether a row points at a signature image: as an entry's signature or as the
 * one a restore took off it, as a request's or as a monthly report's
 * (src/lib/signature-references.ts).
 */
export async function isSignatureKeyInUse(key: string) {
  return (await signatureKeysInUse(prisma, [key])).size > 0;
}

/** Deletes a signature image from storage. Never throws, see deleteObjects. */
export async function deleteSignatureFile(key: string) {
  return deleteObjects([key]);
}

/**
 * Records what became of the image of a signature a restore replaced on an
 * entry (see restoreWorkEventAsAdmin). Storage is not part of the restore's
 * transaction, so this is a record of its own, after it: counts only, no
 * storage key.
 */
export async function recordReplacedSignatureDeleted(
  actor: AuditActor,
  entry: Pick<Event, "id" | "childId" | "userId">,
  result: { deleted: number; failed: number },
) {
  await recordAudit(prisma, {
    actor,
    action: "SIGNATURE_FILES_DELETED",
    objectType: "Event",
    objectId: entry.id,
    childId: entry.childId,
    subjectUserId: entry.userId,
    details: { reason: "replaced-on-restore", ...result },
  });
}

// ----- Taking back a correction ("Korrektur zurücknehmen") -----------------
// The rules (which correction can be taken back, and why not) are in
// ChildrenFacade; these are the reads and writes they use.

export async function findEventById(id: string, db: Db = prisma) {
  return db.event.findUnique({ where: { id } });
}

type Version = Pick<Event, "id" | "deleted" | "replacesEventId">;

/**
 * Every version of an entry: the rows linked to it through
 * `replacesEventId`, in both directions (originals, corrections, corrections
 * of corrections).
 */
export async function listEntryVersions(
  entry: Version,
  db: Db = prisma,
): Promise<Version[]> {
  const found = new Map<string, Version>([[entry.id, entry]]);
  let frontier: Version[] = [entry];
  while (frontier.length > 0) {
    const next = await db.event.findMany({
      where: {
        OR: [
          { replacesEventId: { in: frontier.map((v) => v.id) } },
          {
            id: {
              in: frontier.flatMap((v) =>
                v.replacesEventId ? [v.replacesEventId] : [],
              ),
            },
          },
        ],
      },
      select: { id: true, deleted: true, replacesEventId: true },
    });
    frontier = next.filter((v) => !found.has(v.id));
    for (const v of frontier) found.set(v.id, v);
  }
  return [...found.values()];
}

/**
 * The live work and indirect entries of one person for one child, or their
 * pool work in one pool, on one day whose time overlaps
 * `startTime`–`endTime` (touching ends do not overlap), leaving out
 * `excludeIds`, earliest first. An entry without times counts as the whole
 * day. The query is shared with the other features that write entries
 * (src/lib/entry-overlap.ts, #412).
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

/** The open corrections (isOpenCorrection) that replace one of `ids`. */
export async function listOpenCorrectionsOf(ids: string[]) {
  return prisma.event.findMany({
    where: { AND: [OPEN_CORRECTION, { replacesEventId: { in: ids } }] },
  });
}

/**
 * Why a correction was withdrawn: an admin took it back ("Korrektur
 * zurücknehmen"), or the Schulbegleiter rejected it ("Ablehnen", #414).
 */
export type CorrectionWithdrawal =
  "correction-taken-back" | "correction-rejected";

/**
 * Soft-deletes a correction and brings back the entry it replaced, with its
 * signature, and records both (ENTRY_DELETED and ENTRY_RESTORED, with
 * `reason`). Only `deleted` changes on the two rows.
 * Each row is claimed on the state the caller checked: the correction live,
 * unsigned and replacing `predecessor`, the predecessor deleted and signed
 * with the same key. If either changed in between (the Schulbegleiter
 * confirmed the correction, someone restored or deleted a row), nothing is
 * recorded and null comes back; the caller then rolls the transaction back.
 */
export async function takeBackCorrectionRows(
  args: {
    correctionId: string;
    predecessor: Pick<Event, "id" | "signatureKey">;
    reason: CorrectionWithdrawal;
  },
  actor: AuditActor,
  tx: Db,
) {
  const { correctionId, predecessor, reason } = args;
  const takenBack = await tx.event.updateMany({
    where: {
      id: correctionId,
      deleted: false,
      signatureKey: null,
      replacesEventId: predecessor.id,
    },
    data: { deleted: true },
  });
  const broughtBack = await tx.event.updateMany({
    where: {
      id: predecessor.id,
      deleted: true,
      signatureKey: predecessor.signatureKey,
    },
    data: { deleted: false },
  });
  if (takenBack.count === 0 || broughtBack.count === 0) return null;

  const correction = await tx.event.findUniqueOrThrow({
    where: { id: correctionId },
  });
  const restored = await tx.event.findUniqueOrThrow({
    where: { id: predecessor.id },
  });
  await recordAudit(tx, [
    entryAudit("ENTRY_DELETED", actor, correction, {
      mode: "soft",
      reason,
      originalEventId: restored.id,
    }),
    entryAudit("ENTRY_RESTORED", actor, restored, {
      signatureRemoved: false,
      reason,
      correctionEventId: correction.id,
    }),
  ]);
  return { restored, correction };
}

/**
 * The entries of a child's calendar in a range (inclusive): work and
 * indirect entries that are not deleted, by date.
 */
export async function listCalendarEntriesForChildInRange(
  childId: string,
  from: Date,
  to: Date,
): Promise<ChildWorkEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: { in: [EventType.WORK, EventType.INDIRECT] },
      date: { gte: from, lte: to },
      deleted: false,
    },
    include: { user: true },
    orderBy: ENTRY_ORDER,
  });
}

/**
 * The accounts of the substitutes of a child's Vertretungen in a range
 * (inclusive). Profiles without an account (invitation pending) come back
 * with a null userId.
 */
export async function listChildCovererAccounts(
  childId: string,
  from: Date,
  to: Date,
) {
  const vertretungen = await prisma.vertretung.findMany({
    where: { childId, date: { gte: from, lte: to } },
    select: { substituteProfile: { select: { userId: true } } },
  });
  return {
    substituteUserIds: vertretungen.map((v) => v.substituteProfile.userId),
  };
}
