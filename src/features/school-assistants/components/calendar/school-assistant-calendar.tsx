"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  ArrowUpRight,
  CalendarCog,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Undo2,
  UserCheck,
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
  HOUR_HEIGHT,
  germanWeekRangeLabel,
  packEvents,
  currentWeekStart,
  parseTime,
  type CalendarEvent,
} from "@/components/calendar/week-utils";
import {
  Badges,
  CalendarLegend,
  DayChip,
  DayNumber,
  NowLine,
  DeviationLines,
  TotalsLine,
  ENTRY_ONLY_FRAME,
  EntryList,
  EntryOnlyBox,
  FILL_CLASSES,
  FillLayer,
  GHOST_FRAME,
  GREYED_OUT_FRAME,
  PLAN_FRAME,
  TINT_COLUMN,
  TINT_HEADER,
  VERTRETUNG_MARK,
  badgeWords,
  slotStyle,
  type BadgeKind,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import {
  PlacingAnnouncer,
  PlacingColumnLayer,
  PlacingList,
  SchoolAssistantAddMenu,
  SchoolAssistantAssignmentForm,
  SchoolAssistantGhostPanel,
  SchoolAssistantPlacementBanner,
  SchoolAssistantStandInCard,
  SchoolAssistantWeeklyPlanDialog,
  doubleBookingNotice,
  useChildDay,
  useDeleteEntry,
  usePlanningChildren,
  type SchoolAssistantOption,
  type SchoolAssistantPlacing,
} from "@/features/children";
import {
  HourExpander,
  HourRangeProvider,
  hoursOf,
  useHourExpanders,
  useHourRange,
  visibleHourRange,
} from "@/components/calendar/visible-hours";
import { getSchoolAssistantWeekAction } from "../../actions";
import { minutesOf, toMin } from "@/lib/calendar-fill";
import type { SerializedSchoolAssistantWeek } from "../../serialize";
import {
  buildSchoolAssistantWeek,
  type SbDay,
  type SbGhost,
  type SbNote,
  type SbPlanBox,
} from "../../week";

/** The Schulbegleiter is sick that day and recorded none of the block. */
const isGreyedOut = (box: SbPlanBox) =>
  box.fills.every((f) => f.kind === "greyedOut");

/**
 * A block's marks, in its top-right corner (decided by the developer
 * 2026-12-24, as in the child calendar).
 */
function sbBadges(box: SbPlanBox): BadgeKind[] {
  const kinds: BadgeKind[] = [];
  if (box.fills.some((f) => f.kind === "planMissing")) kinds.push("minus");
  if (box.fills.some((f) => f.kind === "entryOnly")) kinds.push("plus");
  if (box.vertretung) kinds.push("vertretung");
  if (box.sbSick) kinds.push("sbSick");
  return kinds;
}

/** The day-head chip of a note: the same kinds as the child calendar. */
const NOTE_CHIPS = {
  holiday: "holiday",
  sick: "childSick",
  "self-sick": "sbSick",
} as const;

/**
 * Whose calendar it is, what to do once something was saved, everyone for
 * "Wer springt ein?", and tap-to-place (decided 2026-12-24) once "+" →
 * Zuweisung or Vertretung chose a child.
 */
type Planning = {
  profileId: string;
  name: string;
  onSaved: () => void;
  options: SchoolAssistantOption[];
  placing?: SchoolAssistantPlacing;
  /** The placing child's day, loaded once for the banner and the blocks. */
  placingDay: ReturnType<typeof useChildDay>;
  /** "Gleichzeitig bei …" in a new Zuweisung's card. */
  placingNotice?: ReturnType<typeof doubleBookingNotice>;
  startPlacing: (
    date: string,
    start: {
      kind: SchoolAssistantPlacing["kind"];
      child: { id: string; name: string };
    },
  ) => void;
};

/**
 * Calendar of one Schulbegleiter for admins: their Einsätze per week, derived
 * from the children's Stundenplan, Zuweisungen and Vertretungen, with their
 * entries. Their Zuweisungen are changed here or in the child's calendar (the
 * same records); Vertretungen, entries and Stundenpläne only there.
 */
export function SchoolAssistantCalendar({
  profileId,
  name,
  schoolAssistantOptions = [],
}: {
  profileId: string;
  name: string;
  /** Every Schulbegleiter, for "Wer springt ein?". */
  schoolAssistantOptions?: SchoolAssistantOption[];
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
  const [placingStart, setPlacingStart] = useState<{
    kind: SchoolAssistantPlacing["kind"];
    child: { id: string; name: string };
    date: string;
  } | null>(null);
  const placing: SchoolAssistantPlacing | undefined = placingStart
    ? {
        ...placingStart,
        person: { id: profileId, name },
        onDone: () => setPlacingStart(null),
      }
    : undefined;
  const placingDay = useChildDay(
    placingStart?.child.id ?? null,
    placingStart?.date ?? weekIso,
  );
  // Their other children that date, for "Gleichzeitig bei …".
  const placingChildren = usePlanningChildren(
    placingStart?.kind === "assignment" ? profileId : null,
    placingStart?.date ?? weekIso,
  );
  const planning: Planning = {
    profileId,
    name,
    onSaved: () => setVersion((v) => v + 1),
    options: schoolAssistantOptions,
    placing,
    placingDay,
    placingNotice: placingStart
      ? doubleBookingNotice(
          placingChildren?.children ?? null,
          placingStart.child.id,
          placingStart.date,
        )
      : undefined,
    startPlacing: (date, start) => setPlacingStart({ ...start, date }),
  };
  // Another week ends a placing: its day is no longer shown.
  const goToWeek = (next: Date) => {
    setPlacingStart(null);
    setWeekStart(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToWeek(addDays(weekStart, -7))}
            aria-label="Vorherige Woche"
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToWeek(currentWeekStart())}
          >
            Heute
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => goToWeek(addDays(weekStart, 7))}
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
          Wöchentliche Zuweisungen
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
      <CalendarLegend />
      {days ? <WeekTotals days={days} /> : null}
      <PlacingAnnouncer />
      {placing ? (
        <SchoolAssistantPlacementBanner
          placing={placing}
          loaded={placingDay}
          options={schoolAssistantOptions}
          notice={planning.placingNotice}
          onChanged={planning.onSaved}
        />
      ) : null}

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
        Ein Klick auf einen Block öffnet „Zuweisung bearbeiten“. Der Stundenplan
        des Kindes ist blass dahinter zu sehen. Stundenplan und Vertretungen
        ändern Sie im Kalender des jeweiligen Kindes.
      </p>
    </div>
  );
}

