import { formatDate } from "@/lib/utils";
import { parseIsoDate } from "@/lib/dates";

/**
 * "Ferien (Herbstferien, bis 30.10.2026)": the holiday chip's tooltip, the
 * same in the child's and the Schulbegleiter's calendar.
 */
export function holidayTitle(h: {
  name: string | null;
  /** YYYY-MM-DD */
  endDate: string;
}): string {
  return `Ferien (${h.name ?? "Schulferien"}, bis ${formatDate(parseIsoDate(h.endDate))})`;
}
