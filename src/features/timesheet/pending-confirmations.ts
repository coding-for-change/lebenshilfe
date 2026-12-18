/**
 * The entries that wait for the Schulbegleiter's confirming signature: work
 * and indirect entries without one, because an admin created, corrected or
 * restored them. They are billed only once confirmed (confirmWorkEvents).
 * Deleted entries are already left out by the server.
 */
export function entriesAwaitingConfirmation<
  T extends { type: string; signatureKey: string | null },
>(events: T[]): T[] {
  return events.filter(
    (e) => (e.type === "WORK" || e.type === "INDIRECT") && !e.signatureKey,
  );
}
