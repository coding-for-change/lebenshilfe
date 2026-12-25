"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeftRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/use-confirm";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { deleteVertretungAction, updateVertretungAction } from "../../actions";
import {
  NEEDS_STUNDENPLAN,
  noStundenplanOnDay,
  noStundenplanYet,
  SUBSTITUTE_REQUIRED,
  VERTRETUNG_NEEDS_STUNDENPLAN,
} from "../../schemas";
import type {
  SerializedAbsence,
  SerializedAssignment,
  SerializedSchedule,
  SerializedVertretung,
} from "../../serialize";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";
import {
  AssignmentForm,
  assignmentTimeLabel,
  type FormLessons,
} from "./assignment-form";
import { coverDay, toCoverVertretung, toWindow } from "@/lib/assignments";
import {
  ChipText,
  DAY_CHIPS,
  EntryList,
} from "@/components/calendar/plan-boxes";
import type { EntryView, Unplaced } from "../../child-day";
import { useDeleteEntry } from "./use-delete-entry";
import type { Span } from "@/lib/calendar-fill";
import { weekdayOfIso } from "@/lib/schedule";
import { DAY_LABELS_DE, dayMonthLabel } from "@/components/calendar/week-utils";
import { SickDayChip } from "./sick-day-chip";
import { TimeWindowFields, useTimeWindow } from "./time-window-fields";
import { AddMenu, type AddKind } from "./add-menu";
import { targetProps, type PlaceStart, type Placing } from "./placing";
import { StandInPicker } from "./stand-in-picker";
import { StundenplanNeeded } from "./stundenplan-needed";
import { ChildSickForm, SbSickForm } from "./sick-quick-forms";
import {
  assignedOnDay as peopleOnDay,
  VertretungCreateCard,
  type AssignedOnDay,
} from "./vertretung-card";

type Props = {
  /**
   * The day's calendar date, YYYY-MM-DD, as the calendar column shows it.
   * Every Vertretung and sick day saved from here is saved on exactly this
   * date.
   */
  isoDate: string;
  childId: string;
  childName: string;
  /** The child's Stundenplan for the Zuweisung form (see FormLessons). */
  lessons: FormLessons;
  assignments: SerializedAssignment[];
  /** The same without changes of this day (`weeklyAssignmentsOn`). */
  weeklyAssignments: SerializedAssignment[];
  absence: SerializedAbsence | null;
  vertretungen: SerializedVertretung[];
  /**
   * What has no place in the grid (see Unplaced): the only Zuweisungen and
   * Vertretungen the day head lists. The others are sections of a block.
   */
  unplaced: Unplaced;
  /** The day's entries, for the forms that list them. */
  entries: EntryView[];
  /** The day's Stundenplan blocks — used to preview Vertretung times. */
  daySchedules: SerializedSchedule[];
  /**
   * Whether the day has a Stundenplan (`hasStundenplan`). With one but no
   * blocks there is no school that day; without one the times aren't known.
   */
  hasPlan: boolean;
  /** Accounts reported sick that day (marked on the chips and in the form). */
  sickUserIds?: Set<string>;
  schoolAssistantOptions: SchoolAssistantOption[];
  /**
   * Starts tap-to-place after "+" → Zuweisung or Vertretung and the choice
   * of a person (decided 2026-12-24); the calendar shows the banner.
   */
  onPlace: (start: PlaceStart) => void;
  /** Tap-to-place in progress, on this day or another. */
  placing?: Placing;
  /** Opens the "Wochenstundenplan" window ("Stundenplan anlegen"). */
  onOpenWeeklyPlan: () => void;
  onChanged: () => void;
  /** Where the "+" goes in a day head (see addInCorner). */
  addClassName?: string;
};

type Step = "choose" | AddKind;

