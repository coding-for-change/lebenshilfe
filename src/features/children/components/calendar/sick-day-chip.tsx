"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Thermometer, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DAY_CHIPS } from "@/components/calendar/plan-boxes";
import { cn } from "@/lib/utils";
import { deleteAbsenceAction } from "../../actions";
import type { SerializedAbsence } from "../../serialize";
import { AbsenceNoteDialog } from "./absence-note-dialog";

type Props = {
  absence: SerializedAbsence;
  /** The day as the calendar names it, e.g. "Donnerstag, 22.10.". */
  dayLabel: string;
  onChanged: () => void;
};

/**
 * The day's sick day in the admin calendar, pink with a thermometer, "Kind
 * krank" (decided 2026-12-24: told apart from a sick Schulbegleiter, who is
 * warm grey). The label opens "Notiz bearbeiten". The delete
 * button is a separate target of at least 24 × 24 px, and asks first: the
 * sick day goes with its note, and a Schulbegleiter's report would become
 * the admin's if entered again. Both buttons name the day, so the seven
 * columns of the week don't have seven buttons of the same name.
 */
export function SickDayChip({ absence, dayLabel, onChanged }: Props) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // Throws on a refusal, so the question stays open (ConfirmDialog).
  async function deleteSickDay() {
    try {
      await runAction(deleteAbsenceAction(absence.id));
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
      throw err;
    }
    toast.success("Krankheitstag entfernt.");
    onChanged();
  }

  return (
    <>
      <div
        title={absence.note ? `Kind krank: ${absence.note}` : "Kind krank"}
        className={cn(
          "group/chip relative flex w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-tight",
          DAY_CHIPS.childSick.className,
        )}
      >
        <Thermometer
          aria-hidden
          className="size-3 shrink-0"
        />
        <button
          type="button"
          aria-label={`Kind krank – Notiz bearbeiten (${dayLabel})`}
          onClick={() => setEditing(true)}
          // Taller than the text, without making the chip taller.
          className="-my-1 min-w-0 flex-1 truncate py-1 text-left"
        >
          Kind krank
        </button>
        <button
          type="button"
          aria-label={`Krankheitstag löschen (${dayLabel})`}
          onClick={() => setConfirmingDelete(true)}
          // On a desktop it shows on hover, over the end of the text, so
          // "Kind krank" keeps the narrow column's room.
          className="-my-1 -mr-1 ml-1 flex size-6 shrink-0 items-center justify-center rounded opacity-100 transition-opacity hover:bg-rose-200 focus-visible:opacity-100 md:absolute md:inset-y-0 md:right-0 md:my-auto md:mr-0 md:bg-pink-200 md:opacity-0 md:group-hover/chip:opacity-100 dark:md:bg-pink-950"
        >
          <X className="size-3" />
        </button>
      </div>

      {editing ? (
        <AbsenceNoteDialog
          absence={absence}
          onClose={() => setEditing(false)}
          onSaved={onChanged}
          onRefused={onChanged}
        />
      ) : null}

      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title="Krankheitstag löschen?"
        description={
          absence.note
            ? `Der Krankheitstag am ${dayLabel} wird mit seiner Notiz gelöscht.`
            : `Der Krankheitstag am ${dayLabel} wird gelöscht.`
        }
        confirmLabel="Löschen"
        variant="destructive"
        onConfirm={deleteSickDay}
      />
    </>
  );
}
