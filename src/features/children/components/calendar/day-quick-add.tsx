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

  async function handleDeleteVertretung(childId: string, date: string) {
    try {
      await runAction(deleteVertretungAction(childId, date));
      toast.success("Vertretung entfernt.");
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
  }

  const hasVertretung = vertretungen.length > 0;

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
          strikethrough={hasVertretung}
          onChanged={onChanged}
        />
      ))}

      {vertretungen.length > 0 && (
        <VertretungChip
          childId={childId}
          date={isoDate}
          substituteProfileId={vertretungen[0].substituteProfileId}
          substituteUserName={vertretungen[0].substituteUserName}
          timeBlocks={vertretungen.map((v) => ({
            startTime: v.startTime,
            endTime: v.endTime,
          }))}
          schoolAssistantOptions={schoolAssistantOptions}
          onDelete={() => handleDeleteVertretung(childId, isoDate)}
          onChanged={onChanged}
        />
      )}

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
              {vertretungen.length === 0 && (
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
  onChanged,
}: {
  assignment: SerializedAssignment;
  childId: string;
  isoDate: string;
  dayAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  strikethrough: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const times = assignmentTimeLabel(assignment);
  const label =
    times === "Ganzer Tag"
      ? assignment.userName
      : `${assignment.userName} ${times}`;
  const title =
    assignment.source === "day"
      ? `${assignment.userName}, ${times} – nur an diesem Tag`
      : `${assignment.userName}, ${times}`;

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          className={cn(
            "flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[10px] leading-tight",
            strikethrough
              ? "bg-muted/40 text-muted-foreground/60 border-muted-foreground/20"
              : "bg-primary/15 text-foreground border-primary/30",
            assignment.source === "day" && "border-dashed",
          )}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              strikethrough && "line-through",
            )}
          >
            {label}
          </span>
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
  substituteProfileId: initialSubstituteProfileId,
  substituteUserName,
  timeBlocks,
  schoolAssistantOptions,
  onDelete,
  onChanged,
}: {
  childId: string;
  date: string;
  substituteProfileId: string;
  substituteUserName: string;
  timeBlocks: { startTime: string; endTime: string }[];
  schoolAssistantOptions: SchoolAssistantOption[];
  onDelete: () => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [substituteProfileId, setSubstituteProfileId] = useState(
    initialSubstituteProfileId,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSubstituteProfileId(initialSubstituteProfileId);
      setError(null);
    }
  }, [open, initialSubstituteProfileId]);

  async function handleSave() {
    setBusy(true);
    setError(null);
    try {
      await runAction(
        updateVertretungAction(childId, date, { substituteProfileId }),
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

  const timeDisplay = timeBlocks
    .map((b) => `${b.startTime}–${b.endTime}`)
    .join(", ");

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <div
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
            {substituteUserName}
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

          <div className="flex flex-col gap-1">
            <Label className="text-xs text-muted-foreground">Vertreter</Label>
            <SchoolAssistantCombobox
              options={schoolAssistantOptions}
              value={substituteProfileId}
              onChange={(id) => setSubstituteProfileId(id ?? "")}
              placeholder="Wer vertritt?"
            />
          </div>

          <p className="text-[11px] text-muted-foreground">
            Zeit: {timeDisplay} (laut Stundenplan)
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
  daySchedules,
  schoolAssistantOptions,
  onSaved,
  onBack,
}: {
  childId: string;
  isoDate: string;
  daySchedules: SerializedSchedule[];
  schoolAssistantOptions: SchoolAssistantOption[];
  onSaved: () => void;
  onBack: () => void;
}) {
  const timeDisplay =
    daySchedules.length > 0
      ? daySchedules
          .slice()
          .sort((a, b) => a.startTime.localeCompare(b.startTime))
          .map((s) => `${s.startTime}–${s.endTime}`)
          .join(", ")
      : "00:00–23:59";

  const [substituteProfileId, setSubstituteProfileId] = useState(
    schoolAssistantOptions[0]?.id ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    if (!substituteProfileId) {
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

      <div className="flex flex-col gap-1">
        <Label className="text-xs text-muted-foreground">Vertreter</Label>
        <SchoolAssistantCombobox
          options={schoolAssistantOptions}
          value={substituteProfileId || null}
          onChange={(id) => setSubstituteProfileId(id ?? "")}
          placeholder="Wer vertritt?"
        />
      </div>

      <p className="text-[11px] text-muted-foreground">
        Zeit: {timeDisplay} (laut Stundenplan)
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
