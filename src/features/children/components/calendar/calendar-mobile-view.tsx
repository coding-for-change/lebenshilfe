"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Clock, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  todayBerlinUtcMidnight,
  todayIsoBerlin,
  weekdayIndex,
  type IsoDate,
} from "@/lib/dates";
import type { DayBlock } from "@/lib/block-plan";
import { DayQuickAddSection } from "./day-quick-add";
import { blockPeopleLabel, type PlanPersonOption } from "./block-dialog";
import {
  DAY_LABELS_DE,
  DAY_SHORT_DE,
  dayMonthLabel,
  dayOfMonthLabel,
  einsatzHomeBlock,
  einsatzOutsideBlocks,
  germanWeekRangeLabel,
  parseTime,
  weekIsoDates,
} from "./week-utils";
import type {
  SerializedAbsence,
  SerializedPlan,
  SerializedWorkEvent,
} from "../../serialize";

type Props = {
  childId: string;
  /** Monday of the shown week, UTC midnight of its date (see week-utils.ts). */
  weekStart: Date;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onToday: () => void;
  plan: SerializedPlan;
  /** The child's blocks of each day Mo … So, as planned that date (#516). */
  dayPlans: DayBlock[][];
  absences: SerializedAbsence[];
  workEventsByDate: Map<string, SerializedWorkEvent[]>;
  schoolAssistantOptions: PlanPersonOption[];
  /** Opens a block of a day in the block dialog. */
  onOpenBlock: (weekday: number, day: DayBlock) => void;
  /** Opens the dialog for a new block on a day. */
  onCreateBlock: (weekday: number) => void;
  onChanged: () => void;
};

/**
 * The mobile counterpart of the 7-day drag grid: a week strip + a single-day
 * agenda. A whole day fits a phone, so every desktop capability is preserved —
 * blocks, who covers them, Vertretungen and sick days are created and edited
 * through the same dialogs as on the drag grid, the drag merely being
 * replaced by tapping. The Einsatz coverage cross-check is shown inline.
 */
