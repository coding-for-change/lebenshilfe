"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useState } from "react";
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
  deleteAbsenceAction,
  deleteVertretungAction,
  saveAbsenceAction,
  updateVertretungAction,
} from "../../actions";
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
import { fitToSchedule, vertretungSpans } from "@/lib/assignments";

/** One Vertretung of the day: whom it replaces, who covers, and when. */
type DayVertretung = {
  replacedProfileId: string | null;
  replacedUserName: string | null;
  substituteProfileId: string;
  substituteUserName: string;
  blocks: { startTime: string; endTime: string }[];
};

/** The day's Vertretung rows grouped per replaced and substitute. */
function groupDayVertretungen(rows: SerializedVertretung[]): DayVertretung[] {
  const groups = new Map<string, DayVertretung>();
  for (const v of rows) {
    const key = `${v.replacedProfileId ?? ""}|${v.substituteProfileId}`;
    const group = groups.get(key) ?? {
      replacedProfileId: v.replacedProfileId,
      replacedUserName: v.replacedUserName,
      substituteProfileId: v.substituteProfileId,
      substituteUserName: v.substituteUserName,
      blocks: [],
    };
    group.blocks.push({ startTime: v.startTime, endTime: v.endTime });
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** A Schulbegleiter assigned that day, as the Vertretung form lists them. */
type AssignedOnDay = {
  profileId: string;
  userName: string;
  sick: boolean;
  /** Already replaced by a Vertretung that day. */
  replaced: boolean;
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
  absence: SerializedAbsence | null;
  vertretungen: SerializedVertretung[];
  /** The day's Stundenplan blocks — used to preview Vertretung times. */
  daySchedules: SerializedSchedule[];
  /** Accounts reported sick that day (marked in the Vertretung form). */
  sickUserIds?: Set<string>;
  schoolAssistantOptions: SchoolAssistantOption[];
  onChanged: () => void;
};

type Step = "choose" | "assignment" | "absence" | "vertretung";

export function DayQuickAddSection({
  isoDate,
  childId,
  assignments,
  absence,
  vertretungen,
  daySchedules,
  sickUserIds,
  schoolAssistantOptions,
  onChanged,
}: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [step, setStep] = useState<Step>("choose");

  function reset() {
    setStep("choose");
  }

  async function handleDeleteAbsence(id: string) {
    try {
      await runAction(deleteAbsenceAction(id));
      toast.success("Krankheitstag entfernt.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
  }

  async function handleDeleteVertretung(replacedProfileId: string | null) {
    try {
      await runAction(
        deleteVertretungAction(childId, isoDate, replacedProfileId),
      );
      toast.success("Vertretung entfernt.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
  }

  // A Vertretung replaces the Schulbegleiter it names; an older one without
  // a name replaces everyone.
  const dayVertretungen = groupDayVertretungen(vertretungen);
  const replacesAll = vertretungen.some((v) => v.replacedProfileId === null);
  const replacedIds = new Set(vertretungen.map((v) => v.replacedProfileId));
  const isReplaced = (profileId: string) =>
    replacesAll || replacedIds.has(profileId);
  const assignedOnDay: AssignedOnDay[] = [
    ...new Map(
      assignments.map((a) => [
        a.profileId,
        {
          profileId: a.profileId,
          userName: a.userName,
          sick: a.userId !== null && (sickUserIds?.has(a.userId) ?? false),
          replaced: isReplaced(a.profileId),
        },
      ]),
    ).values(),
  ];
  const canReplace = assignedOnDay.some((a) => !a.replaced);

  // A window with no time in the day's Stundenplan covers nothing: its
  // chip is greyed out (a day without any Stundenplan is not checked).
  const dayBlocks = daySchedules.map((b) => ({
    start: b.startTime,
    end: b.endTime,
  }));
  const isOutside = (a: SerializedAssignment) =>
    dayBlocks.length > 0 &&
    fitToSchedule([{ start: a.startTime, end: a.endTime }], {
      blocks: dayBlocks,
    }).outside.length > 0;

  return (
    <div className="flex w-full min-w-0 flex-col items-stretch gap-1">
      {absence ? (
        <AbsenceChip
          title={absence.note ?? undefined}
          onDelete={() => handleDeleteAbsence(absence.id)}
        />
      ) : null}

      {assignments.map((a) => (
        <AssignmentChip
          key={a.id}
          assignment={a}
          childId={childId}
          isoDate={isoDate}
          dayAssignments={assignments}
          schoolAssistantOptions={schoolAssistantOptions}
          strikethrough={isReplaced(a.profileId)}
          outsideSchedule={isOutside(a)}
          onChanged={onChanged}
        />
      ))}

      {dayVertretungen.map((v) => (
        <VertretungChip
          key={`${v.replacedProfileId ?? ""}|${v.substituteProfileId}`}
          childId={childId}
          date={isoDate}
          vertretung={v}
          schoolAssistantOptions={schoolAssistantOptions}
          onDelete={() => handleDeleteVertretung(v.replacedProfileId)}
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
              assignments={assignments}
              daySchedules={daySchedules}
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

/** One Zuweisung window; opens the form to change or remove it. */
function AssignmentChip({
  assignment,
  childId,
  isoDate,
  dayAssignments,
  schoolAssistantOptions,
  strikethrough,
  outsideSchedule,
  onChanged,
}: {
  assignment: SerializedAssignment;
  childId: string;
  isoDate: string;
  dayAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  strikethrough: boolean;
  /** No time in the day's Stundenplan: shown, but covers nothing. */
  outsideSchedule: boolean;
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
    assignment.source === "day" ? "nur an diesem Tag" : null,
    outsideSchedule ? "außerhalb des Stundenplans" : null,
  ]
    .filter(Boolean)
    .join(" – ");
  const chipClass = cn(
    "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] leading-tight",
    strikethrough || outsideSchedule
      ? "bg-muted/40 text-muted-foreground/60 border-muted-foreground/20"
      : "bg-primary/15 text-foreground border-primary/30",
    assignment.source === "day" && "border-dashed",
  );
  const labelEl = (
    <span
      className={cn("min-w-0 flex-1 truncate", strikethrough && "line-through")}
    >
      {label}
    </span>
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
          {labelEl}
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

/** The day's sick day, with a button to remove it. */
function AbsenceChip({
  title,
  onDelete,
}: {
  title?: string;
  onDelete: () => void;
}) {
  return (
    <div
      title={title ?? "Krank"}
      className="group/chip flex w-full min-w-0 items-center gap-1 rounded-md border border-red-500/30 bg-red-500/15 px-1.5 py-0.5 text-[10px] leading-tight text-red-900 dark:text-red-200"
    >
      <span className="min-w-0 flex-1 truncate">Krank</span>
      <button
        type="button"
        aria-label="Entfernen"
        onClick={onDelete}
        className="ml-auto shrink-0 opacity-100 transition-opacity md:opacity-0 md:group-hover/chip:opacity-100"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

function VertretungChip({
  childId,
  date,
  vertretung,
  schoolAssistantOptions,
  onDelete,
  onChanged,
}: {
  childId: string;
  date: string;
  vertretung: DayVertretung;
  schoolAssistantOptions: SchoolAssistantOption[];
  onDelete: () => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [substituteProfileId, setSubstituteProfileId] = useState(
    vertretung.substituteProfileId,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSubstituteProfileId(vertretung.substituteProfileId);
      setError(null);
    }
  }, [open, vertretung.substituteProfileId]);

  async function handleSave() {
    setBusy(true);
    setError(null);
    try {
      await runAction(
        updateVertretungAction(
          childId,
          date,
          { substituteProfileId },
          vertretung.replacedProfileId,
        ),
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

  const timeDisplay = vertretung.blocks
    .map((b) => `${b.startTime}–${b.endTime}`)
    .join(", ");
  const replaces = vertretung.replacedUserName ?? "alle Zugewiesenen";

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <div
        title={`${vertretung.substituteUserName} vertritt ${replaces}`}
        className={cn(
          "group/chip flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] leading-tight",
          "bg-amber-500/15 text-amber-900 dark:text-amber-200 border-amber-500/30",
        )}
      >
        <PopoverAnchor asChild>
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left"
            onClick={() => setOpen(true)}
          >
            {vertretung.substituteUserName}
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
            Vertritt: {replaces}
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

          <p className="text-[11px] text-muted-foreground">
            Zeit: {timeDisplay}
          </p>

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
  assignments,
  daySchedules,
  schoolAssistantOptions,
  onSaved,
  onBack,
}: {
  childId: string;
  isoDate: string;
  assignedOnDay: AssignedOnDay[];
  assignments: SerializedAssignment[];
  daySchedules: SerializedSchedule[];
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
  const [substituteProfileId, setSubstituteProfileId] = useState(
    substitutes[0]?.id ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the Vertretung will cover: the replaced Schulbegleiter's
  // Zuweisung within the day's Stundenplan (the server decides).
  const windows = assignments
    .filter((a) => a.profileId === replacedProfileId)
    .map((a) => ({ start: a.startTime, end: a.endTime }));
  const blocks = daySchedules
    .map((s) => ({ start: s.startTime, end: s.endTime }))
    .sort((x, y) => x.start.localeCompare(y.start));
  const times = vertretungSpans(windows, blocks.length > 0 ? { blocks } : null);
  const timeDisplay =
    times.length > 0
      ? times.map((t) => `${t.start}–${t.end}`).join(", ")
      : "nichts laut Stundenplan";

  async function handleSave() {
    if (!replacedProfileId) {
      setError("Bitte wählen, wer vertreten wird.");
      return;
    }
    if (!substituteProfileId || substituteProfileId === replacedProfileId) {
      setError("Bitte den Vertreter wählen.");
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
                if (substituteProfileId === a.profileId) {
                  setSubstituteProfileId(
                    schoolAssistantOptions.find((o) => o.id !== a.profileId)
                      ?.id ?? "",
                  );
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

      <p className="text-[11px] text-muted-foreground">
        Zeit: {timeDisplay} (Zuweisung im Stundenplan)
      </p>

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
