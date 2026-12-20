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
  "Die Änderung wurde inzwischen noch einmal angepasst. Bitte prüfe sie erneut.";
