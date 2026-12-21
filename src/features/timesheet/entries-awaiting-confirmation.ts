import { MONTHS_LONG } from "@/lib/dates";

// The hand-over to the teacher waits until the Schulbegleiter has confirmed
// every entry of the month that awaits their confirmation (#466): an admin's
// correction, or an entry an admin added or restored for them, as listed in
// "Änderungen bestätigen" (AWAITING_CONFIRMATION in services/index.ts), so
// more than the admin's corrections alone. The teacher signs the month's
// total, and such an entry is billed only once it is confirmed. The server refuses the hand-over with this message, and the
// hand-over dialog shows it.
export function entriesAwaitingConfirmationMessage(count: number): string {
  return count === 1
    ? "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst."
    : `Es gibt noch ${count} offene Korrekturen in diesem Monat. Bitte prüfen Sie sie zuerst.`;
}

// "Änderungen bestätigen" signs only the entries as the dialog showed them
// (#491). When one of them changed since (an admin edited it again, deleted
// or took it back, or it was confirmed elsewhere), the server confirms
// nothing and answers with this; the dialog then loads the entries again.
export const CONFIRMATION_OUTDATED =
  "Die Einträge haben sich inzwischen geändert. Bitte prüfen Sie sie erneut.";

// An own sick day an admin entered or changed waits for the Schulbegleiter's
// signature like any entry (decided 2026-12-21). "Änderungen bestätigen"
// names it by its day, with the year (an entry can be from any month), and
// says who made the change, e.g. "Krankheitstag am 3. November 2026 (von der
// Verwaltung eingetragen)".
export function sickDayToConfirm(date: Date): string {
  return `Krankheitstag am ${date.getUTCDate()}. ${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Who made the sick day that waits: the admin entered it, or changed it. */
export function sickDayOrigin(isCorrection: boolean): string {
  return isCorrection
    ? "(von der Verwaltung geändert)"
    : "(von der Verwaltung eingetragen)";
}
