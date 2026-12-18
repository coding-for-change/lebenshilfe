"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/utils";
import {
  deleteSchoolAssistantAction,
  getSchoolAssistantDeletionSummaryAction,
} from "../actions";
import {
  DELETION_CONFIRMATION_MISMATCH,
  DELETION_CONFIRMATION_PHRASE,
  matchesDeletionConfirmation,
  type SchoolAssistantDeletionSummary,
} from "../schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profileId: string;
  name: string;
};

/**
 * Asks before a Schulbegleiter is deleted. Loads and lists what goes with
 * them; if that includes an account (entries, monthly reports), the admin has
 * to type the confirmation phrase before the delete button enables.
 */
export function DeleteSchoolAssistantDialog({
  open,
  onOpenChange,
  profileId,
  name,
}: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
    >
      <DialogContent>
        {/* Mounted on every open, so the summary is fresh and the input empty. */}
        <DeleteSchoolAssistantForm
          profileId={profileId}
          name={name}
          busy={busy}
          onBusyChange={setBusy}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; summary: SchoolAssistantDeletionSummary };

function DeleteSchoolAssistantForm({
  profileId,
  name,
  busy,
  onBusyChange,
  onClose,
}: {
  profileId: string;
  name: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const phraseId = useId();

  useEffect(() => {
    let cancelled = false;
    runAction(getSchoolAssistantDeletionSummaryAction(profileId)).then(
      (summary) => {
        if (!cancelled) setLoad({ status: "ready", summary });
      },
      (error: unknown) => {
        if (cancelled) return;
        setLoad({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "Die Übersicht konnte nicht geladen werden.",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [profileId, attempt]);

  const summary = load.status === "ready" ? load.summary : null;
  const phraseMatches = matchesDeletionConfirmation(typed);
  const canDelete =
    !!summary && (!summary.requiresTypedConfirmation || phraseMatches);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary || !canDelete || busy) return;
    onBusyChange(true);
    try {
      await runAction(
        deleteSchoolAssistantAction(profileId, {
          confirmation: summary.requiresTypedConfirmation ? typed : undefined,
        }),
      );
      toast.success(`${name} wurde gelöscht.`);
      onClose();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Löschen fehlgeschlagen.";
      toast.error(message);
      if (message === DELETION_CONFIRMATION_MISMATCH) {
        // The server found a Schulbegleiter login this summary did not show,
        // e.g. the invitation was accepted meanwhile. Load it again, so the
        // new numbers and the phrase field appear.
        setLoad({ status: "loading" });
        setAttempt((n) => n + 1);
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
        <DialogTitle>Schulbegleiter löschen?</DialogTitle>
        <DialogDescription>
          Mit <strong className="text-foreground">{name}</strong> wird Folgendes
          gelöscht:
        </DialogDescription>
      </DialogHeader>

      {load.status === "loading" ? (
        <div
          className="grid gap-2"
          aria-busy="true"
          aria-label="Übersicht wird geladen"
        >
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : null}

      {load.status === "error" ? (
        <div className="grid justify-items-start gap-2">
          <p
            role="alert"
            className="text-sm text-destructive"
          >
            {load.message}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setLoad({ status: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Erneut laden
          </Button>
        </div>
      ) : null}

      {summary ? (
        <>
          <DeletionSummaryList summary={summary} />
          <p className="text-sm font-medium text-destructive">
            Das kann nicht rückgängig gemacht werden.
          </p>
        </>
      ) : null}

      {summary?.requiresTypedConfirmation ? (
        <div className="grid gap-2">
          <Label htmlFor={inputId}>Zum Bestätigen diesen Satz eintippen:</Label>
          <p
            id={phraseId}
            className="rounded-md border bg-muted px-3 py-2 text-sm font-medium break-words"
          >
            {DELETION_CONFIRMATION_PHRASE}
          </p>
          <Input
            id={inputId}
            name="confirmation"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-describedby={phraseId}
            disabled={busy}
            // Keep the phone from changing the words.
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {phraseMatches ? (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Check
                className="size-4 text-primary"
                aria-hidden
              />
              Satz stimmt überein.
            </p>
          ) : null}
        </div>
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
          {busy ? "Bitte warten…" : "Endgültig löschen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

const numberFormat = new Intl.NumberFormat("de-DE");

function plural(n: number, one: string, many: string) {
  return `${numberFormat.format(n)} ${n === 1 ? one : many}`;
}

function DeletionSummaryList({
  summary,
}: {
  summary: SchoolAssistantDeletionSummary;
}) {
  const { entries, requests } = summary;
  const deletesAccount = summary.account === "deleted";

  const items: string[] = [];
  if (deletesAccount) {
    items.push(
      entries.total === 0
        ? "Keine Einträge"
        : `${plural(entries.total, "Eintrag", "Einträge")} (davon ${numberFormat.format(entries.signed)} unterschrieben)` +
            (entries.firstDate && entries.lastDate
              ? `, ${formatDate(entries.firstDate)} – ${formatDate(entries.lastDate)}`
              : ""),
    );
    if (entries.history > 0) {
      items.push(
        `${plural(entries.history, "frühere Fassung", "frühere Fassungen")} bearbeiteter oder entfernter Einträge`,
      );
    }
    items.push(
      summary.monthlyReports === 0
        ? "Keine Monatsberichte"
        : `${plural(summary.monthlyReports, "Monatsbericht", "Monatsberichte")} mit Unterschrift der Lehrkraft`,
    );
  }
  items.push(
    summary.assignedChildren === 0
      ? "Keine Kinder-Zuordnungen"
      : `Zuordnungen zu ${plural(summary.assignedChildren, "Kind", "Kindern")}`,
  );
  items.push(
    summary.vertretungen === 0
      ? "Keine geplanten Vertretungen"
      : plural(
          summary.vertretungen,
          "geplante Vertretung",
          "geplante Vertretungen",
        ),
  );
  if (deletesAccount) {
    items.push(
      requests.total === 0
        ? "Keine Anträge auf Vertretung oder indirekte Leistung"
        : `${plural(requests.total, "Antrag", "Anträge")} auf Vertretung oder indirekte Leistung (davon ${numberFormat.format(requests.open)} offen)`,
    );
  }
  if (summary.workshopAttendances > 0) {
    items.push(
      plural(
        summary.workshopAttendances,
        "Workshop-Teilnahme",
        "Workshop-Teilnahmen",
      ),
    );
  }

  return (
    <div className="grid gap-3 text-sm">
      <ul className="grid list-disc gap-1 pl-5">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>
        {summary.account === "deleted" ? (
          <>
            <strong>Benutzerkonto:</strong> Die Anmeldung ist danach nicht mehr
            möglich.
          </>
        ) : summary.account === "kept" ? (
          <>
            <strong>Benutzerkonto bleibt:</strong>{" "}
            {"Es hat inzwischen Admin-Rechte."} Das Konto mit seinen Einträgen
            und Monatsberichten bleibt erhalten.
          </>
        ) : (
          <>
            <strong>Einladung:</strong> Die offene Einladung wird zurückgezogen,
            der Link in der E-Mail funktioniert danach nicht mehr.
          </>
        )}
      </p>
    </div>
  );
}