export function CalendarMobileView({
  childId,
  weekStart,
  onPrevWeek,
  onNextWeek,
  onToday,
  plan,
  dayPlans,
  absences,
  workEventsByDate,
  schoolAssistantOptions,
  onOpenBlock,
  onCreateBlock,
  onChanged,
}: Props) {
  const todayIso = todayIsoBerlin();
  // Default to today's weekday in Berlin (the calendar opens on today's week).
  const [selectedWeekday, setSelectedWeekday] = useState<number>(() =>
    weekdayIndex(todayBerlinUtcMidnight()),
  );
  // The dates of the days Mo … So; a day shows and saves exactly its date.
  const weekDates = useMemo(() => weekIsoDates(weekStart), [weekStart]);
  const absencesByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAbsence>();
    for (const ab of absences) {
      const wd = weekDates.indexOf(ab.date);
      if (wd !== -1) map.set(wd, ab);
    }
    return map;
  }, [absences, weekDates]);

  const dayDots = useMemo(() => {
    const out: string[][] = [];
    for (let wd = 0; wd < 7; wd++) {
      const dots: string[] = [];
      const day = dayPlans[wd].filter((b) => !b.cancelled);
      if (day.length > 0) dots.push("bg-sky-500");
      if (day.some((b) => b.isVertretung)) dots.push("bg-amber-500");
      if (absencesByWeekday.get(wd)) dots.push("bg-red-500");
      out.push(dots);
    }
    return out;
  }, [dayPlans, absencesByWeekday]);

  const selectedIso = weekDates[selectedWeekday];
  const dayBlocks = dayPlans[selectedWeekday];
  // A block cancelled that day is listed, but is no planned time.
  const daySchedules = dayBlocks.filter((b) => !b.cancelled);
  const dayAbsence = absencesByWeekday.get(selectedWeekday) ?? null;
  const dayEinsaetze = workEventsByDate.get(selectedIso) ?? [];
  const scheduleSpans = daySchedules.map((s) => ({
    startHour: parseTime(s.startTime),
    endHour: parseTime(s.endTime),
  }));

  return (
    <div className="flex flex-col gap-3">
      {/* Week navigation */}
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="icon"
          onClick={onPrevWeek}
          aria-label="Vorherige Woche"
        >
          <ChevronLeft />
        </Button>
        <div className="flex flex-col items-center leading-tight">
          <span className="text-sm font-medium">
            {germanWeekRangeLabel(weekStart)}
          </span>
          <button
            type="button"
            onClick={onToday}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Heute
          </button>
        </div>
        <Button
          variant="outline"
          size="icon"
          onClick={onNextWeek}
          aria-label="Nächste Woche"
        >
          <ChevronRight />
        </Button>
      </div>

      {/* Week strip */}
      <div className="grid grid-cols-7 gap-1">
        {DAY_SHORT_DE.map((label, wd) => {
          const iso = weekDates[wd];
          const isSelected = wd === selectedWeekday;
          const isToday = iso === todayIso;
          return (
            <button
              key={label}
              type="button"
              onClick={() => setSelectedWeekday(wd)}
              aria-pressed={isSelected}
              className={cn(
                "flex min-h-[3.25rem] flex-col items-center gap-1 rounded-lg border py-1.5 text-xs transition-colors",
                isSelected
                  ? "border-primary bg-primary/10"
                  : "border-transparent hover:bg-accent",
                isToday && !isSelected && "text-primary",
              )}
            >
              <span className="uppercase text-muted-foreground">{label}</span>
              <span className="text-sm font-medium">
                {dayOfMonthLabel(iso)}
              </span>
              <span className="flex h-1.5 items-center gap-0.5">
                {dayDots[wd].map((c, i) => (
                  <span
                    key={i}
                    className={cn("size-1.5 rounded-full", c)}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <div className="text-sm font-semibold">
        {DAY_LABELS_DE[selectedWeekday]}, {dayMonthLabel(selectedIso)}
      </div>

      {/* Whole-day items: one person for the whole day, sick days. */}
      <section className="rounded-lg border p-3">
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Ganztägig
        </h4>
        <DayQuickAddSection
          isoDate={selectedIso as IsoDate}
          childId={childId}
          absence={dayAbsence}
          dayBlocks={daySchedules}
          plan={plan}
          schoolAssistantOptions={schoolAssistantOptions}
          onChanged={onChanged}
        />
      </section>

      {/* Stundenplan + Einsatz coverage cross-check. */}
      <section className="rounded-lg border p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Stundenplan
          </h4>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onCreateBlock(selectedWeekday)}
          >
            <Plus /> Hinzufügen
          </Button>
        </div>
        {dayBlocks.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Kein Stundenplan für diesen Tag.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {dayBlocks.map((s) => {
              const scheduleIndex = daySchedules.indexOf(s);
              const blockEinsaetze =
                scheduleIndex === -1
                  ? []
                  : dayEinsaetze.filter(
                      (e) =>
                        einsatzHomeBlock(e, scheduleSpans) === scheduleIndex,
                    );
              return (
                <li key={s.blockId}>
                  <button
                    type="button"
                    onClick={() => onOpenBlock(selectedWeekday, s)}
                    className={cn(
                      "w-full rounded-md border p-2 text-left transition-colors",
                      s.isVertretung
                        ? "border-amber-500/60 bg-amber-500/5 active:bg-amber-500/10"
                        : "border-sky-500/40 bg-sky-500/5 active:bg-sky-500/10",
                      s.cancelled && "border-dashed opacity-60",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Clock className="size-4 text-sky-600" />
                        <span
                          className={cn(
                            "tabular-nums",
                            s.cancelled && "line-through",
                          )}
                        >
                          {s.startTime}–{s.endTime}
                        </span>
                      </span>
                      <Pencil className="size-4 text-muted-foreground" />
                    </div>
                    <div className="mt-0.5 text-sm">
                      {blockPeopleLabel(s, plan)}
                    </div>
                    {blockEinsaetze.length > 0 ? (
                      <div className="mt-1.5 flex flex-col gap-1 border-t border-sky-500/20 pt-1.5">
                        {blockEinsaetze.map((e) => {
                          const exceeds = einsatzOutsideBlocks(
                            e,
                            scheduleSpans,
                          );
                          return (
                            <div
                              key={e.id}
                              className={cn(
                                "flex items-center gap-1.5 text-xs",
                                exceeds && "text-red-600 dark:text-red-400",
                              )}
                            >
                              <span
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  exceeds ? "bg-red-500" : "bg-sky-500",
                                )}
                              />
                              <span className="font-medium">{e.userName}</span>
                              <span className="tabular-nums">
                                {e.startTime}–{e.endTime}
                              </span>
                              {exceeds ? (
                                <span className="ml-auto font-medium">
                                  außerhalb
                                </span>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Logged Einsätze with no matching Stundenplan — surfaced so coverage
          gaps are visible (the desktop grid only shows these attached to a
          schedule block). */}
      {daySchedules.length === 0 && dayEinsaetze.length > 0 ? (
        <section className="rounded-lg border border-red-500/30 bg-red-500/5 p-3">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-red-600">
            Einsätze ohne Stundenplan
          </h4>
          <ul className="flex flex-col gap-1">
            {dayEinsaetze.map((e) => (
              <li
                key={e.id}
                className="flex items-center gap-1.5 text-xs"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-red-500" />
                <span className="font-medium">{e.userName}</span>
                <span className="tabular-nums">
                  {e.startTime}–{e.endTime}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
