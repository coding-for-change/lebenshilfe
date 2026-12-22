import "server-only";

import { EventType, type Prisma } from "@/generated/prisma/client";
import { lockHandOver } from "./month-handover";

// One own sick day per Schulbegleiter and date (decided 2026-12-21): a person
// is ill on a day once, and the hand-over counts each sick day ("Krank").
// Every way an own sick day is made or brought back checks it: the
// Schulbegleiter's own report, the admin's new sick day and correction, a
// restore, and taking back or rejecting a correction. "Live" means not
// deleted, signed or not: a sick day an admin entered counts as soon as it is
// stored, though the Schulbegleiter still has to sign it.
//
// The check runs in the transaction that writes, after it has locked the
// person (lockOwnSickDays), so two writes at the same moment can't both pass
// it. Shared by the features that write sick days (timesheet, children), like
// the overlap check for work (entry-overlap.ts); each calls it from its
// services, and the rule (refuse) sits in its facade.

type Db = Prisma.TransactionClient;

/**
 * Locks the person's sick days until the transaction ends: the person's user
 * row, the lock the hand-over takes too (src/lib/month-handover.ts). So a
 * sick day an admin enters waits for a hand-over of its month, or the
 * hand-over sees it and waits for its confirmation. Take it first, before
 * reading any entry: a read before it would fix the transaction's snapshot.
 */
export async function lockOwnSickDays(tx: Db, userId: string) {
  await lockHandOver(tx, userId);
}

/** The day a sick day would take: whose, and when. */
export type SickDaySlot = {
  userId: string;
  date: Date;
  /** Entries to leave out: the entry itself, versions the write replaces. */
  excludeIds?: string[];
};

/**
 * The person's live sick day on `slot.date`, other than `excludeIds`, or
 * null.
 */
export async function findOtherLiveSickDay(tx: Db, slot: SickDaySlot) {
  return tx.event.findFirst({
    where: {
      userId: slot.userId,
      type: EventType.SICK,
      date: slot.date,
      deleted: false,
      id: { notIn: slot.excludeIds ?? [] },
    },
    select: { id: true, signatureKey: true },
  });
}

/**
 * The refusal of a second sick day for the same person and day. To the
 * Schulbegleiter it depends on the sick day already there: their own (signed)
 * needs nothing more, but one the admins entered or changed (unsigned) still
 * waits for their signature, so they are told where to sign it.
 */
export function sickDayTakenRefusal(
  to: "schulbegleiter" | "admin",
  existing: { signatureKey: string | null },
): string {
  if (to === "admin") {
    return "Die Schulbegleitung ist für diesen Tag bereits krank gemeldet. Der vorhandene Krankheitstag bleibt unverändert.";
  }
  return existing.signatureKey
    ? "Sie sind für diesen Tag bereits krank gemeldet. Sie müssen es nicht noch einmal melden."
    : "Die Verwaltung hat für diesen Tag bereits einen Krankheitstag eingetragen. Bitte bestätigen Sie ihn unter „Änderungen bestätigen“.";
}
