import type { Event, Prisma } from "@/generated/prisma";

// What makes an entry an open correction, in one place for both features
// that ask: the timesheet (the Schulbegleiter confirms or rejects it, and
// cannot delete it) and the children feature (the admin's history and sick-day
// list, and the take-back). Browser-safe: client components use it too.

/**
 * An admin's correction that waits for the Schulbegleiter: it replaced one of
 * their signed entries and is not signed yet. They confirm it, or reject it
 * ("Ablehnen"), which brings their signed entry back. They cannot delete it:
 * the entry it replaced would stay deleted, and the work would drop out of
 * the bill (#414). An admin edit replaces only a signed entry; an unsigned one
 * is changed in place, so the entry such a correction replaced was signed.
 */
export function isOpenCorrection(
  entry: Pick<Event, "deleted" | "replacesEventId" | "signatureKey">,
): boolean {
  return (
    !entry.deleted && entry.replacesEventId !== null && !entry.signatureKey
  );
}

/** The same rule as a database condition (isOpenCorrection). */
export const OPEN_CORRECTION = {
  deleted: false,
  replacesEventId: { not: null },
  signatureKey: null,
} satisfies Prisma.EventWhereInput;
