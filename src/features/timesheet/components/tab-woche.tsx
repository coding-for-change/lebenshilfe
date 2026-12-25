"use client";

import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  addDays,
  isoWeek,
  isoWeekYear,
  MONTHS_SHORT,
  startOfWeekUtc,
} from "@/lib/dates";
import { WeekRows } from "./week-rows";
import { ChildrenFilter, type ChildOption } from "./children-filter";
import type { Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import type {
  ChildSchoolHolidayItem,
  PendingIndirectRequestItem,
  PendingVertretungRequestItem,
  VertretungDay,
} from "./timesheet-shell";
import type { AssignedChildIdsByDate } from "../weekday";

type Props = {
  anchorDate: Date;
  onAnchorDateChange: (d: Date) => void;
  today: Date;
  onSelectDay: (d: Date) => void;
  onRequestNewEntry: () => void;
  assignedChildren: ChildOption[];
  selectedChildIds: string[];
  onSelectedChildIdsChange: (ids: string[]) => void;
  events: Array<
    Pick<Event, "id" | "date" | "type" | "startTime" | "endTime" | "childId">
  >;
  schedules: DatedBlock[];
  childSchoolHolidays?: ChildSchoolHolidayItem[];
  assignedChildIdsByDate: AssignedChildIdsByDate;
  substituteOn?: VertretungDay[];
  pendingVertretungRequests?: PendingVertretungRequestItem[];
  pendingIndirectRequests?: PendingIndirectRequestItem[];
  /** Whether the day (YYYY-MM-DD) has been loaded. */
  isKnown?: (iso: string) => boolean;
};

export function TabWoche({
  anchorDate,
  onAnchorDateChange,
  today,
  onSelectDay,
  onRequestNewEntry,
  assignedChildren,
  selectedChildIds,
  onSelectedChildIdsChange,
  events,
  schedules,
  childSchoolHolidays = [],
  assignedChildIdsByDate,
  substituteOn = [],
  pendingVertretungRequests = [],
  pendingIndirectRequests = [],
  isKnown = () => true,
}: Props) {
  const monday = startOfWeekUtc(anchorDate);
  const sunday = addDays(monday, 6);
  const rangeLabel =
    monday.getUTCMonth() === sunday.getUTCMonth()
      ? `${monday.getUTCDate()}.–${sunday.getUTCDate()}. ${MONTHS_SHORT[monday.getUTCMonth()]}`
      : `${monday.getUTCDate()}. ${MONTHS_SHORT[monday.getUTCMonth()]} – ${sunday.getUTCDate()}. ${MONTHS_SHORT[sunday.getUTCMonth()]}`;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-muted-foreground">
            KW {isoWeek(anchorDate)} · {isoWeekYear(anchorDate)}
          </p>
          <h1 className="text-xl font-semibold">{rangeLabel}</h1>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onAnchorDateChange(addDays(anchorDate, -7))}
            aria-label="Vorherige Woche"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onAnchorDateChange(today)}
          >
            Heute
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onAnchorDateChange(addDays(anchorDate, 7))}
            aria-label="Nächste Woche"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <ChildrenFilter
          options={assignedChildren}
          selected={selectedChildIds}
          onChange={onSelectedChildIdsChange}
        />
        <Button
          size="sm"
          onClick={onRequestNewEntry}
        >
          <Plus className="size-4" /> Neu
        </Button>
      </div>

      <WeekRows
        anchorDate={anchorDate}
        today={today}
        selectedChildIds={selectedChildIds}
        plan={{
          assignedChildren,
          events,
          schedules,
          childSchoolHolidays,
          assignedChildIdsByDate,
          substituteOn,
          pendingVertretungRequests,
          pendingIndirectRequests,
        }}
        isKnown={isKnown}
        onSelectDay={onSelectDay}
      />
    </div>
  );
}
