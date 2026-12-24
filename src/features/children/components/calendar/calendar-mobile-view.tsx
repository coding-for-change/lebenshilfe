"use client";
import { runAction } from "@/lib/run-action";
import { savePlanChange } from "../../emptied-vertretungen";
import { useConfirm } from "@/components/use-confirm";

import { useMemo, useState } from "react";
import {
  CalendarCog,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MobileSheet } from "@/components/mobile-sheet";
import { cn, formatDate } from "@/lib/utils";
import {
  minutesInBerlin,
  parseIsoDate,
  todayBerlinUtcMidnight,
  todayIsoBerlin,
  weekdayIndex,
} from "@/lib/dates";
import {
  hasStundenplan,
  resolveDay,
  type DayBlock,
  type DayOverride,
  type PlanVersion,
} from "@/lib/schedule";
import { DayQuickAddSection } from "./day-quick-add";
import type { PlaceStart, Placing } from "./placing";
import {
  PersonMissingLines,
  SickOpenLine,
  UnassignedLine,
  blockBadges,
  blockMarkWords,
} from "./plan-block-box";
import { BlockSectionRow, type DayContext } from "./block-sections";
import { useDeleteEntry } from "./use-delete-entry";
import { formLessons, weeklyBlocksOn } from "../../day-lessons";
import { holidayTitle } from "@/components/calendar/holiday-title";
import { buildChildDay } from "../../child-day";
import { assignmentsOn, weeklyAssignmentsOn } from "../../assignments-on";
import { pastUntilFor } from "@/lib/calendar-fill";
import {
  Badge,
  Badges,
  DayChip,
  DayNumber,
  DeviationAlert,
  FillDeviationLines,
  ENTRY_ONLY_FRAME,
  EntryList,
  FILL_CLASSES,
  FillLayer,
  GHOST_FRAME,
  PLAN_FRAME,
  TINT_HEADER,
  VERTRETUNG_MARK,
} from "@/components/calendar/plan-boxes";
import { TimeRangeFields } from "./event-form-shell";
import {
  DAY_LABELS_DE,
  DAY_SHORT_DE,
  dayMonthLabel,
  germanWeekRangeLabel,
  weekIsoDates,
} from "@/components/calendar/week-utils";
import { resetDayScheduleAction, setDayScheduleAction } from "../../actions";
import { addBackScheduleTime } from "./add-back-schedule";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedAssignmentSource,
  SerializedSchoolHoliday,
  SerializedVertretung,
  SerializedWorkEvent,
} from "../../serialize";

type SchoolAssistantOption = { id: string; name: string };

