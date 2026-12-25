"use client";
import { runAction } from "@/lib/run-action";
import { savePlanChange } from "../../emptied-vertretungen";
import { useConfirm } from "@/components/use-confirm";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarCog } from "lucide-react";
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
  HOUR_HEIGHT,
  currentWeekStart,
  hoursToTime,
  packEvents,
  parseTime,
  snapHours,
  weekIsoDates,
  type CalendarEvent,
} from "@/components/calendar/week-utils";
import {
  HourExpander,
  HourRangeProvider,
  clampToRange,
  hourTop,
  hoursOf,
  useHourExpanders,
  visibleHourRange,
} from "@/components/calendar/visible-hours";
import {
  addDays,
  minutesInBerlin,
  parseIsoDate,
  todayIsoBerlin,
} from "@/lib/dates";
import { formatDate } from "@/lib/utils";
import { EventCreateForm } from "./event-create-dialog";
import {
  DayChip,
  NowLine,
  EntryOnlyBox,
  TINT_COLUMN,
  TINT_HEADER,
} from "@/components/calendar/plan-boxes";
import {
  CalendarToolbar,
  DayHead,
  addInCorner,
  weekColumns,
} from "@/components/calendar/week-head";
import { PlanBlockBox, ScheduleGhostBox } from "./plan-block-box";
import { BlockPanel, cardKey } from "./block-panel";
import {
  DETAILS_COLUMN_QUERY,
  DetailsColumn,
  WeekOverview,
} from "./details-column";
import { weekChecks, weekTotals } from "../../week-check";
import { useMediaQuery } from "@/hooks/use-media-query";
import { addBackScheduleTime } from "./add-back-schedule";
import type { DayContext } from "./block-sections";
import { useDeleteEntry } from "./use-delete-entry";
import { formLessons, weeklyBlocksOn } from "../../day-lessons";
import { holidayTitle } from "@/components/calendar/holiday-title";
import { buildChildDay, type ExtraBox, type PlanBox } from "../../child-day";
import { assignmentsOn, weeklyAssignmentsOn } from "../../assignments-on";
import { pastUntilFor } from "@/lib/calendar-fill";
import { DayQuickAddSection } from "./day-quick-add";
import { ChildPlacementBanner } from "./child-placement";
import { PlacingAnnouncer } from "./placing";
import type { PlaceStart, Placing } from "./placing";
import { CalendarMobileView } from "./calendar-mobile-view";
import { WeeklyPlanDialog } from "./weekly-plan-dialog";
import { ScheduleFormSheet } from "./schedule-form-sheet";
import {
  hasStundenplan,
  resolveDay,
  type DayOverride,
  type PlanVersion,
} from "@/lib/schedule";
import {
  listChildWeekEntriesAction,
  resetDayScheduleAction,
  setDayScheduleAction,
} from "../../actions";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedAssignmentSource,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedChildWeekEntries,
  SerializedWorkEvent,
} from "../../serialize";

/** Why the Stundenplan of a day can't be changed (column tint). */
const NO_EDIT_MESSAGE = {
  sick: "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar.",
  holiday: "Ferien – der Stundenplan ist an diesem Tag nicht änderbar.",
} as const;

const NO_ENTRIES: SerializedChildWeekEntries = { entries: [], sick: [] };

type SchoolAssistantOption = { id: string; name: string };

