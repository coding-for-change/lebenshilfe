import { MONTHS_LONG, isValidIsoDate } from "@/lib/dates";

/** A month a Schulbegleiter handed over to the teacher. */
export type HandedOverMonth = { year: number; month: number };

/**
 * The warning when a sick day goes into a month the Schulbegleiter has
 * handed over to the teacher, like the restore's (#518): the sick day is not
 * in the month sum the teacher signed. A new sick day there, or one a change
 * moves there from another month (`from`, the sick day's day before the
 * change). A change that keeps it in its month warns not: the sick day was
 * there at the hand-over, signed (an unsigned one holds the hand-over back),
 * so it is in that sum. A warning only, the save stays allowed. Shared by
 * the sick-day list of a Schulbegleiter and the calendars' "+".
 */
export function handedOverWarning(
  date: string,
  months: HandedOverMonth[],
  from?: string,
) {
  if (!isValidIsoDate(date)) return null;
  if (from && from.slice(0, 7) === date.slice(0, 7)) return null;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (!months.some((m) => m.year === year && m.month === month)) return null;
  return `Der ${MONTHS_LONG[month - 1]} ${year} ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten.`;
}