type Props = {
  childId: string;
  childName: string;
  /** Monday of the shown week, UTC midnight of its date (see week-utils.ts). */
  weekStart: Date;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onToday: () => void;
  /** Weekly Stundenplan versions and dates with their own Stundenplan. */
  schedulePlans: PlanVersion[];
  scheduleDays: DayOverride[];
  /** Opens the "Wochenstundenplan" window. */
  onOpenWeeklyPlan: () => void;
  /** Zuweisungen per Schulbegleiter (versions + changed dates). */
  assignmentSources: SerializedAssignmentSource[];
  absences: SerializedAbsence[];
  vertretungen: SerializedVertretung[];
  workEventsByDate: Map<string, SerializedWorkEvent[]>;
  /** False until the week's entries are loaded: then none counts as missing. */
  entriesKnown: boolean;
  /** Schulbegleiter reported sick per date. */
  sickByDate: Map<string, Set<string>>;
  holidays: SerializedSchoolHoliday[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** Tap-to-place in progress (the calendar shows its banner). */
  placing?: Placing;
  /** "+" → Zuweisung or Vertretung: start placing on that date. */
  onPlace: (date: string, start: PlaceStart) => void;
  onChanged: () => void;
};

type ScheduleSheetState =
  { mode: "create" } | { mode: "edit"; schedule: DayBlock } | null;

/**
 * The mobile counterpart of the 7-day drag grid: a week strip + a single-day
 * agenda. A whole day fits a phone, so every desktop capability is preserved —
 * Stundenplan/Zuweisung/Vertretung/Krankheit are created and edited through
 * touch forms (the same server actions the drag grid uses), the drag merely
 * being replaced by tapping. The Einsatz coverage cross-check is shown inline.
 */
export function CalendarMobileView({
  childId,
  childName,
  weekStart,
  onPrevWeek,
  onNextWeek,
  onToday,
  schedulePlans,
  scheduleDays,
  onOpenWeeklyPlan,
  assignmentSources,
  absences,
  vertretungen,
  workEventsByDate,
  entriesKnown,
  sickByDate,
  holidays,
  schoolAssistantOptions,
  placing,
  onPlace,
  onChanged,
}: Props) {
  const todayIso = todayIsoBerlin();
  // Default to today's weekday in Berlin (the calendar opens on today's week).
  const [selectedWeekday, setSelectedWeekday] = useState<number>(() =>
    weekdayIndex(todayBerlinUtcMidnight()),
  );
  // The dates of the days Mo … So; a day shows and saves exactly its date.
  const weekDates = useMemo(() => weekIsoDates(weekStart), [weekStart]);
  const [scheduleSheet, setScheduleSheet] = useState<ScheduleSheetState>(null);

  // The Stundenplan of each date of the visible week (the date's own, or the
  // weekly plan version in effect).
  const dayPlans = useMemo(() => {
    const dayMap = new Map(scheduleDays.map((d) => [d.date, d]));
    return Array.from({ length: 7 }, (_, wd) => {
      const date = weekDates[wd];
      return { date, ...resolveDay(schedulePlans, dayMap, date) };
    });
  }, [schedulePlans, scheduleDays, weekDates]);

  // The Zuweisung windows of each date of the visible week.
  const assignmentsByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAssignment[]>();
    weekDates.forEach((date, wd) =>
      map.set(wd, assignmentsOn(assignmentSources, date)),
    );
    return map;
  }, [assignmentSources, weekDates]);

  const absencesByWeekday = useMemo(() => {
    const map = new Map<number, SerializedAbsence>();
    for (const ab of absences) {
      const wd = weekDates.indexOf(ab.date);
      if (wd !== -1) map.set(wd, ab);
    }
    return map;
  }, [absences, weekDates]);

  const vertretungenByDate = useMemo(() => {
    const map = new Map<string, SerializedVertretung[]>();
    for (const v of vertretungen) {
      if (!weekDates.includes(v.date)) continue;
      if (!map.has(v.date)) map.set(v.date, []);
      map.get(v.date)!.push(v);
    }
    return map;
  }, [vertretungen, weekDates]);

  const dayDots = useMemo(() => {
    const out: string[][] = [];
    for (let wd = 0; wd < 7; wd++) {
      const iso = weekDates[wd];
      const dots: string[] = [];
      if (dayPlans[wd].blocks.length) dots.push("bg-sky-500");
      if (assignmentsByWeekday.get(wd)?.length) dots.push("bg-primary");
      // The legend's colour of a Vertretung (decided 2026-12-24).
      if (vertretungenByDate.get(iso)?.length) dots.push("bg-orange-500");
      if (absencesByWeekday.get(wd)) dots.push("bg-pink-500");
      out.push(dots);
    }
    return out;
  }, [
    weekDates,
    dayPlans,
    assignmentsByWeekday,
    vertretungenByDate,
    absencesByWeekday,
  ]);

  const { ask, dialog: confirmDialog } = useConfirm();
  const selectedIso = weekDates[selectedWeekday];
  const dayPlan = dayPlans[selectedWeekday];
  const daySchedules = dayPlan.blocks.map((b) => ({
    ...b,
    weekday: selectedWeekday,
  }));

  async function resetDay() {
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(resetDayScheduleAction(childId, dayPlan.date, confirmed)),
        ask,
      );
      if (!saved) return;
      toast.success("Wochenstundenplan gilt wieder.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Zurücksetzen fehlgeschlagen.",
      );
    }
  }
  const dayAssignments = assignmentsByWeekday.get(selectedWeekday) ?? [];
  const dayAbsence = absencesByWeekday.get(selectedWeekday) ?? null;
  const dayVertretungen = vertretungenByDate.get(selectedIso) ?? [];
  const dayHolidayEntry =
    holidays.find(
      (h) => selectedIso >= h.startDate && selectedIso <= h.endDate,
    ) ?? null;
  const weeklyAssignments = weeklyAssignmentsOn(assignmentSources, selectedIso);
  const childDay = buildChildDay({
    blocks: dayPlan.blocks,
    weeklyBlocks:
      dayPlan.source === "day"
        ? weeklyBlocksOn(schedulePlans, selectedIso)
        : null,
    hasPlan: hasStundenplan(dayPlan),
    assignments: dayAssignments,
    weeklyAssignments,
    vertretungen: dayVertretungen,
    entries: workEventsByDate.get(selectedIso) ?? [],
    sickUserIds: sickByDate.get(selectedIso) ?? new Set(),
    absent: dayAbsence !== null,
    holiday: dayHolidayEntry !== null,
    pastUntil: entriesKnown
      ? pastUntilFor(selectedIso, todayIso, minutesInBerlin())
      : 0,
  });
  const planBoxById = new Map(childDay.planBoxes.map((p) => [p.block.id, p]));
  const lessons = formLessons(schedulePlans, dayPlan);
  const context: DayContext = {
    childId,
    childName,
    isoDate: selectedIso,
    lessons,
    hasPlan: hasStundenplan(dayPlan),
    blocks: dayPlan.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
    assignments: dayAssignments,
    weeklyAssignments,
    vertretungen: dayVertretungen,
    sickUserIds: sickByDate.get(selectedIso),
    entries: childDay.entries,
    schoolAssistantOptions,
    placing,
    onChanged,
  };
  // While placing, only the day's sections (and chips) can be tapped.
  const still = placing !== undefined;
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(onChanged);

  return (
    <div className="flex flex-col gap-3">
      {confirmDialog}
      {entryDialog}
      {/* Week navigation */}
      <div
        inert={still}
        className={cn(
          "flex items-center justify-between gap-2",
          still && "opacity-40",
        )}
      >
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
      <div
        inert={still}
        className={cn("grid grid-cols-7 gap-1", still && "opacity-40")}
      >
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
              <DayNumber
                isoDate={iso}
                today={isToday}
              />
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

      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">
          {DAY_LABELS_DE[selectedWeekday]}, {dayMonthLabel(selectedIso)}
        </span>
        {dayHolidayEntry ? (
          <DayChip
            kind="holiday"
            title={holidayTitle(dayHolidayEntry)}
            className="w-auto"
          />
        ) : null}
      </div>

      {/* The day: sick day, what has no place in a block, and "+". None in
          the holidays: nothing is planned then. */}
      {dayHolidayEntry ? null : (
        <section className="rounded-lg border p-3">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Ganztägig
          </h4>
          <DayQuickAddSection
            isoDate={selectedIso}
            childId={childId}
            childName={childName}
            lessons={lessons}
            assignments={dayAssignments}
            absence={dayAbsence}
            vertretungen={dayVertretungen}
            unplaced={childDay.unplaced}
            entries={childDay.entries}
            weeklyAssignments={weeklyAssignments}
            daySchedules={daySchedules}
            hasPlan={hasStundenplan(dayPlan)}
            sickUserIds={sickByDate.get(selectedIso)}
            schoolAssistantOptions={schoolAssistantOptions}
            onPlace={(start) => onPlace(selectedIso, start)}
            placing={placing}
            onChanged={onChanged}
          />
        </section>
      )}

      {/* Why nothing is planned / Vertretung: tinted like the desktop column. */}
      {childDay.tint ? (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-sm",
            TINT_HEADER[childDay.tint],
          )}
        >
          {childDay.tint === "sick"
            ? "Kind krank – kein Einsatz geplant, Stundenplan nicht änderbar."
            : childDay.tint === "holiday"
              ? `${dayHolidayEntry?.name ?? "Ferien"} – kein Einsatz geplant, Stundenplan nicht änderbar.`
              : "Vertretung an diesem Tag."}
        </p>
      ) : null}

      {/* Stundenplan of this date: fill = Zuweisung / Eintrag. */}
      <section className="rounded-lg border p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Stundenplan
          </h4>
          <Button
            size="sm"
            variant="outline"
            // Nothing is planned on sick days or in the holidays (see the
            // note above), so the hidden Stundenplan can't be changed.
            disabled={
              still || childDay.tint === "sick" || childDay.tint === "holiday"
            }
            onClick={() => setScheduleSheet({ mode: "create" })}
          >
            <Plus /> Block
          </Button>
        </div>
        {/* The weekly Stundenplan where this date's leaves it out: faint,
            with "Wieder hinzufügen" (decided 2026-12-24). */}
        {childDay.scheduleGhosts.length > 0 ? (
          <ul
            inert={still}
            className={cn("mb-2 flex flex-col gap-2", still && "opacity-30")}
          >
            {childDay.scheduleGhosts.map((g) => (
              <li
                key={g.key}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs",
                  GHOST_FRAME,
                )}
              >
                <span className="text-muted-foreground">
                  Laut Wochenstundenplan{" "}
                  <span className="tabular-nums">
                    {g.start}–{g.end}
                  </span>
                  ; an diesem Tag nicht:{" "}
                  <span className="tabular-nums">
                    {g.missing.map((m) => `${m.start}–${m.end}`).join(", ")}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    addBackScheduleTime({
                      childId,
                      date: dayPlan.date,
                      blocks: dayPlan.blocks,
                      weeklyBlocks:
                        weeklyBlocksOn(schedulePlans, dayPlan.date) ?? [],
                      missing: g.missing,
                      onChanged,
                      ask,
                    })
                  }
                >
                  <Undo2 />
                  Wieder hinzufügen
                </Button>
              </li>
            ))}
          </ul>
        ) : dayPlan.source === "day" ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-xs text-sky-900 dark:text-sky-200">
            <span>Nur für diesen Tag geändert.</span>
            <button
              type="button"
              className="font-medium underline-offset-2 hover:underline"
              title="Setzt den ganzen Tag zurück: Alle Änderungen am Stundenplan dieses Tages gehen verloren."
              onClick={resetDay}
            >
              Wieder den Wochenstundenplan verwenden
            </button>
          </div>
        ) : null}
        {daySchedules.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Kein Stundenplan für diesen Tag.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {daySchedules.map((s) => {
              const box = planBoxById.get(s.id);
              return (
                <li
                  key={s.id}
                  className={cn(
                    "flex gap-2 rounded-md border p-2",
                    box ? PLAN_FRAME : "border-border text-muted-foreground",
                    box?.coverers.some((c) => c.vertretung) && VERTRETUNG_MARK,
                  )}
                >
                  <span
                    aria-hidden
                    className="relative w-3 shrink-0 overflow-hidden rounded-sm border"
                  >
                    {box ? (
                      <FillLayer
                        start={box.start}
                        end={box.end}
                        fills={box.fills}
                      />
                    ) : null}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={still}
                      aria-label={`Stundenplan ${s.startTime}–${s.endTime} bearbeiten${box ? blockMarkWords(box) : ""}`}
                      onClick={() =>
                        setScheduleSheet({ mode: "edit", schedule: s })
                      }
                      className="flex items-center justify-between gap-2 text-left active:brightness-95"
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="font-medium tabular-nums">
                          {s.startTime}–{s.endTime}
                        </span>
                        {box ? <Badges kinds={blockBadges(box)} /> : null}
                        {box?.alert ? <DeviationAlert /> : null}
                      </span>
                      <Pencil className="size-4 text-muted-foreground" />
                    </button>
                    {!box ? (
                      <span className="text-xs">Kein Einsatz geplant</span>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {box.sections.map((section) => (
                          <li key={section.key}>
                            <BlockSectionRow
                              section={section}
                              fills={box.fills}
                              context={context}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    {box ? <FillDeviationLines fills={box.fills} /> : null}
                    {box ? <PersonMissingLines people={box.people} /> : null}
                    {box ? <UnassignedLine spans={box.unassigned} /> : null}
                    {box ? <SickOpenLine spans={box.sickOpen} /> : null}
                    {box ? (
                      <EntryList
                        entries={box.entries}
                        onDelete={deleteEntry}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Recorded time outside the Stundenplan: Überstunden, violet. */}
      {childDay.extraBoxes.length > 0 ? (
        <section
          className={cn(
            "rounded-lg p-3",
            FILL_CLASSES.entryOnly,
            ENTRY_ONLY_FRAME,
          )}
        >
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-violet-800 dark:text-violet-200">
            Einträge ohne Stundenplan (Überstunden, +)
          </h4>
          <ul className="flex flex-col gap-2">
            {childDay.extraBoxes.map((x) => (
              <li key={x.key}>
                <div className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
                  {x.start}–{x.end}
                  <Badge
                    kind="plus"
                    labelled
                  />
                </div>
                <EntryList
                  entries={x.entries}
                  onDelete={deleteEntry}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {scheduleSheet ? (
        <ScheduleFormSheet
          open
          onOpenChange={(o) => {
            if (!o) setScheduleSheet(null);
          }}
          childId={childId}
          date={dayPlan.date}
          dayBlocks={dayPlan.blocks}
          dayLabel={`${DAY_LABELS_DE[selectedWeekday]}, ${formatDate(parseIsoDate(dayPlan.date))}`}
          schedule={
            scheduleSheet.mode === "edit" ? scheduleSheet.schedule : null
          }
          onChanged={onChanged}
        />
      ) : null}

      <Button
        variant="outline"
        disabled={still}
        onClick={onOpenWeeklyPlan}
      >
        <CalendarCog />
        Wochenstundenplan bearbeiten
      </Button>
    </div>
  );
}

function ScheduleFormSheet({
  open,
  onOpenChange,
  childId,
  date,
  dayBlocks,
  dayLabel,
  schedule,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  /** Only this date's Stundenplan changes. */
  date: string;
  dayBlocks: DayBlock[];
  dayLabel: string;
  schedule: DayBlock | null;
  onChanged: () => void;
}) {
  const isEdit = schedule != null;
  const [start, setStart] = useState(schedule?.startTime ?? "08:00");
  const [end, setEnd] = useState(schedule?.endTime ?? "13:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();

  async function handleSave() {
    setError(null);
    setBusy(true);
    try {
      const blocks = schedule
        ? dayBlocks.map((b) =>
            b.id === schedule.id ? { ...b, startTime: start, endTime: end } : b,
          )
        : [...dayBlocks, { id: "new", startTime: start, endTime: end }];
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
      toast.success(schedule ? "Block geändert." : "Block hinzugefügt.", {
        description: "Nur für diesen Tag – andere Tage bleiben unverändert.",
      });
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!schedule) return;
    setError(null);
    setBusy(true);
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            setDayScheduleAction({
              confirmed,
              childId,
              date,
              blocks: dayBlocks
                .filter((b) => b.id !== schedule.id)
                .map(({ startTime, endTime }) => ({ startTime, endTime })),
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success("Block für diesen Tag entfernt.");
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Löschen fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? "Block bearbeiten" : "Block hinzufügen"}
      description={dayLabel}
      footer={
        <>
          {isEdit ? (
            <Button
              type="button"
              variant="destructive"
              onClick={handleDelete}
              disabled={busy}
              className="mr-auto"
            >
              <Trash2 /> Löschen
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={busy}
          >
            {busy ? "Speichert…" : isEdit ? "Speichern" : "Anlegen"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {confirmDialog}
        <TimeRangeFields
          start={start}
          end={end}
          onStartChange={setStart}
          onEndChange={setEnd}
        />
        <p className="text-xs text-muted-foreground">
          Gilt nur für diesen Tag. Den Stundenplan für alle Wochen ändern Sie
          unter „Wochenstundenplan bearbeiten“.
        </p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </MobileSheet>
  );
}