type Props = {
  childId: string;
  childLabel: string;
  /** Weekly Stundenplan versions; edited only in the "Wochenstundenplan" window. */
  schedulePlans: PlanVersion[];
  /** Dates with their own Stundenplan (changed in the calendar). */
  scheduleDays: DayOverride[];
  /** Zuweisungen per Schulbegleiter (versions + changed dates). */
  assignmentSources: SerializedAssignmentSource[];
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

export function KinderWeekCalendar({
  childId,
  childLabel,
  schedulePlans,
  scheduleDays,
  assignmentSources,
  absences,
  holidays,
  vertretungen,
  schoolAssistantOptions,
  onChanged: onPlanChanged,
}: Props) {
  // Monday of the shown week, UTC midnight of its date (see week-utils.ts).
  const [weekStart, setWeekStart] = useState<Date>(() => currentWeekStart());
  // The entries loaded last, and for which week; null = they failed to load.
  const [loaded, setLoaded] = useState<{
    key: string;
    week: SerializedChildWeekEntries | null;
  } | null>(null);
  // Counts up after a save. The week is loaded again then: who is reported
  // sick is loaded for the people planned with the child, and a save may have
  // planned someone else.
  const [saves, setSaves] = useState(0);
  const onChanged = () => {
    setSaves((n) => n + 1);
    onPlanChanged();
  };
  const [drag, setDrag] = useState<DragState>(null);
  const [createOpen, setCreateOpen] = useState(false);
  // "+" → Zuweisung or Vertretung waits for a tap on that day's Stundenplan
  // (decided 2026-12-24): the rest of the week is dimmed meanwhile.
  const [placingStart, setPlacingStart] = useState<
    (PlaceStart & { date: string }) | null
  >(null);
  const placing: Placing | undefined = placingStart
    ? { ...placingStart, onDone: () => setPlacingStart(null) }
    : undefined;
  const startPlacing = (date: string) => (start: PlaceStart) => {
    setOpenBlock(null);
    setPlacingStart({ ...start, date });
  };
  // The block whose panel the details column shows, and the card opened
  // first (wide screens; otherwise the panel opens at the block).
  const hasColumn = useMediaQuery(DETAILS_COLUMN_QUERY);
  const [openBlock, setOpenBlock] = useState<{
    date: string;
    id: string;
    focus: string | null;
  } | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();
  const gridRef = useRef<HTMLDivElement>(null);

  // The dates of the columns Mo … So. Everything a column shows or saves is
  // looked up by, or sent as, its date from this list.
  const weekDates = useMemo(() => weekIsoDates(weekStart), [weekStart]);
  const weekStartIso = weekDates[0];

  // An answer for a week no longer shown is dropped: it may arrive last.
  const weekKey = `${childId}|${weekStartIso}`;
  useEffect(() => {
    let cancelled = false;
    const show = (week: SerializedChildWeekEntries | null) => {
      if (!cancelled) setLoaded({ key: `${childId}|${weekStartIso}`, week });
    };
    runAction(listChildWeekEntriesAction(childId, weekStartIso))
      .then(show)
      .catch(() => show(null));
    return () => {
      cancelled = true;
    };
  }, [childId, weekStartIso, saves]);
  const shown = loaded?.key === weekKey ? loaded : null;
  const week = shown?.week ?? NO_ENTRIES;
  // Until the entries are there, no time counts as missing one.
  const entriesKnown = Boolean(shown?.week);
  const loadFailed = shown !== null && shown.week === null;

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
      const date = weekDates[weekday];
      return { date, ...resolveDay(schedulePlans, dayMap, date) };
    });
  }, [schedulePlans, scheduleDays, weekDates]);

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
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            setDayScheduleAction({
              confirmed,
              childId,
              date,
              blocks: blocks.map(({ startTime, endTime }) => ({
                startTime,
                endTime,
              })),
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success(message, {
        description: `Nur am ${formatDate(parseIsoDate(date))} – andere Tage bleiben unverändert.`,
      });
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    }
  }

  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(onChanged);

  async function resetDay(weekday: number) {
    const { date } = dayPlans[weekday];
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(resetDayScheduleAction(childId, date, confirmed)),
        ask,
      );
      if (!saved) return;
      toast.success("Wochenstundenplan gilt wieder.", {
        description: `Für ${formatDate(parseIsoDate(date))}.`,
      });
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Zurücksetzen fehlgeschlagen.",
      );
    }
  }

  const [weeklyPlanOpen, setWeeklyPlanOpen] = useState(false);
  // "Stundenplan für diesen Tag anlegen" from the banner: a new block of
  // that date (a Zuweisung needs one, decided by the developer 2026-12-24).
  const [newDayBlock, setNewDayBlock] = useState<string | null>(null);
  // "Stundenplan bearbeiten" from a block's panel or its handle ⋮⋮.
  const [editingBlock, setEditingBlock] = useState<{
    weekday: number;
    id: string;
  } | null>(null);

  // Map column → sick day on its date, restricted to the visible week.
  const absencesByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAbsence>();
    for (const ab of absences) {
      const wd = weekDates.indexOf(ab.date);
      if (wd !== -1) map.set(wd, ab);
    }
    return map;
  }, [absences, weekDates]);

  // The Zuweisung windows of each date of the visible week.
  const assignmentsByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAssignment[]>();
    weekDates.forEach((date, wd) =>
      map.set(wd, assignmentsOn(assignmentSources, date)),
    );
    return map;
  }, [assignmentSources, weekDates]);

  // Map ISO date string → vertretungen for that date (restricted to visible week).
  const vertretungenByDate = useMemo(() => {
    const map = new Map<string, SerializedVertretung[]>();
    for (const v of vertretungen) {
      if (!weekDates.includes(v.date)) continue;
      if (!map.has(v.date)) map.set(v.date, []);
      map.get(v.date)!.push(v);
    }
    return map;
  }, [vertretungen, weekDates]);

  // For each weekday in the visible week, the school holiday covering it (if
  // any), keeping the latest end date for the "bis …" hint. Compares the
  // YYYY-MM-DD strings.
  const holidayByWeekday = useMemo(() => {
    const map = new Map<number, SerializedSchoolHoliday>();
    for (let wd = 0; wd < 7; wd++) {
      const iso = weekDates[wd];
      let match: SerializedSchoolHoliday | null = null;
      for (const h of holidays) {
        if (iso < h.startDate || iso > h.endDate) continue;
        if (!match || h.endDate > match.endDate) match = h;
      }
      if (match) map.set(wd, match);
    }
    return map;
  }, [holidays, weekDates]);

  // Per weekday of the visible week: Stundenplan blocks filled by Zuweisung
  // and entries, entries outside the Stundenplan, and the column tint
  // (holidays / child sick: nothing planned; Vertretung).
  // "now" for Minusstunden: open Stundenplan time before it counts as missed.
  const todayIso = todayIsoBerlin();
  const nowMin = minutesInBerlin();
  const dayViews = useMemo(
    () =>
      dayPlans.map((plan, weekday) => {
        const view = buildChildDay({
          blocks: plan.blocks,
          weeklyBlocks:
            plan.source === "day"
              ? weeklyBlocksOn(schedulePlans, plan.date)
              : null,
          hasPlan: hasStundenplan(plan),
          assignments: assignmentsByWeekday.get(weekday) ?? [],
          weeklyAssignments: weeklyAssignmentsOn(assignmentSources, plan.date),
          vertretungen: vertretungenByDate.get(plan.date) ?? [],
          entries: workEventsByDate.get(plan.date) ?? [],
          sickUserIds: sickByDate.get(plan.date) ?? new Set(),
          absent: absencesByWeekday.has(weekday),
          holiday: holidayByWeekday.has(weekday),
          pastUntil: entriesKnown
            ? pastUntilFor(plan.date, todayIso, nowMin)
            : 0,
        });
        const planById = new Map(view.planBoxes.map((p) => [p.block.id, p]));
        const extraByKey = new Map(view.extraBoxes.map((x) => [x.key, x]));
        const events: CalendarEvent[] = [
          ...view.planBoxes.map((p) => ({
            layer: "schedule" as const,
            weekday,
            startHour: parseTime(p.start),
            endHour: parseTime(p.end),
            id: p.block.id,
            label: "",
          })),
          ...view.extraBoxes.map((x) => ({
            layer: "event" as const,
            weekday,
            startHour: parseTime(x.start),
            endHour: parseTime(x.end),
            id: x.key,
            label: "",
          })),
        ];
        return {
          view,
          items: packEvents(events).map((ev) => ({
            ev,
            plan: planById.get(ev.id) as PlanBox | undefined,
            extra: extraByKey.get(ev.id) as ExtraBox | undefined,
          })),
        };
      }),
    [
      dayPlans,
      schedulePlans,
      assignmentSources,
      assignmentsByWeekday,
      vertretungenByDate,
      workEventsByDate,
      sickByDate,
      absencesByWeekday,
      holidayByWeekday,
      entriesKnown,
      todayIso,
      nowMin,
    ],
  );

  // The week's hours reach everything drawn in it (visible-hours.tsx), so
  // the boxes above need no cutting.
  const [expanders, setExpanders] = useHourExpanders();
  const range = useMemo(
    () =>
      visibleHourRange(
        dayViews.flatMap(({ view }) => [
          ...view.planBoxes,
          ...view.extraBoxes,
          ...view.scheduleGhosts,
        ]),
        expanders,
      ),
    [dayViews, expanders],
  );
  const hours = hoursOf(range);
  // An empty weekend leaves its width to the school days.
  const narrow = weekDates.map(
    (date, weekday) =>
      weekday >= 5 &&
      dayViews[weekday].items.length === 0 &&
      dayViews[weekday].view.scheduleGhosts.length === 0 &&
      dayViews[weekday].view.unplaced.assignments.length === 0 &&
      dayViews[weekday].view.unplaced.vertretungen.length === 0 &&
      !absencesByWeekday.has(weekday) &&
      placingStart?.date !== date,
  );

  /** What the forms of a column's day need (see DayContext). */
  const contextOf = (weekday: number): DayContext => {
    const date = weekDates[weekday];
    return {
      childId,
      childName: childLabel,
      isoDate: date,
      lessons: formLessons(schedulePlans, dayPlans[weekday]),
      hasPlan: hasStundenplan(dayPlans[weekday]),
      blocks: dayPlans[weekday].blocks.map((b) => ({
        start: b.startTime,
        end: b.endTime,
      })),
      assignments: assignmentsByWeekday.get(weekday) ?? [],
      weeklyAssignments: weeklyAssignmentsOn(assignmentSources, date),
      vertretungen: vertretungenByDate.get(date) ?? [],
      sickUserIds: sickByDate.get(date),
      entries: dayViews[weekday].view.entries,
      schoolAssistantOptions,
      placing,
      onChanged,
    };
  };

  // Seven calendar days, not 7 × 24 hours: see week-utils.ts. Another week
  // ends a placing: its day is no longer shown.
  const goPrevWeek = () => {
    setPlacingStart(null);
    setWeekStart((w) => addDays(w, -7));
  };
  const goNextWeek = () => {
    setPlacingStart(null);
    setWeekStart((w) => addDays(w, 7));
  };
  const goToday = () => {
    setPlacingStart(null);
    setWeekStart(currentWeekStart());
  };
  // Looked up in what is shown now: gone with its week, or once a save
  // removed the block.
  const openWeekday = openBlock ? weekDates.indexOf(openBlock.date) : -1;
  const openBox =
    dayViews[openWeekday]?.view.planBoxes.find(
      (p) => p.block.id === openBlock?.id,
    ) ?? null;
  const closeBlock = () => setOpenBlock(null);
  const placingWeekday = placing ? weekDates.indexOf(placing.date) : -1;

  // Drag-to-create wiring on a per-day column.
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, weekday: number) => {
      if (e.button !== 0) return;
      const col = e.currentTarget;
      col.setPointerCapture(e.pointerId);
      const rect = col.getBoundingClientRect();
      const yToHour = (clientY: number) =>
        snapHours(range.start + (clientY - rect.top) / HOUR_HEIGHT);
      const startHour = clampToRange(yToHour(e.clientY), range);
      setDrag({ weekday, startHour, endHour: startHour + 0.5 });

      const onMove = (ev: PointerEvent) => {
        const next = clampToRange(yToHour(ev.clientY), range);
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
    [range],
  );

  // The grid shows Stundenplan blocks only; changing one changes that date.
  async function handleDeleteBlock(id: string) {
    const weekday = dayPlans.findIndex((d) =>
      d.blocks.some((b) => b.id === id),
    );
    if (weekday < 0) return;
    await saveDay(
      weekday,
      dayPlans[weekday].blocks.filter((b) => b.id !== id),
      "Block für diesen Tag entfernt.",
    );
  }

  async function handleMoveBlock(
    ev: CalendarEvent,
    newStartHour: number,
    newEndHour: number,
  ) {
    const startTime = hoursToTime(newStartHour);
    const endTime = hoursToTime(newEndHour);
    await saveDay(
      ev.weekday,
      dayPlans[ev.weekday].blocks.map((b) =>
        b.id === ev.id ? { ...b, startTime, endTime } : b,
      ),
      "Block für diesen Tag verschoben.",
    );
  }

  const dragSelection = useMemo(() => {
    if (!drag) return null;
    const a = Math.min(drag.startHour, drag.endHour);
    const b = Math.max(drag.startHour, drag.endHour);
    return { weekday: drag.weekday, startHour: a, endHour: b };
  }, [drag]);

  return (
    <>
      {confirmDialog}
      {entryDialog}
      {loadFailed ? (
        <p
          role="alert"
          className="mb-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          Die Einträge dieser Woche konnten nicht geladen werden. Der Kalender
          zeigt nur die Planung. Bitte die Ansicht neu laden.
        </p>
      ) : null}

      {placing && placingWeekday >= 0 ? (
        <div className="mb-3">
          <ChildPlacementBanner
            placing={placing}
            sections={dayViews[placingWeekday].view.planBoxes.flatMap(
              (p) => p.sections,
            )}
            unplaced={dayViews[placingWeekday].view.unplaced}
            noStundenplan={dayPlans[placingWeekday].blocks.length === 0}
            onAddDaySchedule={() => setNewDayBlock(placing.date)}
            onOpenWeeklyPlan={() => setWeeklyPlanOpen(true)}
            childId={childId}
            childName={childLabel}
            lessons={formLessons(schedulePlans, dayPlans[placingWeekday])}
            assignments={assignmentsByWeekday.get(placingWeekday) ?? []}
            weeklyAssignments={weeklyAssignmentsOn(
              assignmentSources,
              placing.date,
            )}
            schoolAssistantOptions={schoolAssistantOptions}
            childSick={absencesByWeekday.has(placingWeekday)}
            onChanged={onChanged}
          />
        </div>
      ) : null}

      {/* Desktop: the 7-day drag-to-create grid. Hidden on phones, where the
          grid would be unreadable and drag fights page scroll. */}
      <div className="hidden flex-col gap-3 md:flex">
        <CalendarToolbar
          weekStart={weekStart}
          onPrev={goPrevWeek}
          onToday={goToday}
          onNext={goNextWeek}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeeklyPlanOpen(true)}
          >
            <CalendarCog />
            Wochenstundenplan
          </Button>
        </CalendarToolbar>

        <HourRangeProvider value={range}>
          <div className="flex items-start gap-4">
            <div
              className="min-w-0 flex-1 overflow-hidden rounded-md border bg-card"
              ref={gridRef}
            >
              <div
                className="grid border-b text-xs"
                style={weekColumns(narrow)}
              >
                <div />
                {DAY_LABELS_DE.map((label, weekday) => {
                  const isoDate = weekDates[weekday];
                  const dayAssignments =
                    assignmentsByWeekday.get(weekday) ?? [];
                  const dayAbsence = absencesByWeekday.get(weekday) ?? null;
                  const dayHoliday = holidayByWeekday.get(weekday) ?? null;
                  const dayVertretungen = vertretungenByDate.get(isoDate) ?? [];
                  const dayPlan = dayPlans[weekday];
                  const daySchedules = dayPlan.blocks.map((b) => ({
                    ...b,
                    weekday,
                  }));
                  return (
                    <DayHead
                      key={label}
                      weekday={weekday}
                      isoDate={isoDate}
                      today={isoDate === todayIso}
                      narrow={narrow[weekday]}
                      inert={placing !== undefined && placing.date !== isoDate}
                      className={cn(
                        // A Vertretung shows on its block, not on the whole day.
                        dayViews[weekday].view.tint &&
                          dayViews[weekday].view.tint !== "vertretung" &&
                          TINT_HEADER[dayViews[weekday].view.tint],
                        placing && placing.date !== isoDate && "opacity-40",
                      )}
                    >
                      {dayHoliday ? (
                        <DayChip
                          kind="holiday"
                          title={holidayTitle(dayHoliday)}
                        />
                      ) : null}
                      {dayHoliday ? null : (
                        <DayQuickAddSection
                          isoDate={isoDate}
                          childId={childId}
                          childName={childLabel}
                          lessons={formLessons(schedulePlans, dayPlan)}
                          assignments={dayAssignments}
                          absence={dayAbsence}
                          vertretungen={dayVertretungen}
                          unplaced={dayViews[weekday].view.unplaced}
                          entries={dayViews[weekday].view.entries}
                          weeklyAssignments={weeklyAssignmentsOn(
                            assignmentSources,
                            isoDate,
                          )}
                          daySchedules={daySchedules}
                          hasPlan={hasStundenplan(dayPlan)}
                          sickUserIds={sickByDate.get(isoDate)}
                          schoolAssistantOptions={schoolAssistantOptions}
                          onPlace={startPlacing(isoDate)}
                          placing={placing}
                          onOpenWeeklyPlan={() => setWeeklyPlanOpen(true)}
                          onChanged={onChanged}
                          addClassName={addInCorner(narrow[weekday])}
                        />
                      )}
                    </DayHead>
                  );
                })}
              </div>

              <HourExpander
                edge="earlier"
                range={range}
                open={expanders}
                onChange={setExpanders}
              />
              <div
                className="grid"
                style={weekColumns(narrow)}
              >
                {/* Hours gutter */}
                <div className="relative">
                  {hours.map((h) => (
                    <div
                      key={h}
                      style={{ height: HOUR_HEIGHT }}
                      className="pr-2 text-right text-xs text-muted-foreground tabular-nums"
                    >
                      {String(h).padStart(2, "0")}:00
                    </div>
                  ))}
                </div>

                {DAY_LABELS_DE.map((label, weekday) => {
                  const dayView = dayViews[weekday];
                  const placingHere = placing?.date === weekDates[weekday];
                  return (
                    <div
                      key={label}
                      inert={placing !== undefined && !placingHere}
                      className={cn(
                        "relative border-l select-none",
                        dayView.view.tint && TINT_COLUMN[dayView.view.tint],
                        placing && !placingHere && "opacity-40",
                      )}
                      onPointerDown={(e) => {
                        // While placing, a tap goes to a section, not a new block.
                        if (placing) return;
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
                        height: hours.length * HOUR_HEIGHT,
                        touchAction: "none",
                      }}
                    >
                      {hours.map((h) => (
                        <div
                          key={h}
                          style={{ height: HOUR_HEIGHT }}
                          className="border-b border-border/50"
                        />
                      ))}

                      {dayPlans[weekday].date === todayIso ? <NowLine /> : null}
                      <div
                        inert={placingHere}
                        className={cn(placingHere && "opacity-30")}
                      >
                        {dayView.view.scheduleGhosts.map((ghost) => (
                          <ScheduleGhostBox
                            key={`ghost-${ghost.key}`}
                            ghost={ghost}
                            onRestore={() =>
                              addBackScheduleTime({
                                childId,
                                date: dayPlans[weekday].date,
                                blocks: dayPlans[weekday].blocks,
                                weeklyBlocks:
                                  weeklyBlocksOn(
                                    schedulePlans,
                                    dayPlans[weekday].date,
                                  ) ?? [],
                                missing: ghost.missing,
                                onChanged,
                                ask,
                              })
                            }
                          />
                        ))}
                      </div>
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
                            sections={plan.sections}
                            people={plan.people}
                            unassigned={plan.unassigned}
                            sickOpen={plan.sickOpen}
                            dayChanged={dayPlans[weekday].source === "day"}
                            onResetDay={() => resetDay(weekday)}
                            entries={plan.entries}
                            context={contextOf(weekday)}
                            onMove={(s, e) => handleMoveBlock(ev, s, e)}
                            onEditSchedule={() =>
                              setEditingBlock({ weekday, id: ev.id })
                            }
                            onDelete={() => handleDeleteBlock(ev.id)}
                            onOpenPanel={
                              hasColumn
                                ? (focus) =>
                                    setOpenBlock({
                                      date: weekDates[weekday],
                                      id: ev.id,
                                      focus,
                                    })
                                : undefined
                            }
                            selected={
                              hasColumn &&
                              openBox !== null &&
                              openWeekday === weekday &&
                              openBox.block.id === ev.id
                            }
                          />
                        ) : extra ? (
                          <div
                            key={ev.id}
                            inert={placingHere}
                            className={cn(placingHere && "opacity-30")}
                          >
                            <EntryOnlyBox
                              ev={ev}
                              start={extra.start}
                              end={extra.end}
                              entries={extra.entries}
                              label={[
                                ...new Set(
                                  extra.entries.map((e) => e.userName),
                                ),
                              ].join(", ")}
                              onDelete={deleteEntry}
                            />
                          </div>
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
                              className="pointer-events-none absolute inset-x-1 z-30 rounded border-2 border-cal-plan bg-cal-plan/10"
                              style={{
                                top: hourTop(dragSelection.startHour, range),
                                height: Math.max(
                                  12,
                                  (dragSelection.endHour -
                                    dragSelection.startHour) *
                                    HOUR_HEIGHT,
                                ),
                              }}
                            >
                              <div className="absolute -top-5 left-0 rounded bg-cal-plan px-1.5 py-0.5 text-[10px] font-medium text-white">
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
                              childId={childId}
                              scheduleDate={
                                dayPlans[dragSelection.weekday].date
                              }
                              scheduleDayBlocks={
                                dayPlans[dragSelection.weekday].blocks
                              }
                              weekday={dragSelection.weekday}
                              startHour={dragSelection.startHour}
                              endHour={dragSelection.endHour}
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
              <HourExpander
                edge="later"
                range={range}
                open={expanders}
                onChange={setExpanders}
              />
            </div>
            {hasColumn ? (
              <DetailsColumn
                open={
                  openBlock && openBox
                    ? {
                        weekday: openWeekday,
                        isoDate: openBlock.date,
                        onClose: closeBlock,
                        panel: (
                          <BlockPanel
                            // A click on another section opens its card.
                            key={`${openBlock.id}|${openBlock.focus}`}
                            box={{
                              ...openBox,
                              block: {
                                start: openBox.block.startTime,
                                end: openBox.block.endTime,
                              },
                            }}
                            dayChanged={dayPlans[openWeekday].source === "day"}
                            onResetDay={() => resetDay(openWeekday)}
                            onEditSchedule={() =>
                              setEditingBlock({
                                weekday: openWeekday,
                                id: openBlock.id,
                              })
                            }
                            onDelete={() => handleDeleteBlock(openBlock.id)}
                            context={contextOf(openWeekday)}
                            focus={openBlock.focus}
                            onClose={closeBlock}
                          />
                        ),
                      }
                    : null
                }
                overview={
                  <WeekOverview
                    totals={weekTotals(dayViews.map((d) => d.view))}
                    checks={weekChecks(dayViews.map((d) => d.view))}
                    entriesKnown={entriesKnown}
                    weekDates={weekDates}
                    onOpen={({ weekday, blockId, section }) =>
                      setOpenBlock({
                        date: weekDates[weekday],
                        id: blockId,
                        focus: section ? cardKey(section) : null,
                      })
                    }
                  />
                }
              />
            ) : null}
          </div>
        </HourRangeProvider>

        <p className="text-xs text-muted-foreground">
          Tipp: Klicken und ziehen Sie in der Wochenansicht, um für{" "}
          <strong>{childLabel}</strong> an einem Tag einen Block hinzuzufügen.
          Ein Klick in einen Block öffnet seine Übersicht, mit einer Karte je
          Person; am Griff ⋮⋮ oben rechts im Block verschieben Sie ihn.
          Änderungen im Kalender gelten nur für diesen Tag; den Stundenplan für
          alle Wochen ändern Sie unter „Wochenstundenplan“.
        </p>
      </div>

      {/* Mobile: week strip + single-day agenda with full create/edit. */}
      <div className="md:hidden">
        <CalendarMobileView
          childId={childId}
          childName={childLabel}
          weekStart={weekStart}
          onPrevWeek={goPrevWeek}
          onNextWeek={goNextWeek}
          onToday={goToday}
          schedulePlans={schedulePlans}
          scheduleDays={scheduleDays}
          onOpenWeeklyPlan={() => setWeeklyPlanOpen(true)}
          assignmentSources={assignmentSources}
          absences={absences}
          vertretungen={vertretungen}
          workEventsByDate={workEventsByDate}
          entriesKnown={entriesKnown}
          sickByDate={sickByDate}
          holidays={holidays}
          schoolAssistantOptions={schoolAssistantOptions}
          placing={placing}
          onPlace={(date, start) => setPlacingStart({ ...start, date })}
          onChanged={onChanged}
        />
      </div>

      {editingBlock &&
      dayPlans[editingBlock.weekday].blocks.some(
        (b) => b.id === editingBlock.id,
      ) ? (
        <ScheduleFormSheet
          open
          onOpenChange={(open) => {
            if (!open) setEditingBlock(null);
          }}
          childId={childId}
          date={dayPlans[editingBlock.weekday].date}
          dayBlocks={dayPlans[editingBlock.weekday].blocks}
          dayLabel={`${DAY_LABELS_DE[editingBlock.weekday]}, ${formatDate(parseIsoDate(dayPlans[editingBlock.weekday].date))}`}
          schedule={dayPlans[editingBlock.weekday].blocks.find(
            (b) => b.id === editingBlock.id,
          )!}
          onChanged={onChanged}
        />
      ) : null}

      {newDayBlock !== null && weekDates.includes(newDayBlock) ? (
        <ScheduleFormSheet
          open
          onOpenChange={(open) => {
            if (!open) setNewDayBlock(null);
          }}
          childId={childId}
          date={newDayBlock}
          dayBlocks={dayPlans[weekDates.indexOf(newDayBlock)].blocks}
          dayLabel={`${DAY_LABELS_DE[weekDates.indexOf(newDayBlock)]}, ${formatDate(parseIsoDate(newDayBlock))}`}
          schedule={null}
          onChanged={onChanged}
        />
      ) : null}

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
      {/* Last, so the views keep their place. */}
      <PlacingAnnouncer />
    </>
  );
}
