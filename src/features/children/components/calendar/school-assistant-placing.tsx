"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PLAN_FRAME } from "@/components/calendar/plan-boxes";
import { HOUR_HEIGHT, parseTime } from "@/components/calendar/week-utils";
import {
  clampToRange,
  hourTop,
  useHourRange,
} from "@/components/calendar/visible-hours";
import { runAction } from "@/lib/run-action";
import { cn } from "@/lib/utils";
import { getChildDayAction, getPlanningChildrenAction } from "../../actions";
import { buildChildDay, type ChildDay } from "../../child-day";
import type { PlanningChild, SerializedChildDay } from "../../serialize";
import { AddMenu, type AddKind } from "./add-menu";
import { AssignmentForm, type AssignmentNotice } from "./assignment-form";
import { DoubleBookingHint } from "./double-booking-hint";
import { toWindow } from "@/lib/assignments";
import { weekdayOfIso } from "@/lib/schedule";
import {
  BlockSectionButton,
  BlockSectionRow,
  type DayContext,
} from "./block-sections";
import { nothingToTap } from "./child-placement";
import {
  bannerText,
  PLACING_INSTRUCTION_ID,
  PlacementBanner,
  type Placing,
} from "./placing";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";
import {
  ASSIGNED_GROUP,
  ChildSickForm,
  OTHERS_GROUP,
  SbSickForm,
} from "./sick-quick-forms";
import { assignedOnDay, VertretungCreateCard } from "./vertretung-card";
import { ChildStundenplanLink, StundenplanNeeded } from "./stundenplan-needed";
import {
  NEEDS_STUNDENPLAN,
  noStundenplanOnDay,
  noStundenplanYet,
  VERTRETUNG_NEEDS_STUNDENPLAN,
} from "../../schemas";

// Tap-to-place in a Schulbegleiter's own calendar (decided 2026-12-24): the
// person is the calendar's, the child is chosen. "+" → Zuweisung or
// Vertretung asks which child, then shows that child's Stundenplan of the
// day as tappable sections over the day (desktop) or as a list (phone),
// the same sections and cards as in the child's calendar.

/** Placing in the Schulbegleiter calendar: the child chosen, and its day. */
export type SchoolAssistantPlacing = Placing & {
  child: { id: string; name: string };
};

/** A child's date as loaded: the day, or the error. */
export type LoadedChildDay = {
  day: SerializedChildDay | null;
  error: string | null;
} | null;

