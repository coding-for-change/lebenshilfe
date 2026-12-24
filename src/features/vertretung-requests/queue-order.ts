/**
 * What orders a row of the admins' list of requests in Handlungsbedarf: the
 * request's day, time, when it was sent and its id.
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
 * (markChecked): by day and time, then in the order the requests were sent,
 * then by id.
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
