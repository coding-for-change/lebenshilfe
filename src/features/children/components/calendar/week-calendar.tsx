"use client";
import { runAction } from "@/lib/run-action";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarCog, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  DAY_LABELS_DE,
  DAY_SHORT_DE,
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  addDays,
  clampHours,
  germanWeekRangeLabel,
  hoursToTime,
  packEvents,
  parseTime,
  snapHours,
  startOfWeekMonday,
  type CalendarEvent,
} from "./week-utils";
import { formatDate, formatIsoDateLocal } from "@/lib/utils";
import { EventCreateForm } from "./event-create-dialog";
import {
  CalendarLegend,
  DayNumber,
  NowLine,
  TotalsLine,
  EntryOnlyBox,
  PlanBlockBox,
  TINT_COLUMN,
  TINT_HEADER,
} from "./plan-boxes";
import { buildChildDay, type ExtraBox, type PlanBox } from "../../child-day";
import { minutesOf, pastUntilFor, toMin } from "@/lib/calendar-fill";
import { DayQuickAddSection } from "./day-quick-add";
import { CalendarMobileView } from "./calendar-mobile-view";
import { WeeklyPlanDialog } from "./weekly-plan-dialog";
import { resolveDay, type DayOverride, type PlanVersion } from "@/lib/schedule";
import {
  deleteAbsenceAction,
  deleteAssignmentAction,
  listChildWeekEntriesAction,
  updateAssignmentAction,
  resetDayScheduleAction,
  setDayScheduleAction,
} from "../../actions";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedChildWeekEntries,
  SerializedWorkEvent,
} from "../../serialize";

/** Planned / recorded / Minus / Über minutes of a day of the child calendar. */
/** Why the Stundenplan of a day can't be changed (column tint). */
const NO_EDIT_MESSAGE = {
  sick: "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
  holiday: "Ferien – der Stundenplan ist an diesem Tag nicht änderbar.",
} as const;

function dayTotals(view: ReturnType<typeof buildChildDay>) {
  const fills = view.planBoxes.flatMap((p) => p.fills);
  const extra = view.extraBoxes.reduce(
    (m, x) => m + toMin(x.end) - toMin(x.start),
    0,
  );
  return {
    planned: view.planBoxes.reduce(
      (m, p) => m + toMin(p.block.endTime) - toMin(p.block.startTime),
      0,
    ),
    recorded:
      minutesOf(fills, "planEntry") + minutesOf(fills, "entryOnly") + extra,
    minus: minutesOf(fills, "planMissing"),
    over: minutesOf(fills, "entryOnly") + extra,
  };
}

/** "Anna" / "Anna, Ben (Tandem)" / "Vertretung: Ben" / null = keine. */
function coverersLabel(plan: PlanBox): string | null {
  if (plan.coverers.length === 0) return null;
  const names = plan.coverers.map((c) => c.name).join(", ");
  if (plan.coverers.some((c) => c.vertretung)) return `Vertretung: ${names}`;
  return plan.coverers.some((c) => c.tandem) ? `${names} (Tandem)` : names;
}

type SchoolAssistantOption = { id: string; name: string };

type Props = {
  childId: string;
  childLabel: string;
  /** Weekly Stundenplan versions; edited only in the "Wochenstundenplan" window. */
  schedulePlans: PlanVersion[];
  /** Dates with their own Stundenplan (changed in the calendar). */
  scheduleDays: DayOverride[];
  assignments: SerializedAssignment[];
  absences: SerializedAbsence[];
  holidays: SerializedSchoolHoliday[];
  vertretungen: SerializedVertretung[];
  schoolAssistantOptions: SchoolAssistantOption[];
  onChanged: () => void;
};

type DragState = {
  weekday: number;
  startHour: number;
  endHour: number;
} | null;

export type EventKind = "schedule" | "assignment" | "absence";

const HOURS = Array.from(
  { length: END_HOUR - START_HOUR + 1 },
  (_, i) => START_HOUR + i,
);

