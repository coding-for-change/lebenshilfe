"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Stethoscope, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { DayBlock } from "@/lib/block-plan";
import type { IsoDate } from "@/lib/dates";
import { deleteAbsenceAction, saveAbsenceAction } from "../../actions";
import type { SerializedAbsence, SerializedPlan } from "../../serialize";
import { DayCoverDialog, type PlanPersonOption } from "./block-dialog";

type Props = {
  /**
   * The day's calendar date, YYYY-MM-DD, as the calendar column shows it.
   * Every sick day and every Schulbegleitung for the day saved from here is
   * saved on exactly this date.
   */
  isoDate: IsoDate;
  childId: string;
  absence: SerializedAbsence | null;
  /** The child's blocks planned on this date (#516), not cancelled ones. */
  dayBlocks: DayBlock[];
  plan: SerializedPlan;
  schoolAssistantOptions: PlanPersonOption[];
  onChanged: () => void;
};

type Step = "choose" | "absence";

/**
 * The whole-day items of a calendar day: the child's sick day, and the
 * quick way to give every block of the day one person ("Schulbegleitung für
 * den Tag", #516), from a date on, for all weeks, or only that day (a
 * Vertretung). Who covers each block is shown on the block itself.
 */
export function DayQuickAddSection({
  isoDate,
  childId,
  absence,
  dayBlocks,
  plan,
  schoolAssistantOptions,
  onChanged,
}: Props) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [step, setStep] = useState<Step>("choose");
  const [coverOpen, setCoverOpen] = useState(false);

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

  return (
    <div className="flex w-full min-w-0 flex-col items-stretch gap-1">
      {absence ? (
        <DayChip
          label="Krank"
          title={absence.note ?? undefined}
          onDelete={() => handleDeleteAbsence(absence.id)}
        />
      ) : null}

      <Popover
        open={popoverOpen}
        onOpenChange={(next) => {
          setPopoverOpen(next);
          if (!next) setStep("choose");
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Schulbegleitung oder Krankheit hinzufügen"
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
                onClick={() => {
                  setPopoverOpen(false);
                  setCoverOpen(true);
                }}
                className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="size-2.5 rounded-sm bg-sky-500" />
                <UserCheck className="size-4" />
                <span className="font-medium">Schulbegleitung für den Tag</span>
              </button>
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
          ) : (
            <DayAbsenceForm
              childId={childId}
              isoDate={isoDate}
              onSaved={() => {
                setPopoverOpen(false);
                setStep("choose");
                onChanged();
              }}
              onBack={() => setStep("choose")}
            />
          )}
        </PopoverContent>
      </Popover>

      {coverOpen ? (
        <DayCoverDialog
          open
          onOpenChange={setCoverOpen}
          childId={childId}
          date={isoDate}
          dayBlocks={dayBlocks}
          options={schoolAssistantOptions}
          plan={plan}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}

/** The sick day of the date, with its delete button. */
function DayChip({
  label,
  title,
  strikethrough,
  onDelete,
}: {
  label: string;
  title?: string;
  strikethrough?: boolean;
  onDelete: () => void;
}) {
  const styles = strikethrough
    ? "bg-muted/40 text-muted-foreground/60 border-muted-foreground/20"
    : "bg-red-500/15 text-red-900 dark:text-red-200 border-red-500/30";

  return (
    <div
      title={title ?? label}
      className={cn(
        "group/chip flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] leading-tight",
        styles,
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