export function DayQuickAddSection({
  isoDate,
  childId,
  childName,
  lessons,
  assignments,
  weeklyAssignments,
  absence,
  vertretungen,
  unplaced,
  entries,
  daySchedules,
  hasPlan,
  sickUserIds,
  schoolAssistantOptions,
  onPlace,
  placing,
  onOpenWeeklyPlan,
  onChanged,
  addClassName,
}: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [step, setStep] = useState<Step>("choose");

  function reset() {
    setStep("choose");
  }
  function saved() {
    setPopoverOpen(false);
    reset();
    onChanged();
  }
  const placingHere = placing && placing.date === isoDate ? placing : null;

  // Who is there when, by the rules every screen shares.
  const schedule = hasPlan
    ? {
        blocks: daySchedules.map((b) => ({
          start: b.startTime,
          end: b.endTime,
        })),
      }
    : null;
  const { coverers } = coverDay({
    schedule,
    slots: assignments.map((a) => ({
      profileId: a.profileId,
      ...toWindow(a),
    })),
    vertretungen: vertretungen.map(toCoverVertretung),
  });
  const assignedCover = (profileId: string) =>
    coverers.find((c) => c.role === "assigned" && c.profileId === profileId)!;
  const isSick = (userId: string | null) =>
    userId !== null && (sickUserIds?.has(userId) ?? false);
  const people = peopleOnDay({
    hasPlan,
    blocks: schedule?.blocks ?? [],
    assignments,
    vertretungen,
    sickUserIds,
  });
  const canReplace = people.some((a) => !a.replaced);

  return (
    <div className="flex w-full min-w-0 flex-col items-stretch gap-1">
      {absence ? (
        <SickDayChip
          absence={absence}
          dayLabel={`${DAY_LABELS_DE[weekdayOfIso(isoDate)]}, ${dayMonthLabel(isoDate)}`}
          onChanged={onChanged}
        />
      ) : null}

      {/* Only what has no place in the grid; the rest are sections of the
          blocks (decided 2026-12-24: no name chips in the day head). */}
      {unplaced.assignments.map((a) => (
        <AssignmentChip
          key={a.id}
          assignment={a}
          reason={a.reason}
          childId={childId}
          childName={childName}
          lessons={lessons}
          isoDate={isoDate}
          dayAssignments={assignments}
          weeklyAssignments={weeklyAssignments}
          schoolAssistantOptions={schoolAssistantOptions}
          takenOver={assignedCover(a.profileId).takenOver}
          sick={isSick(a.userId)}
          childSick={absence !== null}
          placing={placingHere}
          people={people}
          onChanged={onChanged}
        />
      ))}

      {unplaced.vertretungen.map((v) => (
        <VertretungChip
          key={v.id}
          vertretung={v}
          reason={v.reason}
          empty={v.empty}
          sick={isSick(v.substituteUserId)}
          childId={childId}
          replaced={people.find((p) => p.profileId === v.replacedProfileId)}
          placing={placingHere}
          schoolAssistantOptions={schoolAssistantOptions}
          entries={entries.filter((e) => e.userId === v.substituteUserId)}
          onChanged={onChanged}
        />
      ))}

      <Popover
        open={popoverOpen}
        onOpenChange={(next) => {
          setPopoverOpen(next);
          if (!next) reset();
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Zuweisung, Vertretung oder Krankheit hinzufügen"
            disabled={placing !== undefined}
            className={cn(
              "flex h-6 items-center justify-center rounded-md border border-dashed border-muted-foreground/40 text-muted-foreground transition-colors hover:border-primary hover:bg-accent/50 hover:text-foreground disabled:opacity-40",
              addClassName,
            )}
          >
            <Plus className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="center"
          className="w-72 p-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {step === "choose" ? (
            <AddMenu onPick={setStep} />
          ) : step === "assignment" && !hasPlan ? (
            // No Stundenplan on the date at all: nothing to attach a
            // Zuweisung to, so no placing (decided by the developer
            // 2026-12-24). A day with a Stundenplan but no block says so in
            // the banner, which offers to add one.
            <StundenplanNeeded
              title="Zuweisung"
              text={noStundenplanYet(childName)}
              hint={NEEDS_STUNDENPLAN}
              onBack={reset}
              actions={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setPopoverOpen(false);
                    reset();
                    onOpenWeeklyPlan();
                  }}
                >
                  Stundenplan anlegen
                </Button>
              }
            />
          ) : step === "assignment" ? (
            <ChoosePerson
              title="Zuweisung"
              question="Für wen?"
              options={schoolAssistantOptions}
              onBack={reset}
              onNext={(person) => {
                setPopoverOpen(false);
                reset();
                onPlace({ kind: "assignment", person });
              }}
            />
          ) : step === "vertretung" && hasPlan && daySchedules.length === 0 ? (
            // No lessons that day: nothing to stand in for (the server
            // refuses it), so the same notice instead of a dead end.
            <StundenplanNeeded
              title="Vertretung"
              text={noStundenplanOnDay(childName)}
              hint={VERTRETUNG_NEEDS_STUNDENPLAN}
              onBack={reset}
            />
          ) : step === "vertretung" ? (
            canReplace ? (
              <ChoosePerson
                title="Vertretung"
                question="Wer springt ein?"
                options={schoolAssistantOptions}
                picker={(value, onChange) => (
                  <StandInPicker
                    childId={childId}
                    isoDate={isoDate}
                    options={schoolAssistantOptions}
                    at={hasPlan ? (schedule?.blocks ?? null) : null}
                    value={value}
                    onChange={onChange}
                  />
                )}
                onBack={reset}
                onNext={(person) => {
                  setPopoverOpen(false);
                  reset();
                  onPlace({ kind: "vertretung", person });
                }}
              />
            ) : (
              <NothingToReplace onBack={reset} />
            )
          ) : step === "sbSick" ? (
            <SbSickForm
              isoDate={isoDate}
              options={schoolAssistantOptions}
              assignedIds={people.map((p) => p.profileId)}
              onSaved={saved}
              onBack={reset}
            />
          ) : (
            <ChildSickForm
              isoDate={isoDate}
              childId={childId}
              onSaved={saved}
              onBack={reset}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The first question of "+" → Zuweisung or Vertretung: who. "Weiter" then
 * asks for a tap on the Stundenplan (see Placing).
 */
export function ChoosePerson({
  title,
  question,
  options,
  picker,
  onBack,
  onNext,
}: {
  title: string;
  question: string;
  options: SchoolAssistantOption[];
  /** Another list than the plain one, e.g. "Wer springt ein?". */
  picker?: (
    value: string | null,
    onChange: (id: string | null) => void,
  ) => React.ReactNode;
  onBack: () => void;
  onNext: (person: { id: string; name: string }) => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = options.find((o) => o.id === value);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">{title}</div>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{question}</span>
        {picker ? (
          picker(value, setValue)
        ) : (
          <SchoolAssistantCombobox
            options={options}
            value={value}
            onChange={setValue}
          />
        )}
      </div>
      {error ? <div className="text-xs text-destructive">{error}</div> : null}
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
              setError("Bitte einen Schulbegleiter wählen.");
              return;
            }
            onNext({ id: chosen.id, name: chosen.name });
          }}
        >
          Weiter
        </Button>
      </div>
    </div>
  );
}

