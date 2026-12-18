import { prisma } from "@/lib/prisma";
import { EventType, type Event, type Prisma } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { isBilledEntryType } from "../billed-entries";
import {
  entryAudit,
  entryChanges,
  recordAudit,
  type AuditActor,
} from "@/lib/audit";
import type { WorkEventInput, UpdateWorkEventInput } from "../schemas";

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
    orderBy: [{ date: order }, { createdAt: order }],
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

export async function createWorkEventAsAdmin(
  input: WorkEventInput,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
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

export async function updateWorkEventAsAdmin(
  id: string,
  input: UpdateWorkEventInput,
  actor: AuditActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({ where: { id } });
    // we care about what the original event looks like, not what admins moved around.
    if (existing.signatureKey) {
      await tx.event.update({
        where: { id },
        data: { deleted: true },
      });

      const replacement = await tx.event.create({
        data: {
          childId: existing.childId,
          userId: input.userId ?? existing.userId,
          type: existing.type,
          date: input.date
            ? new Date(`${input.date}T00:00:00.000Z`)
            : existing.date,
          startTime:
            input.startTime !== undefined
              ? input.startTime
              : existing.startTime,
          endTime:
            input.endTime !== undefined ? input.endTime : existing.endTime,
          note: input.note !== undefined ? input.note : existing.note,
          signatureKey: null,
          deleted: false,
          replacesEventId: existing.id,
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
    const updated = await tx.event.update({
      where: { id },
      data: {
        userId: input.userId ?? undefined,
        date: input.date ? new Date(`${input.date}T00:00:00.000Z`) : undefined,
        startTime: input.startTime !== undefined ? input.startTime : undefined,
        endTime: input.endTime !== undefined ? input.endTime : undefined,
        note: input.note !== undefined ? input.note : undefined,
      },
    });
    await recordAudit(
      tx,
      entryAudit("ENTRY_UPDATED", actor, existing, {
        mode: "in-place",
        ...entryChanges(existing, updated),
      }),
    );
    return updated;
  });
}

// Every delete by an admin is a soft delete, signed or not: the row stays (and
// shows as deleted in the child's history, where it can be restored), so the
// audit log keeps pointing at it and a deleted entry keeps its full content,
// the note included (issue #81). Only deleting the Schulbegleiter removes
// their entries; the audit records stay.
export async function deleteWorkEventAsAdmin(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUniqueOrThrow({ where: { id } });
    if (existing.deleted) return;
    await tx.event.update({ where: { id }, data: { deleted: true } });
    await recordAudit(
      tx,
      entryAudit("ENTRY_DELETED", actor, existing, { mode: "soft" }),
    );
  });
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
 * folders). Only the latest such key is kept on the row; an older one stays
 * in the Schulbegleiter's storage folder.
 */
export async function restoreWorkEventAsAdmin(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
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

    // Undoing an edit: the unsigned replacement that was created when this row
    // was soft-deleted leaves the calendar too, otherwise both versions would
    // appear. It is soft-deleted as well, so it stays on record.
    const replacements = await tx.event.findMany({
      where: { replacesEventId: id, signatureKey: null, deleted: false },
    });
    if (replacements.length > 0) {
      await tx.event.updateMany({
        where: { id: { in: replacements.map((r) => r.id) } },
        data: { deleted: true },
      });
    }

    // Restoring a deleted replacement re-applies its edit: the original it
    // replaced leaves the calendar again, so the entry is never counted twice.
    const original = target.replacesEventId
      ? await tx.event.findUnique({ where: { id: target.replacesEventId } })
      : null;
    const superseded = original && !original.deleted ? original : null;
    if (superseded) {
      await tx.event.update({
        where: { id: superseded.id },
        data: { deleted: true },
      });
    }

    const restored = await tx.event.findUniqueOrThrow({ where: { id } });
    await recordAudit(tx, [
      entryAudit("ENTRY_RESTORED", actor, restored, {
        signatureRemoved: removedSignatureKey !== null,
        // The image is kept (previousSignatureKey); its key stays out of the
        // log like every storage key.
        ...(removedSignatureKey ? { signatureImageKept: true } : {}),
      }),
      ...replacements.map((r) =>
        entryAudit("ENTRY_DELETED", actor, r, {
          mode: "soft",
          reason: "original-restored",
          originalEventId: id,
        }),
      ),
      ...(superseded
        ? [
            entryAudit("ENTRY_DELETED", actor, superseded, {
              mode: "soft",
              reason: "replacement-restored",
              replacementEventId: id,
            }),
          ]
        : []),
    ]);
    return restored;
  });
}

// ----- Taking back a correction ("Korrektur zurücknehmen") -----------------

type Db = Pick<Prisma.TransactionClient, "event">;
type Version = Pick<Event, "id" | "deleted" | "replacesEventId">;

const CANNOT_TAKE_BACK = "Die Korrektur kann nicht zurückgenommen werden:";

/**
 * Every version of an entry: the rows linked to it through
 * `replacesEventId`, in both directions (originals, corrections, corrections
 * of corrections).
 */
