import type { Event } from "@/generated/prisma";

/**
 * An admin's correction that waits for the Schulbegleiter: it replaced one of
 * their signed entries and is not signed yet. They confirm it, or reject it
 * ("Ablehnen"), which brings their signed entry back. They cannot delete it:
 * the entry it replaced would stay deleted, and the work would drop out of
 * the bill (#414).
 */
export function isOpenCorrection(
  entry: Pick<Event, "deleted" | "replacesEventId" | "signatureKey">,
) {
  return (
    !entry.deleted && entry.replacesEventId !== null && !entry.signatureKey
  );
}

/**
 * The question before "Ablehnen", in the day view and in "Änderungen
 * bestätigen" (RejectCorrectionDialog).
 */
export const REJECT_QUESTION = {
  title: "Korrektur ablehnen?",
  description:
    "Die Änderung der Verwaltung wird verworfen. Ihr ursprünglicher, unterschriebener Eintrag gilt wieder.",
};
export const REJECTED =
  "Korrektur abgelehnt. Ihr ursprünglicher Eintrag gilt wieder.";
