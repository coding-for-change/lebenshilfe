// lint-as: src/features/timesheet/components/some-view.tsx
// "Now" and points in time are read by the Berlin clock.
import {
  currentMonthInBerlin,
  hourInBerlin,
  isWeekend,
  isoDateInBerlin,
  parseIsoDate,
  todayBerlinUtcMidnight,
  todayIsoBerlin,
  type IsoDate,
} from "@/lib/dates";
import { formatDate, formatDateInBerlin } from "@/lib/utils";

export function view(createdAt: Date, date: IsoDate) {
  return [
    currentMonthInBerlin(),
    hourInBerlin(),
    isWeekend(parseIsoDate(date)),
    isoDateInBerlin(createdAt),
    todayBerlinUtcMidnight(),
    todayIsoBerlin(),
    formatDate(date),
    formatDateInBerlin(createdAt),
  ];
}
