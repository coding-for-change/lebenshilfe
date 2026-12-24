"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeftRight,
  Plus,
  Stethoscope,
  User,
  UserCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/use-confirm";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  createVertretungAction,
  deleteVertretungAction,
  saveAbsenceAction,
  updateVertretungAction,
} from "../../actions";
import { SUBSTITUTE_REQUIRED } from "../../schemas";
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
import {
  coverDay,
  TIME_UNKNOWN,
  toCoverVertretung,
  toWindow,
} from "@/lib/assignments";
import { DAY_CHIPS, EntryList } from "@/components/calendar/plan-boxes";
import type { EntryView, Unplaced } from "../../child-day";
import { useDeleteEntry } from "./use-delete-entry";
import type { Span } from "@/lib/calendar-fill";
import { weekdayOfIso } from "@/lib/schedule";
import { DAY_LABELS_DE, dayMonthLabel } from "@/components/calendar/week-utils";
import { SickDayChip } from "./sick-day-chip";
import { TimeWindowFields, useTimeWindow } from "./time-window-fields";

/** A Schulbegleiter assigned that day, as the Vertretung form lists them. */
type AssignedOnDay = {
  profileId: string;
  userName: string;
  sick: boolean;
  /** All of their time is already taken over by Vertretungen that day. */
  replaced: boolean;
  /** Their time not taken over yet. */
  left: Span[];
  /** They are there, but no Stundenplan says when. */
  timeUnknown: boolean;
  /** Some of it is taken over. */
  partly: boolean;
};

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
  onChanged: () => void;
};

