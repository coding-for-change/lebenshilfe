import { updatedAtOf } from "@/lib/entry-version";

// The teacher signs the month as the hand-over dialog shows it (#524). The
// dialog sends the entries it counted, each with its version (entryVersion,
// src/lib/entry-version.ts), and the server hands the month over only while
// the month's live entries are exactly those, in those versions: none added,
// none withdrawn or deleted, none changed. So a change is caught even when the
// total happens to stay the same, for example an entry withdrawn and
// recorded again with the same times. Otherwise the server refuses with this
// message, nothing is signed, and the dialog closes and the page loads the
// month again.
export const HANDOVER_OUTDATED =
  "Die Einträge dieses Monats haben sich geändert, seit die Freigabe geöffnet wurde. Es wurde nichts unterschrieben. Bitte öffnen Sie die Freigabe erneut und prüfen Sie die neue Summe.";

/** An entry as the hand-over dialog counted it: its id and version. */
export type ShownMonthEntry = { id: string; version: string };

/**
 * Whether the month's live entries (`stored`) are exactly the ones the
 * dialog counted (`shown`), each in the version it showed.
 */
export function isMonthAsShown(
  stored: Array<{ id: string; updatedAt: Date }>,
  shown: ShownMonthEntry[],
): boolean {
  if (stored.length !== shown.length) return false;
  const shownVersions = new Map(
    shown.map((entry) => [entry.id, updatedAtOf(entry.version).getTime()]),
  );
  return stored.every(
    (entry) => shownVersions.get(entry.id) === entry.updatedAt.getTime(),
  );
}
