// The teacher signs the month as the hand-over dialog shows it (#524). The
// dialog sends the entries it counted, each with its version (entryVersion,
// src/lib/entry-version.ts), and the server hands the month over only while
// the month's live entries are exactly those, in those versions: none added,
// none withdrawn or deleted, none changed. So a change is caught even when the
// total happens to stay the same, for example an entry withdrawn and
// recorded again with the same times. Otherwise the server refuses with this
// message, nothing is signed, and the dialog closes and the page loads the
// month again. What counts is the month as the dialog showed it when the
// teacher went on to sign ("Weiter zur Unterschrift"): the dialog shows what
// the page holds, and a reload of the page while the signature pad is open
// (AutoRefresh) doesn't change what is signed.
export const HANDOVER_OUTDATED =
  "Die Einträge dieses Monats haben sich geändert, seit Sie die Freigabe geöffnet haben. Es wurde nichts unterschrieben. Bitte öffnen Sie die Freigabe erneut und prüfen Sie die neue Summe.";

// The page loads no entries of a month more than six months back
// (loaded-range.ts, MONTHS_LOADED_BACK), so its dialog can't show them. Such
// a month is not offered for the hand-over, and says why (TabMonat); the
// server refuses a hand-over of it that doesn't match with the second text,
// rather than with HANDOVER_OUTDATED, as nothing changed.
export const MONTH_TOO_FAR_BACK =
  "Dieser Monat liegt mehr als sechs Monate zurück und kann hier nicht übergeben werden. Bitte wenden Sie sich an die Verwaltung.";
export const HANDOVER_TOO_FAR_BACK =
  "Dieser Monat liegt mehr als sechs Monate zurück und kann hier nicht übergeben werden. Es wurde nichts unterschrieben. Bitte wenden Sie sich an die Verwaltung.";

/**
 * An entry as the hand-over dialog counted it: its id and version. The
 * server compares them with the month's live entries (isExactlyAsShown in
 * src/lib/entry-version.ts).
 */
export type ShownMonthEntry = { id: string; version: string };
