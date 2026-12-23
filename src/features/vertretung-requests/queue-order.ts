/**
 * What orders a row of the admins' list of requests in Handlungsbedarf: a
 * request, or an entry with a shared-name note. For a request its day, time,
 * when it was sent and its id; for a note the day and time of its entry, when
 * the note was made (with the entry) and the note's id.
 */
export type QueueOrderKey = {
  date: Date;
  startTime: string | null;
  createdAt: Date;
  id: string;
};

/**
 * The order of the admins' list of requests in Handlungsbedarf (listQueue),
 * which "Alle Zuordnungen bestätigen" records its confirmations in too
 * (markChecked): by day and time, then in the order the requests were sent
 * and the entries with a note were saved, then by id. Requests and notes are
 * one list.
 */
export function byQueueOrder(a: QueueOrderKey, b: QueueOrderKey): number {
  return (
    a.date.getTime() - b.date.getTime() ||
    byText(a.startTime ?? "", b.startTime ?? "") ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    byText(a.id, b.id)
  );
}

/** "HH:MM" times and ids in code point order. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
