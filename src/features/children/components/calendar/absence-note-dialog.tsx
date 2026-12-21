"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { MobileSheet } from "@/components/mobile-sheet";
import { formatDate } from "@/lib/utils";
import { updateAbsenceNoteAction } from "../../actions";
import type { SerializedAbsence } from "../../serialize";

type Props = {
  absence: SerializedAbsence;
  onClose: () => void;
  onSaved: () => void;
};

/**
 * "Notiz bearbeiten" on a child's sick day, for admins (decided 2026-12-21):
 * a bottom sheet on phones, a centred dialog on larger screens. Shows the
 * stored note and saves the changed one, trimmed; an empty note clears it. It
 * sends the version of the sick day it showed, so a save after someone else
 * changed the note is refused; the refusal stays in the dialog. Rendered only
 * while open, so every opening starts from the stored note.
 */
export function AbsenceNoteDialog({ absence, onClose, onSaved }: Props) {
  const [note, setNote] = useState(absence.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setError(null);
    setBusy(true);
    try {
      await runAction(
        updateAbsenceNoteAction(absence.id, {
          version: absence.version,
          note: note.trim() || null,
        }),
      );
      toast.success("Notiz gespeichert.");
      onClose();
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
    <MobileSheet
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title="Notiz bearbeiten"
      description={`Krankheitstag am ${formatDate(absence.date)}`}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={busy}
          >
            {busy ? "Speichert…" : "Speichern"}
          </Button>
        </>
      }
    >
      <Field>
        <FieldLabel htmlFor="absence-note">
          <FieldContent>
            <span>Notiz</span>
          </FieldContent>
        </FieldLabel>
        <Textarea
          id="absence-note"
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-invalid={error !== null}
        />
        <FieldDescription>Ohne Text wird die Notiz entfernt.</FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
    </MobileSheet>
  );
}
