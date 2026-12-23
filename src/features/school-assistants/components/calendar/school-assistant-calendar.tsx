"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CalendarCog,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn, formatIsoDateUtc } from "@/lib/utils";
import {
  addDays,
  minutesInBerlin,
  todayBerlinUtcMidnight,
  todayIsoBerlin,
  weekdayIndex,
} from "@/lib/dates";
import {
  DAY_LABELS_DE,
  DAY_SHORT_DE,
  END_HOUR,
  HOUR_HEIGHT,
  START_HOUR,
  clampHours,
  germanWeekRangeLabel,
  packEvents,
  currentWeekStart,
  parseTime,
  type CalendarEvent,
} from "@/components/calendar/week-utils";
import {
  CalendarLegend,
  DayNumber,
  NowLine,
  DeviationLines,
  LEGEND_GROUPS,
  TotalsLine,
  ENTRY_ONLY_FRAME,
  EntryList,
  EntryOnlyBox,
  FILL_CLASSES,
  FillLayer,
  GREYED_OUT_FRAME,
  PLAN_FRAME,
  TINT_COLUMN,
  TINT_HEADER,
  VERTRETUNG_MARK,
  slotStyle,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import {
  SchoolAssistantAssignmentForm,
  SchoolAssistantWeeklyPlanDialog,
} from "@/features/children";
import { getSchoolAssistantWeekAction } from "../../actions";
import { minutesOf, toMin } from "@/lib/calendar-fill";
import type { SerializedSchoolAssistantWeek } from "../../serialize";
import {
  buildSchoolAssistantWeek,
  type SbDay,
  type SbNote,
  type SbPlanBox,
} from "../../week";

const HOURS = Array.from(
  { length: END_HOUR - START_HOUR + 1 },
  (_, i) => START_HOUR + i,
);

// Same legend as the child calendar, worded for this view: it has no time
// "ohne Zuweisung" but the greyed-out time of a sick day, and a red day is
// the Schulbegleiter's sick day, not a child's.
const SB_LEGEND = LEGEND_GROUPS.map((g) => ({
  ...g,
  items: g.items.map((i) => {
    if (i.label === "ohne Zuweisung") {
      return {
        label: "entfällt (krank)",
        swatch: cn(FILL_CLASSES.greyedOut, GREYED_OUT_FRAME),
      };
    }
    return i.label === "Kind krank" ? { ...i, label: "krank" } : i;
  }),
}));

/** The Schulbegleiter is sick that day and recorded none of the block. */
const isGreyedOut = (box: SbPlanBox) =>
  box.fills.every((f) => f.kind === "greyedOut");

const NOTE_CLASSES: Record<SbNote["kind"], string> = {
  holiday: TINT_HEADER.holiday,
  sick: TINT_HEADER.sick,
  "self-sick": TINT_HEADER.sick,
  replaced: "bg-muted text-muted-foreground",
  "time-unknown": "bg-muted text-muted-foreground",
};

/** Whose calendar it is, and what to do once a Zuweisung was saved. */
type Planning = { profileId: string; onSaved: () => void };

/**
 * Calendar of one Schulbegleiter for admins: their Einsätze per week, derived
 * from the children's Stundenplan, Zuweisungen and Vertretungen, with their
 * entries. Their Zuweisungen are changed here or in the child's calendar (the
 * same records); Vertretungen, entries and Stundenpläne only there.
 */
export function SchoolAssistantCalendar({
  profileId,
  name,
}: {
  profileId: string;
  name: string;
}) {
  // Monday of the shown week, UTC midnight of its date (see week-utils.ts).
  const [weekStart, setWeekStart] = useState(() => currentWeekStart());
  const weekIso = formatIsoDateUtc(weekStart);
  // Counts up after a save: the week is loaded again.
  const [version, setVersion] = useState(0);
  const [editingWeek, setEditingWeek] = useState(false);
  const [result, setResult] = useState<{
    weekIso: string;
    data: SerializedSchoolAssistantWeek | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    runAction(getSchoolAssistantWeekAction(profileId, weekIso))
      .then((data) => {
        if (!cancelled) setResult({ weekIso, data, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setResult({
            weekIso,
            data: null,
            error: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, weekIso, version]);

  const days = useMemo(() => {
    if (!result?.data) return null;
    return buildSchoolAssistantWeek(result.data, {
      todayIso: todayIsoBerlin(),
      nowMin: minutesInBerlin(),
    });
  }, [result]);
  const loading = result?.weekIso !== weekIso;
  const planning: Planning = {
    profileId,
    onSaved: () => setVersion((v) => v + 1),
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeekStart((w) => addDays(w, -7))}
            aria-label="Vorherige Woche"
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeekStart(currentWeekStart())}
          >
            Heute
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWeekStart((w) => addDays(w, 7))}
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
          onClick={() => setEditingWeek(true)}
        >
          <CalendarCog />
          Wochenplan
        </Button>
      </div>
      {editingWeek ? (
        <SchoolAssistantWeeklyPlanDialog
          profileId={profileId}
          name={name}
          onClose={() => setEditingWeek(false)}
          onSaved={planning.onSaved}
        />
      ) : null}
      <CalendarLegend groups={SB_LEGEND} />
      {days ? <WeekTotals days={days} /> : null}

      {result?.error && !loading ? (
        <p className="text-sm text-destructive">{result.error}</p>
      ) : !days ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className={cn("transition-opacity", loading && "opacity-50")}>
          <div className="hidden md:block">
            <DesktopWeek
              days={days}
              planning={planning}
            />
          </div>
          <div className="md:hidden">
            <MobileWeek
              days={days}
              planning={planning}
            />
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Stundenplan und Vertretungen ändern Sie im Kalender des jeweiligen
        Kindes.
      </p>
    </div>
  );
}

/**
 * Minutes of a day: planned, recorded, Minus (missed), Über (extra).
 * Planned is the time the Schulbegleiter is expected to work: on their own
 * sick day nothing, whether someone stands in or not (decided 2026-12-24).
 * Their greyed-out blocks still show what the day would have been.
 */
function dayTotals(day: SbDay) {
  const selfSick = day.tint === "sick";
  const fills = day.planBoxes.flatMap((b) => b.fills);
  const extra = day.extraBoxes.reduce(
    (m, x) => m + toMin(x.end) - toMin(x.start),
    0,
  );
  return {
    planned: selfSick
      ? 0
      : day.planBoxes.reduce(
          (m, b) => m + toMin(b.plan.end) - toMin(b.plan.start),
          0,
        ),
    recorded:
      minutesOf(fills, "planEntry") + minutesOf(fills, "entryOnly") + extra,
    minus: minutesOf(fills, "planMissing"),
    over: minutesOf(fills, "entryOnly") + extra,
  };
}

/** Week line: Geplant · Erfasst · −Minus · +Über (Vorstufe zum Saldo). */
function WeekTotals({ days }: { days: SbDay[] }) {
  const t = days.map(dayTotals).reduce(
    (a, b) => ({
      planned: a.planned + b.planned,
      recorded: a.recorded + b.recorded,
      minus: a.minus + b.minus,
      over: a.over + b.over,
    }),
    { planned: 0, recorded: 0, minus: 0, over: 0 },
  );
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2">
      <span className="mr-2 text-xs font-medium">Diese Woche:</span>
      <span className="inline-flex">
        <TotalsLine {...t} />
      </span>
    </div>
  );
}

function DayNotes({ notes }: { notes: SbNote[] }) {
  return (
    <>
      {notes.map((n) => (
        <div
          key={n.text}
          className={cn(
            "w-full truncate rounded px-1 py-0.5 text-center text-[10px] font-medium",
            NOTE_CLASSES[n.kind],
          )}
          title={n.text}
        >
          {n.text}
        </div>
      ))}
    </>
  );
}

function ChildLink({ childId }: { childId: string }) {
  return (
    <Link
      href={`/admin/children?childId=${childId}&tab=calendar`}
      className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline"
    >
      Kalender des Kindes öffnen
      <ArrowUpRight className="size-3" />
    </Link>
  );
}

/** "+" of a day: a new Zuweisung with a child that has lessons then. */
function AddAssignment({ day, planning }: { day: SbDay; planning: Planning }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Zuweisung hinzufügen (${DAY_LABELS_DE[day.weekday]})`}
          className="flex h-6 w-full items-center justify-center rounded-md border border-dashed border-muted-foreground/40 text-muted-foreground transition-colors hover:border-primary hover:bg-accent/50 hover:text-foreground"
        >
          <Plus className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-64 p-3"
      >
        <SchoolAssistantAssignmentForm
          profileId={planning.profileId}
          isoDate={day.date}
          onSaved={() => {
            setOpen(false);
            planning.onSaved();
          }}
          onCancel={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A block's details; a Zuweisung (not a Vertretung) can be changed. */
function PlanDetails({
  box,
  date,
  planning,
}: {
  box: SbPlanBox;
  date: string;
  planning: Planning;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <SchoolAssistantAssignmentForm
        profileId={planning.profileId}
        isoDate={date}
        editing={{ childId: box.childId, time: box.plan }}
        onSaved={() => {
          setEditing(false);
          planning.onSaved();
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div>
        <div className="font-medium">{box.childName}</div>
        <div className="text-xs text-muted-foreground">
          {box.schoolName ?? "Keine Schule hinterlegt"}
          {box.vertretung ? " · Vertretung" : ""}
        </div>
      </div>
      <div className="text-xs">
        <span className="text-muted-foreground">Geplant: </span>
        <span className="tabular-nums">
          {box.plan.start}–{box.plan.end}
        </span>
      </div>
      <DeviationLines
        planned={[box.plan]}
        entries={box.entries}
      />
      {box.entries.length > 0 ? (
        <div className="border-t pt-2">
          <EntryList entries={box.entries} />
        </div>
      ) : null}
      {box.vertretung ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => setEditing(true)}
        >
          <Pencil />
          Zuweisung ändern
        </Button>
      )}
      <ChildLink childId={box.childId} />
    </div>
  );
}

function SbPlanBlock({
  box,
  date,
  planning,
  ev,
}: {
  box: SbPlanBox;
  date: string;
  planning: Planning;
  ev: CalendarEvent & { col: number; cols: number };
}) {
  const boxRef = useHideClipped<HTMLButtonElement>();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          ref={boxRef}
          type="button"
          aria-label={`Stundenplan ${box.start}–${box.end}, ${box.childName}`}
          className={cn(
            "absolute z-10 flex flex-col overflow-hidden rounded bg-background text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isGreyedOut(box)
              ? cn(GREYED_OUT_FRAME, "text-muted-foreground")
              : PLAN_FRAME,
            box.vertretung && VERTRETUNG_MARK,
          )}
          style={slotStyle(ev)}
        >
          <FillLayer
            start={box.start}
            end={box.end}
            fills={box.fills}
          />
          <span className="relative flex flex-col items-start gap-0.5 px-1.5 py-1">
            <span
              {...FIT_PART}
              className="rounded bg-background/85 px-1 font-semibold whitespace-nowrap tabular-nums"
            >
              {box.start}–{box.end}
            </span>
            <span
              {...FIT_PART}
              className="max-w-full rounded bg-background/85 px-1 font-medium whitespace-nowrap"
            >
              {box.childName}
            </span>
            {box.schoolName ? (
              <span
                {...FIT_PART}
                className="max-w-full rounded bg-background/85 px-1 text-[10px] whitespace-nowrap"
              >
                {box.schoolName}
              </span>
            ) : null}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 p-3"
        align="start"
      >
        <PlanDetails
          box={box}
          date={date}
          planning={planning}
        />
      </PopoverContent>
    </Popover>
  );
}

function DesktopWeek({
  days,
  planning,
}: {
  days: SbDay[];
  planning: Planning;
}) {
  const todayIso = todayIsoBerlin();
  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <div className="grid grid-cols-[64px_repeat(7,1fr)] border-b bg-muted/40 text-xs">
        <div />
        {days.map((day) => (
          <div
            key={day.date}
            className={cn(
              "flex min-w-0 flex-col items-center gap-1 border-l px-1.5 py-2",
              day.date === todayIso && "text-primary",
              day.tint && TINT_HEADER[day.tint],
            )}
          >
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
              {DAY_SHORT_DE[day.weekday]}
            </div>
            <DayNumber
              isoDate={day.date}
              today={day.date === todayIso}
            />
            <DayNotes notes={day.notes} />
            <AddAssignment
              day={day}
              planning={planning}
            />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-[64px_repeat(7,1fr)]">
        <div>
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
        {days.map((day) => (
          <DayColumn
            key={day.date}
            day={day}
            planning={planning}
          />
        ))}
      </div>
    </div>
  );
}

function DayColumn({ day, planning }: { day: SbDay; planning: Planning }) {
  const items = useMemo(() => {
    const plans = new Map(day.planBoxes.map((b) => [b.key, b]));
    const extras = new Map(day.extraBoxes.map((b) => [b.key, b]));
    const toEv = (key: string, start: string, end: string): CalendarEvent => ({
      layer: "event",
      weekday: day.weekday,
      startHour: clampHours(parseTime(start)),
      endHour: clampHours(parseTime(end)),
      id: key,
      label: "",
    });
    return packEvents([
      ...day.planBoxes.map((b) => toEv(b.key, b.start, b.end)),
      ...day.extraBoxes.map((b) => toEv(b.key, b.start, b.end)),
    ]).map((ev) => ({ ev, plan: plans.get(ev.id), extra: extras.get(ev.id) }));
  }, [day]);

  return (
    <div
      className={cn("relative border-l", day.tint && TINT_COLUMN[day.tint])}
      style={{ height: HOURS.length * HOUR_HEIGHT }}
    >
      {HOURS.map((h) => (
        <div
          key={h}
          style={{ height: HOUR_HEIGHT }}
          className="border-b border-border/50"
        />
      ))}
      {day.date === todayIsoBerlin() ? <NowLine /> : null}
      {items.map(({ ev, plan, extra }) =>
        plan ? (
          <SbPlanBlock
            key={plan.key}
            box={plan}
            date={day.date}
            planning={planning}
            ev={ev}
          />
        ) : extra ? (
          <EntryOnlyBox
            key={extra.key}
            ev={ev}
            start={extra.start}
            end={extra.end}
            entries={extra.entries}
            label={extra.childName}
          />
        ) : null,
      )}
    </div>
  );
}

function MobileWeek({ days, planning }: { days: SbDay[]; planning: Planning }) {
  const todayIso = todayIsoBerlin();
  const [weekday, setWeekday] = useState(() =>
    weekdayIndex(todayBerlinUtcMidnight()),
  );
  const day = days[weekday];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-7 gap-1">
        {days.map((d, i) => {
          const selected = i === weekday;
          return (
            <button
              key={d.date}
              type="button"
              onClick={() => setWeekday(i)}
              aria-pressed={selected}
              className={cn(
                "flex min-h-[3.25rem] flex-col items-center gap-1 rounded-lg border py-1.5 text-xs transition-colors",
                selected
                  ? "border-primary bg-primary/10"
                  : "border-transparent hover:bg-accent",
                d.tint && TINT_HEADER[d.tint],
                d.date === todayIso && !selected && "text-primary",
              )}
            >
              <span className="uppercase text-muted-foreground">
                {DAY_SHORT_DE[d.weekday]}
              </span>
              <DayNumber
                isoDate={d.date}
                today={d.date === todayIso}
              />
              <span className="flex h-1.5 items-center gap-0.5">
                {d.planBoxes.length > 0 ? (
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      d.planBoxes.every(isGreyedOut)
                        ? "bg-gray-400"
                        : "bg-sky-600",
                    )}
                  />
                ) : null}
                {d.extraBoxes.length > 0 ? (
                  <span className="size-1.5 rounded-full bg-red-500" />
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      <div className="text-sm font-semibold">{DAY_LABELS_DE[weekday]}</div>
      {day.notes.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          <DayNotes notes={day.notes} />
        </div>
      ) : null}

      {day.planBoxes.length === 0 && day.extraBoxes.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          Kein Einsatz geplant oder erfasst.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {day.planBoxes.map((box) => (
            <li
              // With the date: a form left open must not move to another day.
              key={`${day.date}:${box.key}`}
              className={cn(
                "flex gap-2 rounded-md p-2",
                isGreyedOut(box)
                  ? cn(GREYED_OUT_FRAME, "text-muted-foreground")
                  : PLAN_FRAME,
                box.vertretung && VERTRETUNG_MARK,
              )}
            >
              <span
                aria-hidden
                className="relative w-3 shrink-0 overflow-hidden rounded-sm border"
              >
                <FillLayer
                  start={box.start}
                  end={box.end}
                  fills={box.fills}
                />
              </span>
              <div className="min-w-0 flex-1">
                <PlanDetails
                  box={box}
                  date={day.date}
                  planning={planning}
                />
              </div>
            </li>
          ))}
          {day.extraBoxes.map((x) => (
            <li
              key={`${day.date}:${x.key}`}
              className={cn(
                "flex flex-col gap-1 rounded-md p-2",
                FILL_CLASSES.entryOnly,
                ENTRY_ONLY_FRAME,
              )}
            >
              <span className="text-xs font-medium">
                {x.childName} ·{" "}
                {x.entries.every((e) => e.indirect)
                  ? "Indirekte Leistung"
                  : "ohne Stundenplan"}{" "}
                ·{" "}
                <span className="tabular-nums">
                  {x.start}–{x.end}
                </span>
              </span>
              <EntryList entries={x.entries} />
              <ChildLink childId={x.childId} />
            </li>
          ))}
        </ul>
      )}
      <AddAssignment
        key={day.date}
        day={day}
        planning={planning}
      />
    </div>
  );
}