async function listVersions(db: Db, entry: Version): Promise<Version[]> {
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
 * Whether an admin's correction can be taken back, and the signed entry it
 * replaced. It can while the Schulbegleiter has not confirmed it: the
 * correction is live and unsigned, it replaced an entry that is deleted and
 * still signed, and no other version of that entry is live. Then bringing the
 * predecessor back with its signature leaves exactly one signed version live,
 * the one the Schulbegleiter signed. Otherwise `refusal` says why not.
 */
async function checkCorrectionTakeBack(
  db: Db,
  correction: Event | null,
): Promise<{ predecessor: Event } | { refusal: string }> {
  if (!correction) return { refusal: "Eintrag nicht gefunden." };
  const refuse = (why: string) => ({ refusal: `${CANNOT_TAKE_BACK} ${why}` });
  if (correction.deleted) return refuse("Sie ist gelöscht.");
  if (correction.signatureKey) {
    return refuse("Die Schulbegleitung hat sie schon bestätigt.");
  }
  const predecessor = correction.replacesEventId
    ? await db.event.findUnique({ where: { id: correction.replacesEventId } })
    : null;
  if (!predecessor) return refuse("Dieser Eintrag ist keine Korrektur.");
  if (!predecessor.deleted) {
    return refuse("Der ursprüngliche Eintrag ist nicht gelöscht.");
  }
  if (!predecessor.signatureKey) {
    return refuse("Der ursprüngliche Eintrag ist nicht unterschrieben.");
  }
  const versions = await listVersions(db, correction);
  if (versions.some((v) => v.id !== correction.id && !v.deleted)) {
    return refuse("Von diesem Eintrag gilt noch eine andere Version.");
  }
  return { predecessor };
}

/**
 * The corrections an admin can take back now (see checkCorrectionTakeBack),
 * for the rows of a history: the IDs of the corrections, and of the signed
 * originals a take-back would bring back with their signature, each with the
 * date of its correction. An admin can move a correction to another month, so
 * the open correction of a deleted, signed row is looked up too, even when it
 * is not among `events`. Only live, unsigned corrections are checked, so a
 * history without deleted, signed entries or open corrections costs no query.
 */
export async function findCorrectionsToTakeBack(
  events: Event[],
): Promise<{ corrections: Set<string>; originals: Map<string, Date> }> {
  const candidates = new Map<string, Event>();
  for (const event of events) {
    if (!event.deleted && !event.signatureKey && event.replacesEventId) {
      candidates.set(event.id, event);
    }
  }
  const signedOriginalIds = events
    .filter((e) => e.deleted && e.signatureKey)
    .map((e) => e.id);
  if (signedOriginalIds.length > 0) {
    const successors = await prisma.event.findMany({
      where: {
        replacesEventId: { in: signedOriginalIds },
        deleted: false,
        signatureKey: null,
      },
    });
    for (const s of successors) candidates.set(s.id, s);
  }

  const corrections = new Set<string>();
  const originals = new Map<string, Date>();
  for (const candidate of candidates.values()) {
    const check = await checkCorrectionTakeBack(prisma, candidate);
    if ("predecessor" in check) {
      corrections.add(candidate.id);
      originals.set(check.predecessor.id, candidate.date);
    }
  }
  return { corrections, originals };
}

/**
 * "Korrektur zurücknehmen": an admin takes back a correction the
 * Schulbegleiter has not confirmed yet. In one transaction the correction is
 * soft-deleted and the entry it replaced comes back with its signature
 * unchanged, so nobody has to sign again and the export bills it as signed.
 * Only `deleted` changes on both rows; every other field stays as it is.
 * One call takes back one correction, the latest: if the predecessor was
 * itself a correction the Schulbegleiter confirmed, that one counts again.
 * Every other case (an entry the Schulbegleiter withdrew, one an admin
 * deleted, a correction that was confirmed) keeps the unsigned restore
 * (restoreWorkEventAsAdmin).
 */
export async function takeBackCorrectionAsAdmin(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    const check = await checkCorrectionTakeBack(
      tx,
      await tx.event.findUnique({ where: { id } }),
    );
    if ("refusal" in check) throw new UserError(check.refusal);
    const { predecessor } = check;

    // Claims both rows on the state just checked: a confirmation or another
    // restore that got there first leaves one of them unmatched, and the
    // whole take-back is rolled back.
    const takenBack = await tx.event.updateMany({
      where: {
        id,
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
    if (takenBack.count === 0 || broughtBack.count === 0) {
      throw new UserError(
        `${CANNOT_TAKE_BACK} Der Eintrag wurde inzwischen geändert.`,
      );
    }

    const correction = await tx.event.findUniqueOrThrow({ where: { id } });
    const restored = await tx.event.findUniqueOrThrow({
      where: { id: predecessor.id },
    });
    await recordAudit(tx, [
      entryAudit("ENTRY_DELETED", actor, correction, {
        mode: "soft",
        reason: "correction-taken-back",
        originalEventId: restored.id,
      }),
      entryAudit("ENTRY_RESTORED", actor, restored, {
        signatureRemoved: false,
        reason: "correction-taken-back",
        correctionEventId: correction.id,
      }),
    ]);
    return { restored, correction };
  });
}

export async function listWorkEventsForChildInRange(
  childId: string,
  from: Date,
  to: Date,
): Promise<ChildWorkEvent[]> {
  return prisma.event.findMany({
    where: {
      childId,
      type: EventType.WORK,
      date: { gte: from, lte: to },
      deleted: false,
    },
    include: { user: true },
    orderBy: { date: "asc" },
  });
}
