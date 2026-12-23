"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Stethoscope, User, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverAnchor,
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
import { AssignmentForm, assignmentTimeLabel } from "./assignment-form";
import {
  coverDay,
  fitToSchedule,
  TIME_UNKNOWN,
  toCoverVertretung,
  toWindow,
} from "@/lib/assignments";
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
  assignments: SerializedAssignment[];
  /** The same without changes of this day (`weeklyAssignmentsOn`). */
  weeklyAssignments: SerializedAssignment[];
  absence: SerializedAbsence | null;
  vertretungen: SerializedVertretung[];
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
  assignments,
  weeklyAssignments,
  absence,
  vertretungen,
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

  async function handleDeleteVertretung(id: string) {
    try {
      await runAction(deleteVertretungAction(id));
      toast.success("Vertretung entfernt.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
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

  // A window with no time in the day's Stundenplan covers nothing: its
  // chip is greyed out (a day without any Stundenplan is not checked).
  const isOutside = (a: SerializedAssignment) =>
    schedule !== null &&
    fitToSchedule([toWindow(a)], schedule).effective.length === 0;

  return (
    <div className="flex w-full min-w-0 flex-col items-stretch gap-1">
      {absence ? (
        <SickDayChip
          absence={absence}
          dayLabel={`${DAY_LABELS_DE[weekdayOfIso(isoDate)]}, ${dayMonthLabel(isoDate)}`}
          onChanged={onChanged}
        />
      ) : null}

      {assignments.map((a) => (
        <AssignmentChip
          key={a.id}
          assignment={a}
          childId={childId}
          isoDate={isoDate}
          dayAssignments={assignments}
          weeklyAssignments={weeklyAssignments}
          schoolAssistantOptions={schoolAssistantOptions}
          strikethrough={assignedCover(a.profileId).replaced}
          takenOver={assignedCover(a.profileId).takenOver}
          outsideSchedule={isOutside(a)}
          sick={isSick(a.userId)}
          onChanged={onChanged}
        />
      ))}

      {vertretungen.map((v) => (
        <VertretungChip
          key={v.id}
          vertretung={v}
          empty={coverers.some((c) => c.vertretung?.id === v.id && c.empty)}
          sick={isSick(v.substituteUserId)}
          schoolAssistantOptions={schoolAssistantOptions}
          onDelete={() => handleDeleteVertretung(v.id)}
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
              isoDate={isoDate}
              dayAssignments={assignments}
              weeklyAssignments={weeklyAssignments}
              schoolAssistantOptions={schoolAssistantOptions}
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

/** A chip of someone reported sick: red, the name struck through. */
const SICK_CHIP =
  "bg-red-500/15 text-red-900 dark:text-red-200 border-red-500/30";

/**
 * A chip's text. "krank" is written out on the phone; the narrow desktop
 * columns keep their room for the name and leave the word to screen readers.
 */
function ChipLabel({
  label,
  sick,
  strikethrough = false,
}: {
  label: string;
  sick: boolean;
  strikethrough?: boolean;
}) {
  return (
    <>
      <span
        className={cn(
          "min-w-0 truncate",
          (sick || strikethrough) && "line-through",
        )}
      >
        {label}
      </span>
      {sick ? (
        <>
          {" "}
          <span className="shrink-0 font-medium md:sr-only">krank</span>
        </>
      ) : null}
    </>
  );
}

/** One Zuweisung window; opens the form to change or remove it. */
function AssignmentChip({
  assignment,
  childId,
  isoDate,
  dayAssignments,
  weeklyAssignments,
  schoolAssistantOptions,
  strikethrough,
  takenOver,
  outsideSchedule,
  sick,
  onChanged,
}: {
  assignment: SerializedAssignment;
  childId: string;
  isoDate: string;
  dayAssignments: SerializedAssignment[];
  weeklyAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** Nothing of their time is left: Vertretungen take it over. */
  strikethrough: boolean;
  /** Their time taken over by Vertretungen. */
  takenOver: Span[];
  /** No time in the day's Stundenplan: shown, but covers nothing. */
  outsideSchedule: boolean;
  /** Reported sick that day. */
  sick: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const times = assignmentTimeLabel(assignment);
  const label =
    times === "Ganzer Tag"
      ? assignment.userName
      : `${assignment.userName} ${times}`;
  const title = [
    `${assignment.userName}, ${times}`,
    sick ? "krank gemeldet" : null,
    assignment.source === "day" ? "nur an diesem Tag" : null,
    outsideSchedule ? "außerhalb des Stundenplans" : null,
    takenOver.length > 0 ? `vertreten ${timesLabel(takenOver)}` : null,
  ]
    .filter(Boolean)
    .join(" – ");
  const chipClass = cn(
    "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] leading-tight",
    sick
      ? SICK_CHIP
      : strikethrough || outsideSchedule
        ? "bg-muted/40 text-muted-foreground/60 border-muted-foreground/20"
        : "bg-primary/15 text-foreground border-primary/30",
    assignment.source === "day" && "border-dashed",
  );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          className={chipClass}
        >
          <ChipLabel
            label={label}
            sick={sick}
            strikethrough={strikethrough}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-64 p-2"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {open ? (
          <AssignmentForm
            childId={childId}
            isoDate={isoDate}
            dayAssignments={dayAssignments}
            weeklyAssignments={weeklyAssignments}
            schoolAssistantOptions={schoolAssistantOptions}
            editing={assignment}
            onSaved={() => {
              setOpen(false);
              onChanged();
            }}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function VertretungChip({
  vertretung,
  empty,
  sick,
  schoolAssistantOptions,
  onDelete,
  onChanged,
}: {
  vertretung: SerializedVertretung;
  /** The replaced person has no time it could cover (any more). */
  empty: boolean;
  /** The substitute is reported sick that day. */
  sick: boolean;
  schoolAssistantOptions: SchoolAssistantOption[];
  onDelete: () => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [substituteProfileId, setSubstituteProfileId] = useState(
    vertretung.substituteProfileId,
  );
  const own =
    vertretung.startTime && vertretung.endTime
      ? { start: vertretung.startTime, end: vertretung.endTime }
      : null;
  const time = useTimeWindow(own);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The form starts from what is stored each time it opens.
  function changeOpen(next: boolean) {
    if (next) {
      setSubstituteProfileId(vertretung.substituteProfileId);
      time.reset(own);
      setError(null);
    }
    setOpen(next);
  }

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
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  const label = own
    ? `${vertretung.substituteUserName} ${own.start}–${own.end}`
    : vertretung.substituteUserName;
  const title = [
    `${vertretung.substituteUserName} vertritt ${vertretung.replacedUserName}`,
    own ? `${own.start}–${own.end}` : null,
    sick ? `${vertretung.substituteUserName} ist krank gemeldet` : null,
    empty ? "an diesem Tag gibt es nichts zu vertreten" : null,
  ]
    .filter(Boolean)
    .join(" – ");

  return (
    <Popover
      open={open}
      onOpenChange={changeOpen}
    >
      <div
        title={title}
        className={cn(
          "group/chip flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] leading-tight",
          sick
            ? SICK_CHIP
            : empty
              ? "bg-muted/40 text-muted-foreground/60 border-muted-foreground/20"
              : "bg-amber-500/15 text-amber-900 dark:text-amber-200 border-amber-500/30",
        )}
      >
        <PopoverAnchor asChild>
          <button
            type="button"
            className="flex min-w-0 flex-1 gap-1 text-left"
            onClick={() => changeOpen(true)}
          >
            <ChipLabel
              label={label}
              sick={sick}
            />
          </button>
        </PopoverAnchor>
        <button
          type="button"
          aria-label="Entfernen"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="ml-auto shrink-0 opacity-100 transition-opacity md:opacity-0 md:group-hover/chip:opacity-100"
        >
          <X className="size-3" />
        </button>
      </div>
      <PopoverContent
        align="center"
        className="w-64 p-3"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col gap-2 text-sm">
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
              onChange={(id) => setSubstituteProfileId(id ?? "")}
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

          {error ? (
            <div className="text-xs text-destructive">{error}</div>
          ) : null}

          <div className="flex justify-between gap-2 pt-1">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={onDelete}
              disabled={busy}
            >
              Löschen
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
        </div>
      </PopoverContent>
    </Popover>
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
