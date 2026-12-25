"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatIsoDateUtc } from "@/lib/utils";
import {
  MONTHS_SHORT,
  addDays,
  isoWeek,
  startOfWeekUtc,
  weekdayIndex,
} from "@/lib/dates";
import { DayStrip } from "@/components/calendar/day-strip";
import { ownDay, type OwnWeekPlan } from "./own-day";

type Props = {
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  today: Date;
  /** What the Schulbegleiter recorded, and the plan of the shown week. */
  plan: OwnWeekPlan;
};

export function WeekStrip({ selectedDate, onSelectDate, today, plan }: Props) {
  const monday = startOfWeekUtc(selectedDate);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const days = week.map((date) => {
    const day = ownDay(formatIsoDateUtc(date), plan);
    const recorded = day.lines.some((l) => l.kind === "recorded");
    return {
      isoDate: day.iso,
      mark: recorded
        ? ("recorded" as const)
        : day.lines.length > 0
          ? ("planned" as const)
          : null,
      tint: day.sick
        ? ("sbSick" as const)
        : day.holidays.length > 0 && day.lines.length === 0
          ? ("holiday" as const)
          : null,
    };
  });

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          KW {isoWeek(selectedDate)} ·{" "}
          {MONTHS_SHORT[selectedDate.getUTCMonth()]}{" "}
          {selectedDate.getUTCFullYear()}
        </p>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onSelectDate(addDays(selectedDate, -7))}
            aria-label="Vorherige Woche"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onSelectDate(today)}
          >
            Heute
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => onSelectDate(addDays(selectedDate, 7))}
            aria-label="Nächste Woche"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
      <DayStrip
        days={days}
        selected={weekdayIndex(selectedDate)}
        today={formatIsoDateUtc(today)}
        sickLabel="Krank"
        onSelect={(i) => onSelectDate(week[i])}
      />
    </div>
  );
}