/** One date of a child's plan, loaded for placing; null while loading. */
export function useChildDay(
  childId: string | null,
  date: string,
  version = 0,
): LoadedChildDay {
  const [loaded, setLoaded] = useState<{
    key: string;
    day: SerializedChildDay | null;
    error: string | null;
  } | null>(null);
  const key = `${childId}|${date}|${version}`;
  useEffect(() => {
    if (childId === null) return;
    let cancelled = false;
    runAction(getChildDayAction(childId, date))
      .then((day) => {
        if (!cancelled) setLoaded({ key, day, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded({
            key,
            day: null,
            error: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, childId, date]);
  return loaded?.key === key ? loaded : null;
}

/** The child calendar's model and forms for one loaded date. */
export function childDayView(
  day: SerializedChildDay,
  isoDate: string,
  options: SchoolAssistantOption[],
  placing: Placing | undefined,
  onChanged: () => void,
  notice?: AssignmentNotice,
): { view: ChildDay; context: DayContext } {
  const sickUserIds = new Set(day.sickUserIds);
  const view = buildChildDay({
    blocks: day.blocks,
    weeklyBlocks: day.weeklyBlocks,
    hasPlan: day.hasPlan,
    assignments: day.assignments,
    weeklyAssignments: day.weeklyAssignments,
    vertretungen: day.vertretungen,
    // Entries are not loaded for placing: nothing to mark as missing.
    entries: [],
    sickUserIds,
    absent: day.absent,
    holiday: day.holiday,
    pastUntil: 0,
  });
  return {
    view,
    context: {
      childId: day.childId,
      childName: day.childName,
      isoDate,
      lessons: day.lessons,
      hasPlan: day.hasPlan,
      blocks: day.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
      assignments: day.assignments,
      weeklyAssignments: day.weeklyAssignments,
      vertretungen: day.vertretungen,
      sickUserIds,
      entries: [],
      schoolAssistantOptions: options,
      placing,
      notice,
      onChanged,
    },
  };
}

/**
 * "Gleichzeitig bei …" for a new Zuweisung in the Schulbegleiter calendar,
 * as their own Zuweisung form says it: their plan with the child chosen
 * and the time entered.
 */
export function doubleBookingNotice(
  children: PlanningChild[] | null,
  childId: string,
  isoDate: string,
): AssignmentNotice | undefined {
  if (!children) return undefined;
  const weekday = weekdayOfIso(isoDate);
  return function DoubleBookingNotice(windows, scope) {
    return (
      <DoubleBookingHint
        planned={children.map((c) => {
          const day = scope === "day" ? c.day : c.week[weekday];
          return {
            id: c.id,
            name: c.name,
            lessons: day.lessons,
            windows: c.id === childId ? windows.map(toWindow) : day.windows,
          };
        })}
      />
    );
  };
}

/** The banner's target: "Jonas Vogel bei Finn Sommer". */
const targetOf = (placing: SchoolAssistantPlacing) =>
  `${placing.person.name} bei ${placing.child.name}`;

/**
 * The child's blocks of the day over the Schulbegleiter's day column, each
 * section a button (desktop), with the banner's "Zeit eingeben" (see
 * SchoolAssistantPlacementBanner) where nothing is to tap.
 */
export function PlacingColumnLayer({
  placing,
  loaded,
  options,
  notice,
  onChanged,
}: {
  placing: SchoolAssistantPlacing;
  loaded: LoadedChildDay;
  options: SchoolAssistantOption[];
  notice?: AssignmentNotice;
  onChanged: () => void;
}) {
  const range = useHourRange();
  if (!loaded?.day) return null;
  const { view, context } = childDayView(
    loaded.day,
    placing.date,
    options,
    placing,
    onChanged,
    notice,
  );
  return (
    <>
      {view.planBoxes.map((box) => {
        const from = clampToRange(parseTime(box.start), range);
        const top = hourTop(from, range);
        const height =
          (clampToRange(parseTime(box.end), range) - from) * HOUR_HEIGHT;
        return (
          <div
            key={box.block.id}
            role="group"
            aria-label={`Stundenplan ${placing.child.name} ${box.start}–${box.end}`}
            className={cn(
              "absolute inset-x-1 z-30 overflow-hidden rounded bg-background",
              PLAN_FRAME,
            )}
            style={{ top: top + 3, height: Math.max(12, height - 6) }}
          >
            {box.sections.map((section) => (
              <BlockSectionButton
                key={section.key}
                section={section}
                boxStart={box.start}
                boxEnd={box.end}
                fills={box.fills}
                context={context}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

/** The same as a list, for the phone. */
export function PlacingList({
  placing,
  loaded,
  options,
  notice,
  onChanged,
}: {
  placing: SchoolAssistantPlacing;
  loaded: LoadedChildDay;
  options: SchoolAssistantOption[];
  notice?: AssignmentNotice;
  onChanged: () => void;
}) {
  if (!loaded) {
    return <p className="text-sm text-muted-foreground">Wird geladen…</p>;
  }
  if (!loaded.day) {
    return <p className="text-sm text-destructive">{loaded.error}</p>;
  }
  const { view, context } = childDayView(
    loaded.day,
    placing.date,
    options,
    placing,
    onChanged,
    notice,
  );
  return (
    <ul
      aria-label={`Stundenplan ${placing.child.name}`}
      className="flex flex-col gap-2"
    >
      {view.planBoxes.map((box) => (
        <li
          key={box.block.id}
          className={cn("flex flex-col gap-1 rounded-md p-2", PLAN_FRAME)}
        >
          <span className="text-xs font-medium tabular-nums">
            {placing.child.name} · {box.start}–{box.end}
          </span>
          {box.sections.map((section) => (
            <BlockSectionRow
              key={section.key}
              section={section}
              fills={box.fills}
              context={context}
            />
          ))}
        </li>
      ))}
      {view.unplaced.assignments
        .filter(
          (a) =>
            placing.kind === "vertretung" && a.profileId !== placing.person.id,
        )
        .map((a) => (
          <li key={a.id}>
            <UnplacedTarget
              name={a.userName}
              profileId={a.profileId}
              context={context}
              placing={placing}
            />
          </li>
        ))}
    </ul>
  );
}

/**
 * Someone assigned without a place in a block (no Stundenplan, say): for a
 * Vertretung they are tapped here, as their chip in the child calendar.
 */
function UnplacedTarget({
  name,
  profileId,
  context,
  placing,
}: {
  name: string;
  profileId: string;
  context: DayContext;
  placing: Placing;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-placing-target=""
          aria-label={`Zuweisung ${name}, Zeit nicht bekannt: hier eintragen`}
          className="w-full rounded-md border border-dashed px-2 py-1.5 text-left text-xs ring-2 ring-inset ring-cal-plan/60"
        >
          {name} · Zeit nicht bekannt
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-80 p-3"
        align="start"
        collisionPadding={12}
      >
        {open ? (
          <VertretungCreateCard
            childId={context.childId}
            isoDate={context.isoDate}
            people={assignedOnDay({
              hasPlan: context.hasPlan,
              blocks: context.blocks,
              assignments: context.assignments,
              vertretungen: context.vertretungen,
              sickUserIds: context.sickUserIds,
            })}
            replacedId={profileId}
            substitute={placing.person}
            initial={null}
            schoolAssistantOptions={context.schoolAssistantOptions}
            onSaved={() => {
              setOpen(false);
              placing.onDone();
              context.onChanged();
            }}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The banner of the Schulbegleiter calendar while placing, with "Zeit
 * eingeben" for a Zuweisung where the child has nothing to tap that day (its
 * sick day, say). Where the child has no Stundenplan block that day, a
 * Zuweisung has nothing to attach to: the banner says so, with the link to
 * the child's Stundenplan (decided by the developer 2026-12-24; "+" says so
 * before already, this is for a plan changed meanwhile).
 */
export function SchoolAssistantPlacementBanner({
  placing,
  loaded,
  options,
  notice,
  onChanged,
}: {
  placing: SchoolAssistantPlacing;
  loaded: LoadedChildDay;
  options: SchoolAssistantOption[];
  notice?: AssignmentNotice;
  onChanged: () => void;
}) {
  const [typing, setTyping] = useState(false);
  const day = loaded?.day ?? null;
  const view = day
    ? childDayView(day, placing.date, options, placing, onChanged).view
    : null;
  const nothing = view
    ? nothingToTap(
        placing,
        view.planBoxes.flatMap((p) => p.sections),
        view.unplaced,
      )
    : false;
  const needsStundenplan =
    placing.kind === "assignment" &&
    day !== null &&
    !day.absent &&
    day.blocks.length === 0;
  const { text, hint } = needsStundenplan
    ? {
        text: `Zuweisung für ${placing.person.name}: ${noStundenplanOnDay(placing.child.name)}`,
        hint: NEEDS_STUNDENPLAN,
      }
    : bannerText(placing.kind, targetOf(placing), nothing);
  const canType =
    placing.kind === "assignment" &&
    nothing &&
    day !== null &&
    !needsStundenplan;
  return (
    <div className="flex flex-col gap-2">
      <PlacementBanner
        text={text}
        hint={loaded?.error ?? hint}
        onCancel={placing.onDone}
        action={
          needsStundenplan ? (
            <ChildStundenplanLink
              childId={placing.child.id}
              childName={placing.child.name}
            />
          ) : canType && !typing ? (
            <Button
              type="button"
              size="sm"
              data-banner-action
              aria-describedby={PLACING_INSTRUCTION_ID}
              onClick={() => setTyping(true)}
            >
              Zeit eingeben
            </Button>
          ) : null
        }
      />
      {canType && typing && day ? (
        <div className="max-w-sm rounded-md border bg-card p-3 shadow-sm">
          <AssignmentForm
            childId={day.childId}
            childName={day.childName}
            lessons={day.lessons}
            isoDate={placing.date}
            dayAssignments={day.assignments}
            weeklyAssignments={day.weeklyAssignments}
            schoolAssistantOptions={options}
            person={placing.person}
            notice={notice}
            childSick={day.absent}
            onSaved={() => {
              placing.onDone();
              onChanged();
            }}
            onCancel={() => setTyping(false)}
          />
        </div>
      ) : null}
    </div>
  );
}

/** "Mit Stundenplan an diesem Tag" first, then the others; none in the holidays. */
const WITH_LESSONS = "Mit Stundenplan an diesem Tag";
/** Last, for a Zuweisung: choosing one says a Stundenplan comes first. */
const WITHOUT_STUNDENPLAN = "Ohne Stundenplan";

function childChoices(
  children: PlanningChild[],
  without: { id: string; name: string }[] = [],
) {
  const open = children.filter((c) => !c.day.holiday);
  return [
    ...open
      .filter((c) => c.day.lessons.length > 0)
      .map((c) => ({ id: c.id, name: c.name, group: WITH_LESSONS })),
    ...open
      .filter((c) => c.day.lessons.length === 0)
      .map((c) => ({ id: c.id, name: c.name, group: OTHERS_GROUP })),
    ...without.map((c) => ({ ...c, group: WITHOUT_STUNDENPLAN })),
  ];
}

/** The children the Schulbegleiter can be planned with, as of the date. */
export function usePlanningChildren(profileId: string | null, date: string) {
  const [loaded, setLoaded] = useState<{
    key: string;
    children: PlanningChild[] | null;
    withoutStundenplan: { id: string; name: string }[];
    error: string | null;
  } | null>(null);
  const key = `${profileId}|${date}`;
  useEffect(() => {
    if (profileId === null) return;
    let cancelled = false;
    runAction(getPlanningChildrenAction(profileId, date))
      .then((r) => {
        if (!cancelled) {
          setLoaded({
            key,
            children: r.children,
            withoutStundenplan: r.withoutStundenplan,
            error: null,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded({
            key,
            children: null,
            withoutStundenplan: [],
            error: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, profileId, date]);
  return loaded?.key === key ? loaded : null;
}

/**
 * A child chosen in "Für welches Kind?": its plan of the date, or null for
 * one without lessons and nothing of theirs (`withoutStundenplan`).
 */
type ChosenChild = { id: string; name: string; planned: PlanningChild | null };

/**
 * "Für welches Kind?": the first question of Zuweisung and Vertretung. A
 * Zuweisung also lists the children without a Stundenplan, last.
 */
function ChooseChild({
  title,
  profileId,
  isoDate,
  withoutStundenplan,
  onBack,
  onNext,
}: {
  title: string;
  profileId: string;
  isoDate: string;
  withoutStundenplan: boolean;
  onBack: () => void;
  onNext: (child: ChosenChild) => void;
}) {
  const loaded = usePlanningChildren(profileId, isoDate);
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const choices = loaded?.children
    ? childChoices(
        loaded.children,
        withoutStundenplan ? loaded.withoutStundenplan : [],
      )
    : [];
  const chosen = choices.find((c) => c.id === value);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">{title}</div>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">Für welches Kind?</span>
        {!loaded ? (
          <span className="text-xs text-muted-foreground">Wird geladen…</span>
        ) : (
          <SchoolAssistantCombobox
            options={choices}
            value={value}
            onChange={setValue}
            placeholder="Kind wählen"
            searchPlaceholder="Kind suchen…"
            emptyText="Kein Kind an diesem Tag."
          />
        )}
      </div>
      {loaded?.error || error ? (
        <div className="text-xs text-destructive">{loaded?.error ?? error}</div>
      ) : null}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
        >
          Zurück
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            if (!chosen) {
              setError("Bitte ein Kind wählen.");
              return;
            }
            onNext({
              id: chosen.id,
              name: chosen.name,
              planned:
                loaded?.children?.find((c) => c.id === chosen.id) ?? null,
            });
          }}
        >
          Weiter
        </Button>
      </div>
    </div>
  );
}

/** "Kind krank" in the Schulbegleiter calendar: the children of that day first. */
function SbChildSick({
  profileId,
  isoDate,
  dayChildren,
  onSaved,
  onBack,
}: {
  profileId: string;
  isoDate: string;
  dayChildren: { id: string; name: string }[];
  onSaved: () => void;
  onBack: () => void;
}) {
  const loaded = usePlanningChildren(profileId, isoDate);
  const first = new Set(dayChildren.map((c) => c.id));
  const choices = [
    ...dayChildren.map((c) => ({ ...c, group: ASSIGNED_GROUP })),
    ...(loaded?.children ?? [])
      .filter((c) => !first.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, group: OTHERS_GROUP })),
  ];
  return (
    <ChildSickForm
      isoDate={isoDate}
      choices={choices}
      onSaved={onSaved}
      onBack={onBack}
    />
  );
}

/**
 * The "+" of a day in the Schulbegleiter calendar: the same four entries as
 * in the child calendar. Zuweisung and Vertretung ask which child and then
 * start placing; the person is the calendar's.
 */
export function SchoolAssistantAddMenu({
  profileId,
  name,
  isoDate,
  label,
  dayChildren,
  className,
  disabled,
  onPlace,
  onSaved,
}: {
  profileId: string;
  name: string;
  isoDate: string;
  /** The button's accessible name. */
  label: string;
  /** The children planned with them that day: offered first for "Kind krank". */
  dayChildren: { id: string; name: string }[];
  /** Where it goes in a day head (see addInCorner). */
  className?: string;
  disabled?: boolean;
  onPlace: (start: {
    kind: Placing["kind"];
    child: { id: string; name: string };
  }) => void;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"choose" | AddKind>("choose");
  /** The child chosen has no Stundenplan to attach it to (see below). */
  const [needs, setNeeds] = useState<{
    kind: Placing["kind"];
    child: ChosenChild;
  } | null>(null);
  const close = () => {
    setOpen(false);
    setStep("choose");
    setNeeds(null);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setStep("choose");
          setNeeds(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          className={cn(
            "flex h-6 w-full items-center justify-center rounded-md border border-dashed border-muted-foreground/40 text-muted-foreground transition-colors hover:border-primary hover:bg-accent/50 hover:text-foreground disabled:opacity-40",
            className,
          )}
        >
          <Plus className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-72 p-2"
      >
        {step === "choose" ? (
          <AddMenu onPick={setStep} />
        ) : needs ? (
          <StundenplanNeeded
            title={needs.kind === "assignment" ? "Zuweisung" : "Vertretung"}
            text={
              needs.child.planned?.hasSchedule
                ? noStundenplanOnDay(needs.child.name)
                : noStundenplanYet(needs.child.name)
            }
            hint={
              needs.kind === "assignment"
                ? NEEDS_STUNDENPLAN
                : VERTRETUNG_NEEDS_STUNDENPLAN
            }
            onBack={() => setNeeds(null)}
            actions={
              <ChildStundenplanLink
                childId={needs.child.id}
                childName={needs.child.name}
              />
            }
          />
        ) : step === "assignment" || step === "vertretung" ? (
          <ChooseChild
            key={step}
            title={step === "assignment" ? "Zuweisung" : "Vertretung"}
            profileId={profileId}
            isoDate={isoDate}
            withoutStundenplan={step === "assignment"}
            onBack={() => setStep("choose")}
            onNext={(child) => {
              // A Zuweisung needs a Stundenplan that day (decided by the
              // developer 2026-12-24); a Vertretung needs lessons to stand
              // in for (without any Stundenplan its time is just unknown).
              const planned = child.planned;
              const noLessons = !planned || planned.day.lessons.length === 0;
              if (
                step === "assignment"
                  ? !planned?.hasSchedule || noLessons
                  : planned?.hasSchedule && noLessons
              ) {
                setNeeds({ kind: step, child });
                return;
              }
              close();
              onPlace({
                kind: step,
                child: { id: child.id, name: child.name },
              });
            }}
          />
        ) : step === "sbSick" ? (
          <SbSickForm
            isoDate={isoDate}
            options={[]}
            assignedIds={[]}
            given={{ id: profileId, name }}
            onSaved={() => {
              close();
              onSaved();
            }}
            onBack={() => setStep("choose")}
          />
        ) : (
          <SbChildSick
            profileId={profileId}
            isoDate={isoDate}
            dayChildren={dayChildren}
            onSaved={() => {
              close();
              onSaved();
            }}
            onBack={() => setStep("choose")}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Vertretung eintragen" straight from a Schulbegleiter's block: they are
 * out, the card asks only "Wer springt ein?".
 */
export function SchoolAssistantStandInCard({
  profileId,
  childId,
  isoDate,
  time,
  options,
  onSaved,
  onCancel,
}: {
  profileId: string;
  childId: string;
  isoDate: string;
  time: { start: string; end: string };
  options: SchoolAssistantOption[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const loaded = useChildDay(childId, isoDate);
  if (!loaded) {
    return <p className="text-xs text-muted-foreground">Wird geladen…</p>;
  }
  if (!loaded.day) {
    return <p className="text-xs text-destructive">{loaded.error}</p>;
  }
  const { context } = childDayView(
    loaded.day,
    isoDate,
    options,
    undefined,
    onSaved,
  );
  return (
    <VertretungCreateCard
      childId={childId}
      isoDate={isoDate}
      people={assignedOnDay({
        hasPlan: context.hasPlan,
        blocks: context.blocks,
        assignments: context.assignments,
        vertretungen: context.vertretungen,
        sickUserIds: context.sickUserIds,
      })}
      replacedId={profileId}
      substitute={null}
      initial={time}
      schoolAssistantOptions={options}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}