type Step = "choose" | "assignment" | "absence" | "vertretung";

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
  onChanged,
}: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [step, setStep] = useState<Step>("choose");

  function reset() {
    setStep("choose");
  }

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
  const assignedOnDay: AssignedOnDay[] = [
    ...new Map(
      assignments.map((a) => [
        a.profileId,
        {
          profileId: a.profileId,
          userName: a.userName,
          sick: isSick(a.userId),
          replaced: assignedCover(a.profileId).replaced,
          left: assignedCover(a.profileId).spans,
          timeUnknown: assignedCover(a.profileId).timeUnknown,
          partly: vertretungen.some((v) => v.replacedProfileId === a.profileId),
        },
      ]),
    ).values(),
  ];
  const canReplace = assignedOnDay.some((a) => !a.replaced);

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
            className="flex h-6 items-center justify-center rounded-md border border-dashed border-muted-foreground/40 text-muted-foreground transition-colors hover:border-primary hover:bg-accent/50 hover:text-foreground"
          >
            <Plus className="size-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="center"
          className="w-64 p-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {step === "choose" ? (
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => setStep("assignment")}
                className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="size-2.5 rounded-sm bg-primary/70" />
                <User className="size-4" />
                <span className="font-medium">Zuweisung</span>
              </button>
              {canReplace && (
                <button
                  type="button"
                  onClick={() => setStep("vertretung")}
                  className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent"
                >
                  <span className="size-2.5 rounded-sm bg-amber-500/70" />
                  <UserCheck className="size-4" />
                  <span className="font-medium">Vertretung</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setStep("absence")}
                className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="size-2.5 rounded-sm bg-red-500/70" />
                <Stethoscope className="size-4" />
                <span className="font-medium">Krankheit</span>
              </button>
            </div>
          ) : step === "assignment" ? (
            <AssignmentForm
              childId={childId}
              childName={childName}
              lessons={lessons}
              isoDate={isoDate}
              dayAssignments={assignments}
              weeklyAssignments={weeklyAssignments}
              schoolAssistantOptions={schoolAssistantOptions}
              childSick={absence !== null}
              onSaved={() => {
                setPopoverOpen(false);
                reset();
                onChanged();
              }}
              onCancel={() => setStep("choose")}
            />
          ) : step === "vertretung" ? (
            <DayVertretungForm
              childId={childId}
              isoDate={isoDate}
              assignedOnDay={assignedOnDay}
              schoolAssistantOptions={schoolAssistantOptions}
              onSaved={() => {
                setPopoverOpen(false);
                reset();
                onChanged();
              }}
              onBack={() => setStep("choose")}
            />
          ) : (
            <DayAbsenceForm
              childId={childId}
              isoDate={isoDate}
              onSaved={() => {
                setPopoverOpen(false);
                reset();
                onChanged();
              }}
              onBack={() => setStep("choose")}
            />
          )}
        </PopoverContent>
      </Popover>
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
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const times = assignmentTimeLabel(assignment);
  const label =
    times === "Ganzer Tag"
      ? assignment.userName
      : `${assignment.userName} ${times}`;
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
          aria-label={title}
          className={cn(
            "flex w-full min-w-0 items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-left text-[10px] leading-tight",
            sick
              ? DAY_CHIPS.sbSick.className
              : "bg-muted/40 text-muted-foreground border-muted-foreground/40",
          )}
        >
          <span
            aria-hidden
            className="min-w-0 truncate"
          >
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-72 p-3"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open ? (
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
  schoolAssistantOptions,
  entries,
  onChanged,
}: {
  vertretung: SerializedVertretung;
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
  const label = own
    ? `${vertretung.substituteUserName} ${own.start}–${own.end}`
    : vertretung.substituteUserName;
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
          className={cn(
            "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] leading-tight",
            sick
              ? DAY_CHIPS.sbSick.className
              : empty
                ? "bg-muted/40 text-muted-foreground border-muted-foreground/30"
                : DAY_CHIPS.vertretung.className,
          )}
        >
          <ArrowLeftRight
            aria-hidden
            className="size-3 shrink-0"
          />
          <span
            className={cn("min-w-0 truncate", empty && "line-through")}
            aria-hidden
          >
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-72 p-3"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open ? (
          <VertretungForm
            vertretung={vertretung}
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
  vertretung,
  empty,
  schoolAssistantOptions,
  entries,
  onDone,
  onChanged,
}: {
  vertretung: SerializedVertretung;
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
      <p className="text-[11px] text-muted-foreground">
        Vertritt: {vertretung.replacedUserName}
      </p>

      <div className="flex flex-col gap-1">
        <Label className="text-xs text-muted-foreground">Vertreter</Label>
        <SchoolAssistantCombobox
          options={schoolAssistantOptions.filter(
            (o) => o.id !== vertretung.replacedProfileId,
          )}
          value={substituteProfileId}
          onChange={(id) => setPicked(id ?? "")}
          placeholder="Wer vertritt?"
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
          variant="destructive"
          size="sm"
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

function DayVertretungForm({
  childId,
  isoDate,
  assignedOnDay,
  schoolAssistantOptions,
  onSaved,
  onBack,
}: {
  childId: string;
  isoDate: string;
  assignedOnDay: AssignedOnDay[];
  schoolAssistantOptions: SchoolAssistantOption[];
  onSaved: () => void;
  onBack: () => void;
}) {
  // A sick Schulbegleiter is the usual reason, so they come first.
  const open = assignedOnDay.filter((a) => !a.replaced);
  const [replacedProfileId, setReplacedProfileId] = useState(
    (open.find((a) => a.sick) ?? open[0])?.profileId ?? "",
  );
  const substitutes = schoolAssistantOptions.filter(
    (o) => o.id !== replacedProfileId,
  );
  // Starts empty, so nobody is booked as substitute just for being first in
  // the list.
  const [substituteProfileId, setSubstituteProfileId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // All of the replaced person's time, or, when a part is taken already, what
  // is left of it (the server decides).
  const replacedPerson = assignedOnDay.find(
    (a) => a.profileId === replacedProfileId,
  );
  const startWith = (a: AssignedOnDay | undefined): [Span | null, Span?] => [
    a?.partly ? (a.left[0] ?? null) : null,
    a?.left[0],
  ];
  const time = useTimeWindow(...startWith(replacedPerson));
  const left = replacedPerson?.left ?? [];
  const timeText =
    left.length > 0
      ? `${replacedPerson?.partly ? "Noch offen" : "Zeit"}: ${timesLabel(left)} (Zuweisung im Stundenplan)`
      : replacedPerson?.timeUnknown
        ? `${TIME_UNKNOWN} (kein Stundenplan)`
        : "Zeit: nichts laut Stundenplan (Zuweisung im Stundenplan)";

  async function handleSave() {
    if (!replacedProfileId) {
      setError("Bitte wählen, wer vertreten wird.");
      return;
    }
    if (!substituteProfileId || substituteProfileId === replacedProfileId) {
      setError(SUBSTITUTE_REQUIRED);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runAction(
        createVertretungAction({
          childId,
          substituteProfileId,
          replacedProfileId,
          date: isoDate,
          ...time.value,
        }),
      );
      toast.success("Vertretung gespeichert.");
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">Vertretung eintragen</div>

      <fieldset className="flex flex-col gap-0.5">
        <legend className="mb-1 text-xs text-muted-foreground">
          Wer wird vertreten?
        </legend>
        {assignedOnDay.map((a) => (
          <label
            key={a.profileId}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs hover:bg-accent",
              a.replaced &&
                "cursor-not-allowed opacity-50 hover:bg-transparent",
            )}
          >
            <input
              type="radio"
              name={`vertretung-replaced-${isoDate}`}
              checked={replacedProfileId === a.profileId}
              disabled={a.replaced}
              onChange={() => {
                setReplacedProfileId(a.profileId);
                time.reset(...startWith(a));
                // Nobody covers for themselves; who does is asked again, never
                // filled in with someone the admin did not pick.
                if (substituteProfileId === a.profileId) {
                  setSubstituteProfileId("");
                }
              }}
            />
            <span className="min-w-0 flex-1 truncate">{a.userName}</span>
            {a.replaced ? (
              <span className="text-[10px] text-muted-foreground">
                schon vertreten
              </span>
            ) : a.sick ? (
              <span className="rounded bg-red-500/15 px-1 text-[10px] font-medium text-red-900 dark:text-red-200">
                krank
              </span>
            ) : null}
          </label>
        ))}
      </fieldset>

      <div className="flex flex-col gap-1">
        <Label className="text-xs text-muted-foreground">Vertreter</Label>
        <SchoolAssistantCombobox
          options={substitutes}
          value={substituteProfileId || null}
          onChange={(id) => setSubstituteProfileId(id ?? "")}
          placeholder="Wer vertritt?"
        />
      </div>

      <TimeWindowFields
        label="Die ganze Zeit"
        time={time}
      />
      <p className="text-[11px] text-muted-foreground">{timeText}</p>

      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          disabled={busy}
        >
          Zurück
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={handleSave}
          disabled={busy}
        >
          {busy ? "Speichert…" : "Anlegen"}
        </Button>
      </div>
    </div>
  );
}

function DayAbsenceForm({
  childId,
  isoDate,
  onSaved,
  onBack,
}: {
  childId: string;
  isoDate: string;
  onSaved: () => void;
  onBack: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setBusy(true);
    setError(null);
    try {
      await runAction(
        saveAbsenceAction({
          childId,
          date: isoDate,
          note: note.trim() || null,
        }),
      );
      toast.success("Krankheitstag gespeichert.");
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">Krankheitstag</div>
      <Textarea
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notiz (optional)…"
      />
      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          disabled={busy}
        >
          Zurück
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={handleSave}
          disabled={busy}
        >
          {busy ? "Speichert…" : "Anlegen"}
        </Button>
      </div>
    </div>
  );
}