/** "+" → Vertretung on a day nobody is assigned (or all are replaced). */
function NothingToReplace({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">Vertretung</div>
      <p className="text-xs text-muted-foreground">
        An diesem Tag ist niemand zugewiesen, der ausfallen könnte. Zeit ohne
        Zuweisung tragen Sie mit einer Zuweisung ein.
      </p>
      <div className="flex justify-end pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
        >
          Zurück
        </Button>
      </div>
    </div>
  );
}

const timesLabel = (spans: Span[]) =>
  spans.map((s) => `${s.start}–${s.end}`).join(", ");

/**
 * A Zuweisung window with no place in the grid (see Unplaced): greyed out,
 * the reason in its tooltip; opens "Zuweisung bearbeiten".
 */
function AssignmentChip({
  assignment,
  reason,
  childId,
  childName,
  lessons,
  isoDate,
  dayAssignments,
  weeklyAssignments,
  schoolAssistantOptions,
  takenOver,
  sick,
  childSick,
  placing,
  people,
  onChanged,
}: {
  assignment: SerializedAssignment;
  /** Why it has no place in the grid. */
  reason: string;
  childId: string;
  childName: string;
  lessons: FormLessons;
  isoDate: string;
  dayAssignments: SerializedAssignment[];
  weeklyAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** Their time taken over by Vertretungen. */
  takenOver: Span[];
  /** Reported sick that day. */
  sick: boolean;
  /** The child is sick that day. */
  childSick: boolean;
  /** Tap-to-place on this day. */
  placing: Placing | null;
  /** Who is assigned that day, for "Vertretung eintragen". */
  people: AssignedOnDay[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  // While placing a Vertretung, the chip of someone else is a target: their
  // time has no place in a block (no Stundenplan, say), so it is tapped here.
  const target =
    placing?.kind === "vertretung" &&
    assignment.profileId !== placing.person.id;
  const times = assignmentTimeLabel(assignment);
  const title = [
    `Zuweisung ${assignment.userName}, ${times}`,
    reason,
    sick ? "Schulbegleiter krank" : null,
    assignment.source === "day" ? "nur an diesem Tag" : null,
    takenOver.length > 0 ? `vertreten ${timesLabel(takenOver)}` : null,
  ]
    .filter(Boolean)
    .join(" – ");
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={target ? `${title}: hier eintragen` : title}
          disabled={placing !== null && !target}
          {...targetProps(Boolean(target))}
          className={cn(
            "flex w-full min-w-0 items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-left text-[10px] leading-tight",
            sick
              ? DAY_CHIPS.sbSick.className
              : "bg-muted/40 text-muted-foreground border-muted-foreground/40",
            placing !== null &&
              (target ? "ring-2 ring-cal-plan/60 ring-inset" : "opacity-30"),
          )}
        >
          <ChipText
            name={assignment.userName}
            times={times === "Ganzer Tag" ? null : times}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-72 p-3"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open && target && placing ? (
          <VertretungCreateCard
            childId={childId}
            isoDate={isoDate}
            people={people}
            replacedId={assignment.profileId}
            substitute={placing.person}
            initial={null}
            schoolAssistantOptions={schoolAssistantOptions}
            onSaved={() => {
              setOpen(false);
              placing.onDone();
              onChanged();
            }}
            onCancel={() => setOpen(false)}
          />
        ) : open ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-muted-foreground">
              {reason[0].toUpperCase() + reason.slice(1)}.
            </p>
            <AssignmentForm
              childId={childId}
              childName={childName}
              lessons={lessons}
              isoDate={isoDate}
              dayAssignments={dayAssignments}
              weeklyAssignments={weeklyAssignments}
              schoolAssistantOptions={schoolAssistantOptions}
              editing={assignment}
              childSick={childSick}
              onSaved={() => {
                setOpen(false);
                onChanged();
              }}
              onCancel={() => setOpen(false)}
            />
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A Vertretung that has no place in the grid (nothing to cover, or no
 * Stundenplan to say when): a chip in the day head that opens its form.
 */
function VertretungChip({
  vertretung,
  reason,
  empty,
  sick,
  childId,
  replaced,
  placing,
  schoolAssistantOptions,
  entries,
  onChanged,
}: {
  vertretung: SerializedVertretung;
  childId: string;
  /** The person it replaces, as assigned that day. */
  replaced?: AssignedOnDay;
  /** Tap-to-place on this day: the chip is no target. */
  placing: Placing | null;
  /** Why it has no place in the grid (tooltip). */
  reason: string;
  /** The replaced person has no time it could cover (any more). */
  empty: boolean;
  /** The substitute is reported sick that day. */
  sick: boolean;
  schoolAssistantOptions: SchoolAssistantOption[];
  entries: EntryView[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const own =
    vertretung.startTime && vertretung.endTime
      ? { start: vertretung.startTime, end: vertretung.endTime }
      : null;
  const title = [
    `Vertretung: ${vertretung.substituteUserName} vertritt ${vertretung.replacedUserName}`,
    own ? `${own.start}–${own.end}` : null,
    sick ? `${vertretung.substituteUserName} ist krank gemeldet` : null,
    reason,
  ]
    .filter(Boolean)
    .join(" – ");

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={title}
          disabled={placing !== null}
          className={cn(
            "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] leading-tight",
            sick
              ? DAY_CHIPS.sbSick.className
              : empty
                ? "bg-muted/40 text-muted-foreground border-muted-foreground/30"
                : DAY_CHIPS.vertretung.className,
            placing !== null && "opacity-30",
          )}
        >
          <ArrowLeftRight
            aria-hidden
            className="size-3 shrink-0"
          />
          <ChipText
            name={vertretung.substituteUserName}
            times={own ? `${own.start}–${own.end}` : null}
            className={cn(empty && "line-through")}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-72 p-3"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open ? (
          <VertretungForm
            childId={childId}
            vertretung={vertretung}
            replaced={replaced}
            empty={empty}
            schoolAssistantOptions={schoolAssistantOptions}
            entries={entries}
            onDone={() => {
              setOpen(false);
              onChanged();
            }}
            onChanged={onChanged}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Vertretung bearbeiten": who stands in and when, or "Vertretung löschen"
 * (after a question); below, "Einträge an diesem Tag": the substitute's
 * entries, each with "Löschen", as in "Zuweisung bearbeiten". Used by the
 * Vertretung's section in a block and by its chip.
 */
export function VertretungForm({
  childId,
  vertretung,
  replaced,
  empty,
  schoolAssistantOptions,
  entries,
  onDone,
  onChanged,
}: {
  childId: string;
  vertretung: SerializedVertretung;
  /** The person it replaces, as assigned that day (sick or not). */
  replaced?: AssignedOnDay;
  /** The replaced person has no time it could cover (any more). */
  empty: boolean;
  schoolAssistantOptions: SchoolAssistantOption[];
  /** The substitute's entries for the child that day. */
  entries: EntryView[];
  /** Saved or deleted: close the form. */
  onDone: () => void;
  /** An entry was deleted. */
  onChanged: () => void;
}) {
  // The substitute the admin picked since opening the form, "" for an emptied
  // field. Until they pick one, the field shows the saved substitute, also
  // one the calendar loaded since (the form mounts on each opening).
  const [picked, setPicked] = useState<string | null>(null);
  const substituteProfileId = picked ?? vertretung.substituteProfileId;
  const own =
    vertretung.startTime && vertretung.endTime
      ? { start: vertretung.startTime, end: vertretung.endTime }
      : null;
  const time = useTimeWindow(own);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(onChanged);
  const { ask, dialog: confirmDialog } = useConfirm();

  async function handleSave() {
    // The field can be emptied: clicking the chosen person again deselects it.
    if (!substituteProfileId) {
      setError(SUBSTITUTE_REQUIRED);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runAction(
        updateVertretungAction(vertretung.id, {
          substituteProfileId,
          ...time.value,
        }),
      );
      toast.success("Vertretung aktualisiert.");
      onDone();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    // Asks first, like deleting an entry below it.
    const yes = await ask({
      title: "Vertretung löschen?",
      description: `${vertretung.substituteUserName} vertritt dann nicht mehr für ${vertretung.replacedUserName}.`,
      confirmLabel: "Vertretung löschen",
      variant: "destructive",
    });
    if (!yes) return;
    setBusy(true);
    try {
      await runAction(deleteVertretungAction(vertretung.id));
      toast.success("Vertretung entfernt.");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Löschen fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      {entryDialog}
      {confirmDialog}
      <div className="text-xs font-medium">Vertretung bearbeiten</div>
      {/* Whom it replaces stays: one line (decided 2026-12-24). */}
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">Wer fällt aus?</span>
        <p className="text-xs">
          <span className="font-medium">
            {vertretung.replacedUserName}
            {replaced?.sick ? " (krank)" : ""}
          </span>
          {" · "}
          <span className="tabular-nums">
            {own ? `${own.start}–${own.end}` : "die ganze Zeit"}
          </span>
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">Wer springt ein?</span>
        <StandInPicker
          childId={childId}
          isoDate={vertretung.date}
          options={schoolAssistantOptions}
          exclude={vertretung.replacedProfileId}
          at={own ? [own] : replaced?.left.length ? replaced.left : null}
          value={substituteProfileId || null}
          onChange={(id) => setPicked(id ?? "")}
        />
      </div>

      <TimeWindowFields
        label={`Die ganze Zeit von ${vertretung.replacedUserName}`}
        time={time}
      />
      {empty ? (
        <p className="text-[11px] text-muted-foreground">
          An diesem Tag gibt es nichts mehr zu vertreten.
        </p>
      ) : null}

      {error ? <div className="text-xs text-destructive">{error}</div> : null}

      <div className="flex justify-between gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          onClick={handleDelete}
          disabled={busy}
        >
          Vertretung löschen
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={handleSave}
          disabled={busy}
        >
          {busy ? "Speichert…" : "Speichern"}
        </Button>
      </div>

      {entries.length > 0 ? (
        <div className="border-t pt-2">
          <div className="mb-1 text-xs text-muted-foreground">
            Einträge an diesem Tag
          </div>
          <EntryList
            entries={entries}
            onDelete={deleteEntry}
          />
        </div>
      ) : null}
    </div>
  );
}
