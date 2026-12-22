"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CalendarGrid } from "./calendar-grid";
import { HandoverDialog } from "./handover-dialog";
import { MONTHS_LONG, isMonthOverInBerlin, isSameUtcDay } from "@/lib/dates";
import type { Event } from "@/generated/prisma";
import type { ChildSchoolHolidayItem, VertretungDay } from "./timesheet-shell";

type Props = {
  viewDate: Date;
  today: Date;
  selectedDate: Date;
  onViewDateChange: (d: Date) => void;
  onSelectDay: (d: Date) => void;
  events: Array<
    Pick<
      Event,
      "id" | "date" | "type" | "startTime" | "endTime" | "childId" | "updatedAt"
    > & {
      child: { firstName: string; lastName: string } | null;
    }
  >;
  lockedMonths: Set<string>;
  childSchoolHolidays?: ChildSchoolHolidayItem[];
  substituteOn?: VertretungDay[];
  /** The entries of any month that wait for the Schulbegleiter's confirmation. */
  entriesAwaitingConfirmation?: Array<Pick<Event, "date">>;
  /** Opens the confirmation of those entries. */
  onReviewCorrections?: () => void;
  /**
   * The Schulbegleiter's requests the admins have still to decide, with their
   * day (YYYY-MM-DD).
   */
  openRequests?: Array<{ date: string }>;
};

export function TabMonat({
  viewDate,
  today,
  selectedDate,
  onViewDateChange,
  onSelectDay,
  events,
  lockedMonths,
  childSchoolHolidays = [],
  substituteOn = [],
  entriesAwaitingConfirmation = [],
  onReviewCorrections,
  openRequests = [],
}: Props) {
  const year = viewDate.getUTCFullYear();
  const month = viewDate.getUTCMonth() + 1;
  const [handoverOpen, setHandoverOpen] = useState(false);

  const monthEvents = useMemo(
    () =>
      events.filter(
        (e) =>
          e.date.getUTCFullYear() === year &&
          e.date.getUTCMonth() + 1 === month,
      ),
    [events, year, month],
  );

  // The hand-over waits until these are confirmed (#466).
  const awaitingConfirmationCount = useMemo(
    () =>
      entriesAwaitingConfirmation.filter(
        (e) =>
          e.date.getUTCFullYear() === year &&
          e.date.getUTCMonth() + 1 === month,
      ).length,
    [entriesAwaitingConfirmation, year, month],
  );

  // The hand-over also waits until the admins have decided these (F11).
  const openRequestCount = useMemo(() => {
    const prefix = `${year}-${String(month).padStart(2, "0")}-`;
    return openRequests.filter((r) => r.date.startsWith(prefix)).length;
  }, [openRequests, year, month]);

  // Filter Vertretung days to the current month for the calendar.
  const monthSubstituteOn = useMemo(
    () =>
      substituteOn.filter((v) => {
        const d = new Date(v.date);
        return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month;
      }),
    [substituteOn, year, month],
  );

  const locked = lockedMonths.has(`${year}-${month}`);
  const monthCompleted = isMonthOverInBerlin(year, month);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Lehrer Ansicht
          </p>
          <h1 className="text-xl font-semibold">
            {MONTHS_LONG[month - 1]} {year}
          </h1>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            onClick={() =>
              onViewDateChange(new Date(Date.UTC(year, month - 2, 1)))
            }
            aria-label="Vorheriger Monat"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              onViewDateChange(
                new Date(
                  Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
                ),
              )
            }
          >
            Heute
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onViewDateChange(new Date(Date.UTC(year, month, 1)))}
            aria-label="Nächster Monat"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <Card className="p-3">
        <CalendarGrid
          year={year}
          month={month}
          today={today}
          selectedDate={
            isSameUtcDay(selectedDate, viewDate) ? selectedDate : viewDate
          }
          events={monthEvents}
          onSelectDay={onSelectDay}
          locked={locked}
          holidays={childSchoolHolidays}
          substituteOn={monthSubstituteOn}
        />
      </Card>

      <Button
        size="lg"
        className="w-full h-14"
        disabled={locked || !monthCompleted}
        onClick={() => setHandoverOpen(true)}
      >
        <ShieldCheck className="size-5" />
        {locked
          ? "Bereits an Lehrkraft übergeben"
          : !monthCompleted
            ? "Monat noch nicht abgeschlossen"
            : "An Lehrkraft übergeben"}
      </Button>

      <HandoverDialog
        open={handoverOpen}
        onOpenChange={setHandoverOpen}
        year={year}
        month={month}
        events={monthEvents}
        substituteOn={monthSubstituteOn}
        awaitingConfirmationCount={awaitingConfirmationCount}
        onReviewCorrections={onReviewCorrections}
        openRequestCount={openRequestCount}
      />
    </div>
  );
}
