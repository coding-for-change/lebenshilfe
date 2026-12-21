// The hand-over to the teacher also waits until the admins have decided every
// request the Schulbegleiter sent for a day of the month (F11): a Vertretung
// or indirect service whose typed name still has to be matched to a child
// (src/lib/month-handover.ts). The server refuses the hand-over with this
// message, and the hand-over dialog shows it.
export function openRequestsMessage(count: number): string {
  return count === 1
    ? "Für diesen Monat ist noch 1 Antrag offen, den die Verwaltung zuordnen muss. Bitte warten Sie, bis er zugeordnet ist."
    : `Für diesen Monat sind noch ${count} Anträge offen, die die Verwaltung zuordnen muss. Bitte warten Sie, bis sie zugeordnet sind.`;
}
