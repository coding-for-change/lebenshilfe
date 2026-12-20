// The children a Schulbegleiter is assigned to, per date. The children
// feature resolves them (Zuweisung version in effect, or the date's own
// change); the app gets them for the dates it loaded.

/** ISO date (YYYY-MM-DD) → ids of the children assigned that date. */
export type AssignedChildIdsByDate = Record<string, string[]>;

/**
 * The children assigned on a date (UTC midnight, as dates are stored); none
 * for a date still being typed (Invalid Date).
 */
export function childIdsForDate(
  assigned: AssignedChildIdsByDate,
  date: Date,
): string[] {
  if (Number.isNaN(date.getTime())) return [];
  return assigned[date.toISOString().slice(0, 10)] ?? [];
}

export function weekStartsSundayToWeekStartsMondayDayKeyTranslation(
  day: number,
) {
  return (day + 6) % 7;
}
