"use client";
import { runAction } from "@/lib/run-action";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { TypedConfirmationField } from "@/components/typed-confirmation-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deletePoolAction } from "../actions";
import {
  POOL_CHANGED_DURING_DELETION,
  POOL_DELETION_CONFIRMATION_MISMATCH,
  POOL_DELETION_CONFIRMATION_PHRASE,
  matchesPoolDeletionConfirmation,
} from "../schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poolId: string;
  poolName: string;
  /** Minutes of signed work on the pool, from the pools page. */
  signedMinutes: number;
};

/**
 * Asks before a pool is deleted (#397). A pool with signed hours names them,
 * says that they can no longer be billed afterwards, and enables the delete
 * button only once the admin has typed the confirmation sentence. The server
 * checks the hours and the sentence again.
 */
export function DeletePoolDialog({
  open,
  onOpenChange,
  poolId,
  poolName,
  signedMinutes,
}: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
    >
      <DialogContent>
        {/* Mounted on every open, so the input starts empty. */}
        <DeletePoolForm
          poolId={poolId}
          poolName={poolName}
          signedMinutes={signedMinutes}
          busy={busy}
          onBusyChange={setBusy}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

const hoursFormat = new Intl.NumberFormat("de-DE", {
  maximumFractionDigits: 2,
});

/** "Dieser Pool hat 7,5 unterschriebene Stunden (alle Monate). …" */
function SignedHoursWarning({ minutes }: { minutes: number }) {
  const hours = minutes / 60;
  return (
    <p className="text-sm">
      Dieser Pool hat{" "}
      <strong>
        {hoursFormat.format(hours)} unterschriebene{" "}
        {hours === 1 ? "Stunde" : "Stunden"}
      </strong>{" "}
      (alle Monate). Nach dem Löschen kann für diese Stunden kein
      Einsatznachweis mehr erstellt werden. Bereits erstellte Einsatznachweise
      bleiben gültig, und die Einträge bleiben gespeichert.
    </p>
  );
}

function DeletePoolForm({
  poolId,
  poolName,
  signedMinutes,
  busy,
  onBusyChange,
  onClose,
}: {
  poolId: string;
  poolName: string;
  signedMinutes: number;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const requiresTypedConfirmation = signedMinutes > 0;
  const canDelete =
    !requiresTypedConfirmation || matchesPoolDeletionConfirmation(typed);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canDelete || busy) return;
    onBusyChange(true);
    try {
      await runAction(
        deletePoolAction(poolId, {
          confirmation: requiresTypedConfirmation ? typed : undefined,
        }),
      );
      toast.success(`Pool „${poolName}" wurde entfernt.`);
      onClose();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Löschen fehlgeschlagen.";
      toast.error(message);
      if (
        message === POOL_DELETION_CONFIRMATION_MISMATCH ||
        message === POOL_CHANGED_DURING_DELETION
      ) {
        // The pool got signed hours, or a new member, after the page was
        // loaded. Load the page again, so the admin checks the pool as it is
        // now, and this dialog shows its hours and asks for the sentence.
        router.refresh();
      }
    } finally {
      onBusyChange(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid min-w-0 gap-4"
    >
      <DialogHeader>
        <DialogTitle>Pool löschen?</DialogTitle>
        <DialogDescription>
          <strong className="text-foreground">{poolName}</strong> wird gelöscht.
          Zugeordnete Kinder und Schulbegleiter werden aus dem Pool entfernt
          (aber nicht gelöscht).
          {requiresTypedConfirmation
            ? null
            : " Bereits erfasste Einsätze bleiben erhalten."}
        </DialogDescription>
      </DialogHeader>

      {requiresTypedConfirmation ? (
        <>
          <SignedHoursWarning minutes={signedMinutes} />
          <p className="text-sm font-medium text-destructive">
            Das kann nicht rückgängig gemacht werden.
          </p>
          <TypedConfirmationField
            phrase={POOL_DELETION_CONFIRMATION_PHRASE}
            value={typed}
            onChange={setTyped}
            disabled={busy}
          />
        </>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={busy}
        >
          Abbrechen
        </Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={!canDelete}
          loading={busy}
        >
          {busy ? "Bitte warten…" : "Löschen"}
        </Button>
      </DialogFooter>
    </form>
  );
}