/**
 * Minutes of a day: planned, recorded, Minus (missed), Über (extra).
 * Planned is the time the Schulbegleiter is expected to work: on their own
 * sick day nothing, whether someone stands in or not (decided 2026-12-24).
 * Their greyed-out blocks still show what the day would have been, and
 * what they recorded that day is all Über (`sickDayFills` in week.ts).
 */
function dayTotals(day: SbDay) {
  const selfSick = day.tint === "sbSick";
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

/**
 * The day head's chips: holidays and a sick child with their icon and the
 * child's name, the Schulbegleiter's own sick day, and what is only a note.
 */
function DayNotes({ notes }: { notes: SbNote[] }) {
  return (
    <>
      {notes.map((n) =>
        n.kind === "holiday" || n.kind === "sick" || n.kind === "self-sick" ? (
          <DayChip
            key={n.title}
            kind={NOTE_CHIPS[n.kind]}
            text={n.text}
            title={n.title}
          />
        ) : (
          <div
            key={n.title}
            className="flex w-full min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
            title={n.title}
          >
            {n.kind === "replaced" ? (
              <ArrowLeftRight
                aria-hidden
                className="size-3 shrink-0"
              />
            ) : null}
            <span className="min-w-0 truncate">{n.text}</span>
          </div>
        ),
      )}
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

/**
 * "+" of a day: the four entries of the child calendar's "+" (decided
 * 2026-12-24), the person being the calendar's.
 */
function AddAssignment({ day, planning }: { day: SbDay; planning: Planning }) {
  const dayChildren = [
    ...new Map(
      day.planBoxes.map((b) => [
        b.childId,
        { id: b.childId, name: b.childName },
      ]),
    ).values(),
  ];
  return (
    <SchoolAssistantAddMenu
      profileId={planning.profileId}
      name={planning.name}
      isoDate={day.date}
      label={`Zuweisung, Vertretung oder Krankheit hinzufügen (${DAY_LABELS_DE[day.weekday]})`}
      dayChildren={dayChildren}
      disabled={planning.placing !== undefined}
      onPlace={(start) => planning.startPlacing(day.date, start)}
      onSaved={planning.onSaved}
    />
  );
}

/**
 * What a block opens: for a Zuweisung "Zuweisung bearbeiten" right away
 * (`direct`, desktop) or behind a button (phone list); for a Vertretung
 * its details (it is changed in the child's calendar). Below, the block's
 * entries with "Löschen" (the admin's soft delete), and the child's
 * calendar.
 */
function PlanDetails({
  box,
  date,
  planning,
  direct = false,
  onClose,
}: {
  box: SbPlanBox;
  date: string;
  planning: Planning;
  direct?: boolean;
  onClose?: () => void;
}) {
  const [editing, setEditing] = useState(direct);
  const [standIn, setStandIn] = useState(false);
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(planning.onSaved);
  const entries =
    box.entries.length > 0 ? (
      <div className="border-t pt-2">
        {entryDialog}
        <div className="mb-1 text-xs text-muted-foreground">
          Einträge an diesem Tag
        </div>
        <EntryList
          entries={box.entries}
          onDelete={deleteEntry}
        />
      </div>
    ) : null;
  if (standIn) {
    return (
      <SchoolAssistantStandInCard
        profileId={planning.profileId}
        childId={box.childId}
        isoDate={date}
        time={box.plan}
        options={planning.options}
        onSaved={() => {
          setStandIn(false);
          onClose?.();
          planning.onSaved();
        }}
        onCancel={() => setStandIn(false)}
      />
    );
  }
  // Straight from the block (decided 2026-12-24): they are out, only "Wer
  // springt ein?" is left to ask.
  const standInButton =
    box.vertretung || planning.options.length === 0 ? null : (
      <Button
        type="button"
        variant={box.sbSick ? "default" : "outline"}
        size="sm"
        className="self-start"
        onClick={() => setStandIn(true)}
      >
        <UserCheck />
        Vertretung eintragen
      </Button>
    );
  // The block's overview, on top of the panel wherever it is opened (decided
  // by the developer 2026-12-24, as in the child's calendar).
  const overview = (
    <>
      <div>
        <div className="font-medium">{box.childName}</div>
        <div className="text-xs text-muted-foreground">
          {box.schoolName ?? "Keine Schule hinterlegt"}
          {box.vertretung ? " · Vertretung" : ""}
        </div>
      </div>
      <div className="text-xs">
        <span className="text-muted-foreground">Geplant: </span>
        {box.sbSick ? (
          <span>
            nichts, Schulbegleiter krank (laut Plan{" "}
            <span className="tabular-nums">
              {box.plan.start}–{box.plan.end}
            </span>
            )
          </span>
        ) : (
          <span className="tabular-nums">
            {box.plan.start}–{box.plan.end}
          </span>
        )}
      </div>
      {/* On their own sick day nothing is planned: what they recorded
          is all Überstunden. */}
      <DeviationLines
        planned={box.sbSick ? [] : [box.plan]}
        entries={box.entries}
      />
    </>
  );
  if (editing && !box.vertretung) {
    return (
      <div className="flex flex-col gap-2 text-sm">
        {overview}
        <SchoolAssistantAssignmentForm
          profileId={planning.profileId}
          isoDate={date}
          editing={{ childId: box.childId, time: box.plan }}
          onSaved={() => {
            setEditing(direct);
            onClose?.();
            planning.onSaved();
          }}
          onCancel={() => {
            setEditing(direct);
            onClose?.();
          }}
        />
        {standInButton}
        {entries}
        <ChildLink childId={box.childId} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      {overview}
      {entries}
      {box.vertretung ? (
        <p className="text-[11px] text-muted-foreground">
          Eine Vertretung ändern Sie im Kalender des Kindes.
        </p>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => setEditing(true)}
        >
          <Pencil />
          Zuweisung bearbeiten
        </Button>
      )}
      {standInButton}
      <ChildLink childId={box.childId} />
    </div>
  );
}

/** What screen readers and the tooltip say about a block, marks included. */
const blockLabel = (box: SbPlanBox) =>
  `${box.vertretung ? "Vertretung" : "Zuweisung"} ${box.childName} ${box.start}–${box.end}${badgeWords(sbBadges(box).filter((k) => k !== "vertretung"))}`;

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
  const [open, setOpen] = useState(false);
  const boxRef = useHideClipped<HTMLButtonElement>();
  const range = useHourRange();
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          ref={boxRef}
          type="button"
          aria-label={blockLabel(box)}
          title={blockLabel(box)}
          className={cn(
            "absolute z-10 flex flex-col overflow-hidden rounded bg-background text-left text-[11px] leading-tight hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isGreyedOut(box)
              ? cn(GREYED_OUT_FRAME, "text-muted-foreground")
              : PLAN_FRAME,
            box.vertretung && VERTRETUNG_MARK,
          )}
          style={slotStyle(ev, range)}
        >
          <FillLayer
            start={box.start}
            end={box.end}
            fills={box.fills}
          />
          <Badges
            kinds={sbBadges(box)}
            className="absolute top-0.5 right-0.5 z-10"
          />
          <span
            className="relative flex flex-col items-start gap-0.5 px-1.5 py-1"
            style={{ paddingRight: sbBadges(box).length * 17 + 4 }}
          >
            {/* The child's name is cut short in a narrow block rather
                than hidden; the time and school go first. */}
            <span
              {...FIT_PART}
              className="flex max-w-full min-w-0 items-center gap-0.5 rounded bg-background/85 px-1 font-medium"
            >
              <span className="min-w-0 truncate">{box.childName}</span>
            </span>
            <span
              {...FIT_PART}
              className="rounded bg-background/85 px-1 whitespace-nowrap tabular-nums"
            >
              {box.start}–{box.end}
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
        className="w-80 p-3"
        align="start"
        side="right"
        collisionPadding={12}
      >
        {open ? (
          <PlanDetails
            box={box}
            date={date}
            planning={planning}
            direct
            onClose={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** The ghost's label: whose weekly time, and that it can be added back. */
const ghostLabel = (g: SbGhost) =>
  `Wöchentliche Zuweisung ${g.childName} ${g.start}–${g.end}: wieder hinzufügen`;

/**
 * What a ghost opens: the same panel as in the child's calendar, which says
 * what "Wieder hinzufügen" saves (only the ghost's time) before it does.
 */
function GhostPopover({
  ghost,
  date,
  planning,
  trigger,
}: {
  ghost: SbGhost;
  date: string;
  planning: Planning;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        className="w-80 p-3"
        align="start"
        collisionPadding={12}
      >
        {open ? (
          <SchoolAssistantGhostPanel
            profileId={planning.profileId}
            name={planning.name}
            childId={ghost.childId}
            isoDate={date}
            time={{ start: ghost.start, end: ghost.end }}
            onDone={() => {
              setOpen(false);
              planning.onSaved();
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A Zuweisung of the weekly plan that a change for this day took away:
 * faint and dashed; a click opens "Wieder hinzufügen" (GhostPopover).
 */
function SbGhostBlock({
  ghost,
  date,
  planning,
  ev,
}: {
  ghost: SbGhost;
  date: string;
  planning: Planning;
  ev: CalendarEvent & { col: number; cols: number };
}) {
  const range = useHourRange();
  return (
    <GhostPopover
      ghost={ghost}
      date={date}
      planning={planning}
      trigger={
        <button
          type="button"
          aria-label={ghostLabel(ghost)}
          title={ghostLabel(ghost)}
          className={cn(
            "absolute z-[5] flex flex-col items-start gap-0.5 overflow-hidden rounded px-1.5 py-1 text-left text-[10px] leading-tight text-sky-900 hover:bg-sky-500/10 dark:text-sky-200",
            GHOST_FRAME,
          )}
          style={slotStyle(ev, range)}
        >
          <span className="max-w-full truncate text-muted-foreground">
            {ghost.childName}
          </span>
          {/* Two lines in a narrow column rather than cut. */}
          <span className="flex max-w-full items-start gap-0.5 font-medium">
            <Undo2
              aria-hidden
              className="mt-px size-3 shrink-0"
            />
            <span className="min-w-0 break-words">Wieder hinzufügen</span>
          </span>
        </button>
      }
    />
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
  // The week's hours reach everything drawn in it (visible-hours.tsx),
  // also the child's Stundenplan while placing a Zuweisung.
  const [expanders, setExpanders] = useHourExpanders();
  const placingBlocks = planning.placing
    ? (planning.placingDay?.day?.blocks ?? [])
    : [];
  const range = visibleHourRange(
    [
      ...days.flatMap((d) => [
        ...d.planBoxes,
        ...d.extraBoxes,
        ...d.lessons,
        ...d.ghosts,
      ]),
      ...placingBlocks.map((b) => ({ start: b.startTime, end: b.endTime })),
    ],
    expanders,
  );
  const hours = hoursOf(range);
  return (
    <HourRangeProvider value={range}>
      <div className="overflow-hidden rounded-md border bg-card">
        <div className="grid grid-cols-[64px_repeat(7,1fr)] border-b bg-muted/40 text-xs">
          <div />
          {days.map((day) => (
            <div
              key={day.date}
              inert={
                planning.placing !== undefined &&
                planning.placing.date !== day.date
              }
              className={cn(
                "flex min-w-0 flex-col items-center gap-1 border-l px-1.5 py-2",
                day.date === todayIso && "text-primary",
                day.tint && TINT_HEADER[day.tint],
                planning.placing &&
                  planning.placing.date !== day.date &&
                  "opacity-40",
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
        <HourExpander
          edge="earlier"
          range={range}
          open={expanders}
          onChange={setExpanders}
        />
        <div className="grid grid-cols-[64px_repeat(7,1fr)]">
          <div>
            {hours.map((h) => (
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
        <HourExpander
          edge="later"
          range={range}
          open={expanders}
          onChange={setExpanders}
        />
      </div>
    </HourRangeProvider>
  );
}

function DayColumn({ day, planning }: { day: SbDay; planning: Planning }) {
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(planning.onSaved);
  const range = useHourRange();
  const hours = hoursOf(range);
  // The week's hours reach every box (DesktopWeek): no cutting needed.
  const toEv = (key: string, start: string, end: string): CalendarEvent => ({
    layer: "event",
    weekday: day.weekday,
    startHour: parseTime(start),
    endHour: parseTime(end),
    id: key,
    label: "",
  });
  const items = useMemo(() => {
    const plans = new Map(day.planBoxes.map((b) => [b.key, b]));
    const extras = new Map(day.extraBoxes.map((b) => [b.key, b]));
    const ghosts = new Map(day.ghosts.map((g) => [g.key, g]));
    const ev = (key: string, start: string, end: string): CalendarEvent => ({
      layer: "event",
      weekday: day.weekday,
      startHour: parseTime(start),
      endHour: parseTime(end),
      id: key,
      label: "",
    });
    return packEvents([
      ...day.planBoxes.map((b) => ev(b.key, b.start, b.end)),
      ...day.extraBoxes.map((b) => ev(b.key, b.start, b.end)),
      ...day.ghosts.map((g) => ev(g.key, g.start, g.end)),
    ]).map((e) => ({
      ev: e,
      plan: plans.get(e.id),
      extra: extras.get(e.id),
      ghost: ghosts.get(e.id),
    }));
  }, [day]);

  const placing = planning.placing;
  const placingHere = placing?.date === day.date;
  return (
    <div
      inert={placing !== undefined && !placingHere}
      className={cn(
        "relative border-l",
        day.tint && TINT_COLUMN[day.tint],
        placing && !placingHere && "opacity-40",
      )}
      style={{ height: hours.length * HOUR_HEIGHT }}
    >
      {entryDialog}
      {hours.map((h) => (
        <div
          key={h}
          style={{ height: HOUR_HEIGHT }}
          className="border-b border-border/50"
        />
      ))}
      {day.date === todayIsoBerlin() ? <NowLine /> : null}
      {/* The children's Stundenplan, faint behind the blocks. */}
      {day.lessons.map((l) => (
        <div
          key={l.key}
          aria-hidden
          title={`Stundenplan ${l.childName} ${l.start}–${l.end}`}
          className="pointer-events-none absolute z-0 rounded border border-sky-700/25 bg-sky-500/[0.07]"
          style={slotStyle(
            { ...toEv(l.key, l.start, l.end), col: 0, cols: 1 },
            range,
          )}
        />
      ))}
      {placing && placingHere ? (
        <PlacingColumnLayer
          placing={placing}
          loaded={planning.placingDay}
          options={planning.options}
          notice={planning.placingNotice}
          onChanged={planning.onSaved}
        />
      ) : null}
      {/* While placing, their own blocks stay visible but can't be tapped. */}
      <div
        inert={placingHere}
        className={cn(placingHere && "opacity-30")}
      >
        {items.map(({ ev, plan, extra, ghost }) =>
          ghost ? (
            <SbGhostBlock
              key={ghost.key}
              ghost={ghost}
              date={day.date}
              planning={planning}
              ev={ev}
            />
          ) : plan ? (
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
              onDelete={deleteEntry}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

function MobileWeek({ days, planning }: { days: SbDay[]; planning: Planning }) {
  const todayIso = todayIsoBerlin();
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(planning.onSaved);
  const [weekday, setWeekday] = useState(() =>
    weekdayIndex(todayBerlinUtcMidnight()),
  );
  const day = days[weekday];
  const placing = planning.placing;

  return (
    <div className="flex flex-col gap-3">
      {entryDialog}
      <div
        inert={placing !== undefined}
        className={cn("grid grid-cols-7 gap-1", placing && "opacity-40")}
      >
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
                        ? "bg-stone-400"
                        : "bg-sky-600",
                    )}
                  />
                ) : null}
                {d.extraBoxes.length > 0 ? (
                  <span className="size-1.5 rounded-full bg-violet-500" />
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

      {placing && placing.date === day.date ? (
        <PlacingList
          placing={placing}
          loaded={planning.placingDay}
          options={planning.options}
          notice={planning.placingNotice}
          onChanged={planning.onSaved}
        />
      ) : null}

      <div
        inert={placing !== undefined}
        className={cn("flex flex-col gap-3", placing && "opacity-30")}
      >
        {day.planBoxes.length === 0 &&
        day.extraBoxes.length === 0 &&
        day.ghosts.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
            Kein Einsatz geplant oder erfasst.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {day.ghosts.map((g) => (
              <li
                key={`${day.date}:${g.key}`}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs",
                  GHOST_FRAME,
                )}
              >
                <span className="text-muted-foreground">
                  Laut Wochenplan {g.childName}{" "}
                  <span className="tabular-nums">
                    {g.start}–{g.end}
                  </span>
                </span>
                <GhostPopover
                  ghost={g}
                  date={day.date}
                  planning={planning}
                  trigger={
                    <button
                      type="button"
                      aria-label={ghostLabel(g)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border bg-background px-2 py-1 font-medium"
                    >
                      <Undo2
                        aria-hidden
                        className="size-3"
                      />
                      Wieder hinzufügen
                    </button>
                  }
                />
              </li>
            ))}
            {day.planBoxes.map((box) => (
              <li
                // With the date: a form left open must not move to another day.
                key={`${day.date}:${box.key}`}
                className={cn(
                  "relative flex gap-2 rounded-md p-2",
                  isGreyedOut(box)
                    ? cn(GREYED_OUT_FRAME, "text-muted-foreground")
                    : PLAN_FRAME,
                  box.vertretung && VERTRETUNG_MARK,
                )}
              >
                <Badges
                  kinds={sbBadges(box)}
                  className="absolute top-1.5 right-1.5"
                />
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
                    : "ohne Stundenplan (Überstunden, +)"}{" "}
                  ·{" "}
                  <span className="tabular-nums">
                    {x.start}–{x.end}
                  </span>
                </span>
                <EntryList
                  entries={x.entries}
                  onDelete={deleteEntry}
                />
                <ChildLink childId={x.childId} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <AddAssignment
        key={day.date}
        day={day}
        planning={planning}
      />
    </div>
  );
}