export function KinderWeekCalendar({
  childId,
  childLabel,
  schedulePlans,
  scheduleDays,
  assignments,
  absences,
  holidays,
  vertretungen,
  schoolAssistantOptions,
  onChanged,
}: Props) {
  const [weekStart, setWeekStart] = useState<Date>(() =>
    startOfWeekMonday(new Date()),
  );
  const [week, setWeek] = useState<SerializedChildWeekEntries>({
    entries: [],
    sick: [],
  });
  const [drag, setDrag] = useState<DragState>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const weekStartIso = formatIsoDateLocal(weekStart);
    runAction(listChildWeekEntriesAction(childId, weekStartIso))
      .then(setWeek)
      .catch(() => setWeek({ entries: [], sick: [] }));
  }, [childId, weekStart]);

  const workEventsByDate = useMemo(() => {
    const map = new Map<string, SerializedWorkEvent[]>();
    for (const e of week.entries) {
      if (!map.has(e.date)) map.set(e.date, []);
      map.get(e.date)!.push(e);
    }
    return map;
  }, [week]);

  // Schulbegleiter reported sick per date (their blocks lose the Zuweisung).
  const sickByDate = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const x of week.sick) {
      if (!map.has(x.date)) map.set(x.date, new Set());
      map.get(x.date)!.add(x.userId);
    }
    return map;
  }, [week]);

  // The Stundenplan of each date of the visible week: the date's own
  // Stundenplan if it was changed in the calendar, else the weekly plan
  // version in effect that day.
  const dayPlans = useMemo(() => {
    const dayMap = new Map(scheduleDays.map((d) => [d.date, d]));
    return Array.from({ length: 7 }, (_, weekday) => {
      const date = formatIsoDateLocal(addDays(weekStart, weekday));
      return { date, ...resolveDay(schedulePlans, dayMap, date) };
    });
  }, [schedulePlans, scheduleDays, weekStart]);

  /**
   * Changing the Stundenplan in the calendar only affects that one date: the
   * whole day is stored as the date's own Stundenplan.
   */
  async function saveDay(
    weekday: number,
    blocks: { startTime: string; endTime: string }[],
    message: string,
  ) {
    const { date } = dayPlans[weekday];
    try {
      await runAction(
        setDayScheduleAction({
          childId,
          date,
          blocks: blocks.map(({ startTime, endTime }) => ({
            startTime,
            endTime,
          })),
        }),
      );
      toast.success(message, {
        description: `Nur am ${formatDate(date)} – andere Tage bleiben unverändert.`,
      });
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    }
  }

  async function resetDay(weekday: number) {
    const { date } = dayPlans[weekday];
    try {
      await runAction(resetDayScheduleAction(childId, date));
      toast.success("Wochenstundenplan gilt wieder.", {
        description: `Für ${formatDate(date)}.`,
      });
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Zurücksetzen fehlgeschlagen.",
      );
    }
  }

  const [weeklyPlanOpen, setWeeklyPlanOpen] = useState(false);

  // Map absence date → entry, restricted to the visible week.
  // Use ISO string comparison (YYYY-MM-DD) to avoid local-vs-UTC timezone
  // issues: addDays uses raw ms (local midnight), but stored dates are UTC.
  const absencesByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAbsence>();
    const isoFrom = formatIsoDateLocal(weekStart);
    const isoTo = formatIsoDateLocal(addDays(weekStart, 6));
    for (const ab of absences) {
      if (ab.date < isoFrom || ab.date > isoTo) continue;
      // Parse as UTC to get the correct weekday.
      const wd = (new Date(ab.date).getUTCDay() + 6) % 7;
      map.set(wd, ab);
    }
    return map;
  }, [absences, weekStart]);

  const assignmentsByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAssignment[]>();
    for (const a of assignments) {
      if (!map.has(a.weekday)) map.set(a.weekday, []);
      map.get(a.weekday)!.push(a);
    }
    return map;
  }, [assignments]);

  // Map ISO date string → vertretungen for that date (restricted to visible week).
  // Use ISO string comparison (YYYY-MM-DD) to avoid local-vs-UTC timezone
  // issues: addDays uses raw ms (local midnight), but stored dates are UTC.
  const vertretungenByDate = useMemo(() => {
    const map = new Map<string, SerializedVertretung[]>();
    const isoFrom = formatIsoDateLocal(weekStart);
    const isoTo = formatIsoDateLocal(addDays(weekStart, 6));
    for (const v of vertretungen) {
      if (v.date < isoFrom || v.date > isoTo) continue;
      if (!map.has(v.date)) map.set(v.date, []);
      map.get(v.date)!.push(v);
    }
    return map;
  }, [vertretungen, weekStart]);

  // For each weekday in the visible week, the school holiday covering it (if
  // any), keeping the latest end date for the "bis …" hint. ISO-string compare
  // matches the absence handling and avoids timezone drift.
  const holidayByWeekday = useMemo(() => {
    const map = new Map<number, SerializedSchoolHoliday>();
    for (let wd = 0; wd < 7; wd++) {
      const iso = formatIsoDateLocal(addDays(weekStart, wd));
      let match: SerializedSchoolHoliday | null = null;
      for (const h of holidays) {
        if (iso < h.startDate || iso > h.endDate) continue;
        if (!match || h.endDate > match.endDate) match = h;
      }
      if (match) map.set(wd, match);
    }
    return map;
  }, [holidays, weekStart]);

  // Per weekday of the visible week: Stundenplan blocks filled by Zuweisung
  // and entries, entries outside the Stundenplan, and the column tint
  // (holidays / child sick: nothing planned; Vertretung).
  // "now" for Minusstunden: open Stundenplan time before it counts as missed.
  const todayIso = formatIsoDateLocal(new Date());
  const nowDate = new Date();
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  const dayViews = useMemo(
    () =>
      dayPlans.map((plan, weekday) => {
        const view = buildChildDay({
          weekday,
          blocks: plan.blocks,
          assignments,
          vertretungen: vertretungenByDate.get(plan.date) ?? [],
          entries: workEventsByDate.get(plan.date) ?? [],
          sickUserIds: sickByDate.get(plan.date) ?? new Set(),
          absent: absencesByWeekday.has(weekday),
          holiday: holidayByWeekday.has(weekday),
          pastUntil: pastUntilFor(plan.date, todayIso, nowMin),
        });
        const planById = new Map(view.planBoxes.map((p) => [p.block.id, p]));
        const extraByKey = new Map(view.extraBoxes.map((x) => [x.key, x]));
        const events: CalendarEvent[] = [
          ...view.planBoxes.map((p) => ({
            layer: "schedule" as const,
            weekday,
            startHour: clampHours(parseTime(p.start)),
            endHour: clampHours(parseTime(p.end)),
            id: p.block.id,
            label: "",
          })),
          ...view.extraBoxes.map((x) => ({
            layer: "event" as const,
            weekday,
            startHour: clampHours(parseTime(x.start)),
            endHour: clampHours(parseTime(x.end)),
            id: x.key,
            label: "",
          })),
        ];
        const totals = dayTotals(view);
        return {
          view,
          totals,
          items: packEvents(events).map((ev) => ({
            ev,
            plan: planById.get(ev.id) as PlanBox | undefined,
            extra: extraByKey.get(ev.id) as ExtraBox | undefined,
          })),
        };
      }),
    [
      dayPlans,
      assignments,
      vertretungenByDate,
      workEventsByDate,
      sickByDate,
      absencesByWeekday,
      holidayByWeekday,
      todayIso,
      nowMin,
    ],
  );

  const goPrevWeek = () => setWeekStart((w) => addDays(w, -7));
  const goNextWeek = () => setWeekStart((w) => addDays(w, 7));
  const goToday = () => setWeekStart(startOfWeekMonday(new Date()));

  // Drag-to-create wiring on a per-day column.
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, weekday: number) => {
      if (e.button !== 0) return;
      const col = e.currentTarget;
      col.setPointerCapture(e.pointerId);
      const rect = col.getBoundingClientRect();
      const yToHour = (clientY: number) =>
        snapHours(START_HOUR + (clientY - rect.top) / HOUR_HEIGHT);
      const startHour = clampHours(yToHour(e.clientY));
      setDrag({ weekday, startHour, endHour: startHour + 0.5 });

      const onMove = (ev: PointerEvent) => {
        const next = clampHours(yToHour(ev.clientY));
        setDrag((prev) =>
          prev
            ? {
                ...prev,
                endHour: next === prev.startHour ? next + 0.25 : next,
              }
            : prev,
        );
      };
      const onUp = () => {
        col.releasePointerCapture(e.pointerId);
        col.removeEventListener("pointermove", onMove);
        col.removeEventListener("pointerup", onUp);
        col.removeEventListener("pointercancel", onUp);
        setDrag((prev) => {
          if (!prev) return null;
          // Open dialog next render with the captured selection.
          queueMicrotask(() => setCreateOpen(true));
          return prev;
        });
      };
      col.addEventListener("pointermove", onMove);
      col.addEventListener("pointerup", onUp);
      col.addEventListener("pointercancel", onUp);
    },
    [],
  );

  async function handleDelete(layer: CalendarEvent["layer"], id: string) {
    if (layer === "event") return;
    try {
      if (layer === "assignment") await runAction(deleteAssignmentAction(id));
      else if (layer === "schedule") {
        const weekday = dayPlans.findIndex((d) =>
          d.blocks.some((b) => b.id === id),
        );
        if (weekday < 0) return;
        await saveDay(
          weekday,
          dayPlans[weekday].blocks.filter((b) => b.id !== id),
          "Block für diesen Tag entfernt.",
        );
        return;
      } else await runAction(deleteAbsenceAction(id));
      toast.success("Eintrag gelöscht.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
  }

  async function handleMove(
    ev: CalendarEvent,
    newStartHour: number,
    newEndHour: number,
  ) {
    try {
      const startTime = hoursToTime(newStartHour);
      const endTime = hoursToTime(newEndHour);
      if (ev.layer === "assignment") {
        await runAction(
          updateAssignmentAction(ev.id, {
            weekday: ev.weekday,
            startTime,
            endTime,
          }),
        );
      } else if (ev.layer === "schedule") {
        await saveDay(
          ev.weekday,
          dayPlans[ev.weekday].blocks.map((b) =>
            b.id === ev.id ? { ...b, startTime, endTime } : b,
          ),
          "Block für diesen Tag verschoben.",
        );
        return;
      } else {
        return;
      }
      toast.success("Verschoben.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Verschieben fehlgeschlagen.",
      );
    }
  }

  const dragSelection = useMemo(() => {
    if (!drag) return null;
    const a = Math.min(drag.startHour, drag.endHour);
    const b = Math.max(drag.startHour, drag.endHour);
    return { weekday: drag.weekday, startHour: a, endHour: b };
  }, [drag]);

  return (
    <>
      {/* Desktop: the 7-day drag-to-create grid. Hidden on phones, where the
          grid would be unreadable and drag fights page scroll. */}
      <div className="hidden flex-col gap-3 md:flex">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={goPrevWeek}
              aria-label="Vorherige Woche"
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={goToday}
            >
              Heute
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={goNextWeek}
              aria-label="Nächste Woche"
            >
              <ChevronRight />
            </Button>
          </div>
          <span className="text-sm font-medium">
            {germanWeekRangeLabel(weekStart)}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeeklyPlanOpen(true)}
          >
            <CalendarCog />
            Wochenstundenplan
          </Button>
        </div>

        <CalendarLegend />

        <div
          className="overflow-hidden rounded-md border bg-card"
          ref={gridRef}
        >
          <div className="grid grid-cols-[64px_repeat(7,1fr)] border-b bg-muted/40 text-xs">
            <div />
            {DAY_LABELS_DE.map((label, weekday) => {
              const date = addDays(weekStart, weekday);
              const isToday =
                formatIsoDateLocal(date) === formatIsoDateLocal(new Date());
              const dayAssignments = assignmentsByWeekday.get(weekday) ?? [];
              const dayAbsence = absencesByWeekday.get(weekday) ?? null;
              const dayHoliday = holidayByWeekday.get(weekday) ?? null;
              const isoDate = formatIsoDateLocal(date);
              const dayVertretungen = vertretungenByDate.get(isoDate) ?? [];
              const dayPlan = dayPlans[weekday];
              const daySchedules = dayPlan.blocks.map((b) => ({
                ...b,
                weekday,
              }));
              return (
                <div
                  key={label}
                  className={cn(
                    "flex min-w-0 flex-col items-center gap-1 border-l px-1.5 py-2 first:border-l-0",
                    isToday && "text-primary",
                    dayViews[weekday].view.tint &&
                      TINT_HEADER[dayViews[weekday].view.tint!],
                  )}
                >
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    {DAY_SHORT_DE[weekday]}
                  </div>
                  <DayNumber
                    date={date}
                    today={isToday}
                  />
                  {dayHoliday ? (
                    <div
                      className="w-full truncate rounded bg-emerald-700/20 px-1 py-0.5 text-center text-[10px] font-medium text-emerald-900"
                      title={`${dayHoliday.name ?? "Schulferien"} · bis ${formatDate(dayHoliday.endDate)}`}
                    >
                      {dayHoliday.name ?? "Schulferien"}
                    </div>
                  ) : null}
                  {dayPlan.source === "day" ? (
                    <div className="flex w-full items-center justify-between gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-1 py-0.5 text-[10px] text-sky-900 dark:text-sky-200">
                      <span
                        className="truncate font-medium"
                        title="Der Stundenplan wurde nur für diesen Tag geändert."
                      >
                        Nur dieser Tag
                      </span>
                      <button
                        type="button"
                        className="shrink-0 underline-offset-2 hover:underline"
                        title="Wieder den Wochenstundenplan verwenden"
                        onClick={() => resetDay(weekday)}
                      >
                        Zurücksetzen
                      </button>
                    </div>
                  ) : null}
                  {dayViews[weekday].totals.minus > 0 ||
                  dayViews[weekday].totals.over > 0 ? (
                    <TotalsLine
                      compact
                      {...dayViews[weekday].totals}
                    />
                  ) : null}
                  {dayViews[weekday].view.sickCoverers.map((name) => (
                    <div
                      key={name}
                      className="w-full truncate rounded bg-red-500/15 px-1 py-0.5 text-center text-[10px] font-medium text-red-900 dark:text-red-200"
                      title={`${name} ist krank gemeldet – ohne Vertretung fehlt die Zuweisung.`}
                    >
                      {name} krank
                    </div>
                  ))}
                  <DayQuickAddSection
                    weekday={weekday}
                    date={date}
                    childId={childId}
                    assignments={dayAssignments}
                    absence={dayAbsence}
                    vertretungen={dayVertretungen}
                    daySchedules={daySchedules}
                    schoolAssistantOptions={schoolAssistantOptions}
                    onChanged={onChanged}
                  />
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-[64px_repeat(7,1fr)]">
            {/* Hours gutter */}
            <div className="relative">
              {HOURS.map((h) => (
                <div
                  key={h}
                  style={{ height: HOUR_HEIGHT }}
                  className="border-b pr-2 text-right text-[11px] text-muted-foreground"
                >
                  {String(h).padStart(2, "0")}:00
                </div>
              ))}
            </div>

            {DAY_LABELS_DE.map((label, weekday) => {
              const dayView = dayViews[weekday];
              return (
                <div
                  key={label}
                  className={cn(
                    "relative border-l select-none",
                    dayView.view.tint && TINT_COLUMN[dayView.view.tint],
                  )}
                  onPointerDown={(e) => {
                    // Nothing is planned on sick days or in the holidays: the
                    // Stundenplan is hidden there, so it can't be changed.
                    const tint = dayView.view.tint;
                    if (tint === "sick" || tint === "holiday") {
                      if (e.button === 0) toast.info(NO_EDIT_MESSAGE[tint]);
                      return;
                    }
                    handlePointerDown(e, weekday);
                  }}
                  style={{
                    height: HOURS.length * HOUR_HEIGHT,
                    touchAction: "none",
                  }}
                >
                  {HOURS.map((h) => (
                    <div
                      key={h}
                      style={{ height: HOUR_HEIGHT }}
                      className="border-b border-border/50"
                    />
                  ))}

                  {dayPlans[weekday].date === todayIso ? <NowLine /> : null}
                  {dayView.items.map(({ ev, plan, extra }) =>
                    plan ? (
                      <PlanBlockBox
                        key={`plan-${ev.id}`}
                        ev={ev}
                        start={plan.start}
                        end={plan.end}
                        blockStart={plan.block.startTime}
                        blockEnd={plan.block.endTime}
                        fills={plan.fills}
                        coverersLabel={coverersLabel(plan)}
                        vertretung={plan.coverers.some((c) => c.vertretung)}
                        entries={plan.entries}
                        onMove={(s, e) => handleMove(ev, s, e)}
                        onDelete={() => handleDelete("schedule", ev.id)}
                      />
                    ) : extra ? (
                      <EntryOnlyBox
                        key={ev.id}
                        ev={ev}
                        start={extra.start}
                        end={extra.end}
                        entries={extra.entries}
                        label={[
                          ...new Set(extra.entries.map((e) => e.userName)),
                        ].join(", ")}
                      />
                    ) : null,
                  )}

                  {dragSelection && dragSelection.weekday === weekday ? (
                    <Popover
                      open={createOpen}
                      onOpenChange={(next) => {
                        if (!next) {
                          setCreateOpen(false);
                          setDrag(null);
                        }
                      }}
                    >
                      <PopoverAnchor asChild>
                        <div
                          className="pointer-events-none absolute inset-x-1 z-30 rounded border-2 border-sky-500 bg-sky-500/15"
                          style={{
                            top:
                              (dragSelection.startHour - START_HOUR) *
                              HOUR_HEIGHT,
                            height: Math.max(
                              12,
                              (dragSelection.endHour -
                                dragSelection.startHour) *
                                HOUR_HEIGHT,
                            ),
                          }}
                        >
                          <div className="absolute -top-5 left-0 rounded bg-sky-500 px-1.5 py-0.5 text-[10px] font-medium text-white">
                            {hoursToTime(dragSelection.startHour)}–
                            {hoursToTime(dragSelection.endHour)}
                          </div>
                        </div>
                      </PopoverAnchor>
                      <PopoverContent
                        side="right"
                        align="start"
                        sideOffset={8}
                        collisionPadding={12}
                        className="w-72 p-3"
                        onPointerDown={(e) => e.stopPropagation()}
                        onPointerDownOutside={(e) => e.stopPropagation()}
                      >
                        <EventCreateForm
                          kind="schedule"
                          childId={childId}
                          weekStart={weekStart}
                          scheduleDate={dayPlans[dragSelection.weekday].date}
                          scheduleDayBlocks={
                            dayPlans[dragSelection.weekday].blocks
                          }
                          weekday={dragSelection.weekday}
                          startHour={dragSelection.startHour}
                          endHour={dragSelection.endHour}
                          schoolAssistantOptions={schoolAssistantOptions}
                          onSaved={() => {
                            setCreateOpen(false);
                            setDrag(null);
                            onChanged();
                          }}
                          onCancel={() => {
                            setCreateOpen(false);
                            setDrag(null);
                          }}
                        />
                      </PopoverContent>
                    </Popover>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          Tipp: Klicke und ziehe in der Wochenansicht, um für{" "}
          <strong>{childLabel}</strong> an einem Tag einen Block hinzuzufügen.
          Änderungen im Kalender gelten nur für diesen Tag; den Stundenplan für
          alle Wochen ändern Sie unter „Wochenstundenplan“.
        </p>
      </div>

      {/* Mobile: week strip + single-day agenda with full create/edit. */}
      <div className="md:hidden">
        <CalendarMobileView
          childId={childId}
          weekStart={weekStart}
          onPrevWeek={goPrevWeek}
          onNextWeek={goNextWeek}
          onToday={goToday}
          schedulePlans={schedulePlans}
          scheduleDays={scheduleDays}
          onOpenWeeklyPlan={() => setWeeklyPlanOpen(true)}
          assignments={assignments}
          absences={absences}
          vertretungen={vertretungen}
          workEventsByDate={workEventsByDate}
          sickByDate={sickByDate}
          holidays={holidays}
          schoolAssistantOptions={schoolAssistantOptions}
          onChanged={onChanged}
        />
      </div>

      {weeklyPlanOpen ? (
        <WeeklyPlanDialog
          open
          onOpenChange={setWeeklyPlanOpen}
          childId={childId}
          childLabel={childLabel}
          versions={schedulePlans}
          onSaved={onChanged}
        />
      ) : null}
    </>
  );
}
