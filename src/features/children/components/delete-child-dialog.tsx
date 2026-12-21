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
import { Skeleton } from "@/components/ui/skeleton";
import { formatMonthYearLong } from "@/lib/utils";
import { deleteChildAction } from "../actions";
import {
  CHILD_DELETION_CONFIRMATION_MISMATCH,
  CHILD_DELETION_CONFIRMATION_PHRASE,
  CHILD_NOT_FOUND,
  matchesChildDeletionConfirmation,
  type ChildDeletionSummary,
} from "../schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  childName: string;
  /**
   * What the deletion deletes or unlinks, from the children page: undefined
   * while the page loads it, null when there is no such child (any more).
   */
  summary: ChildDeletionSummary | null | undefined;
};

/**
 * Asks before a child is deleted (#422). Lists what goes with the child
 * (Zuweisungen, Stundenplan, sick days, Vertretungen) and what stays without
 * it (entries and requests), with the hours per month that no Einsatznachweis
 * bills any more. If anything besides the child itself is stored, the delete
 * button enables only once the admin has typed the confirmation sentence. The
 * server counts and checks the sentence again.
 */
export function DeleteChildDialog({
  open,
  onOpenChange,
  childId,
  childName,
  summary,
}: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
    >
      <DialogContent>
        {/* Mounted on every open, so the input starts empty. */}
        <DeleteChildForm
          childId={childId}
          childName={childName}
          summary={summary}
          busy={busy}
          onBusyChange={setBusy}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function DeleteChildForm({
  childId,
  childName,
  summary,
  busy,
  onBusyChange,
  onClose,
}: {
  childId: string;
  childName: string;
  summary: ChildDeletionSummary | null | undefined;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const requiresTypedConfirmation = !!summary?.requiresTypedConfirmation;
  const canDelete =
    !!summary &&
    (!requiresTypedConfirmation || matchesChildDeletionConfirmation(typed));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canDelete || busy) return;
    onBusyChange(true);
    try {
      await runAction(
        deleteChildAction(childId, {
          confirmation: requiresTypedConfirmation ? typed : undefined,
        }),
      );
      toast.success(`${childName} wurde entfernt.`);
      onClose();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Löschen fehlgeschlagen.";
      toast.error(message);
      if (
        message === CHILD_DELETION_CONFIRMATION_MISMATCH ||
        message === CHILD_NOT_FOUND
      ) {
        // Something was stored for the child after the page was loaded, or
        // someone else deleted it. Load the page again, so this dialog lists
        // what is there now and asks for the sentence, or says that the child
        // is gone (and its row leaves the table).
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
        <DialogTitle>Kind löschen?</DialogTitle>
        <DialogDescription>
          <strong className="text-foreground">{childName}</strong> wird
          gelöscht.
        </DialogDescription>
      </DialogHeader>

      {summary === undefined ? (
        <div
          className="grid gap-2"
          aria-busy="true"
          aria-label="Übersicht wird geladen"
        >
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : null}

      {summary === null ? (
        <p
          role="alert"
          className="text-sm text-destructive"
        >
          Das Kind wurde nicht gefunden. Möglicherweise wurde es bereits
          gelöscht.
        </p>
      ) : null}

      {summary && !requiresTypedConfirmation ? (
        <p className="text-sm">
          Für das Kind sind keine Einträge, Zuweisungen, Stundenplan-Einträge,
          Krankheitstage, Vertretungen oder Anträge gespeichert.
        </p>
      ) : null}

      {summary && requiresTypedConfirmation ? (
        <>
          <DeletionSummary summary={summary} />
          <p className="text-sm font-medium text-destructive">
            Das kann nicht rückgängig gemacht werden.
          </p>
          <TypedConfirmationField
            phrase={CHILD_DELETION_CONFIRMATION_PHRASE}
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

const numberFormat = new Intl.NumberFormat("de-DE");

const hoursFormat = new Intl.NumberFormat("de-DE", {
  maximumFractionDigits: 2,
});

function plural(n: number, one: string, many: string) {
  return `${numberFormat.format(n)} ${n === 1 ? one : many}`;
}

/** "7,5 Std.", or a dash for none. */
function hours(minutes: number) {
  return minutes === 0 ? "–" : `${hoursFormat.format(minutes / 60)} Std.`;
}

function DeletionSummary({ summary }: { summary: ChildDeletionSummary }) {
  const deleted: string[] = [];
  if (summary.assignments > 0) {
    deleted.push(plural(summary.assignments, "Zuweisung", "Zuweisungen"));
  }
  if (summary.scheduleEntries > 0) {
    deleted.push(
      plural(
        summary.scheduleEntries,
        "Stundenplan-Eintrag",
        "Stundenplan-Einträge",
      ),
    );
  }
  if (summary.sickDays > 0) {
    deleted.push(plural(summary.sickDays, "Krankheitstag", "Krankheitstage"));
  }
  if (summary.vertretungen > 0) {
    deleted.push(
      plural(
        summary.vertretungen,
        "geplante Vertretung",
        "geplante Vertretungen",
      ),
    );
  }

  const kept: string[] = [];
  const { entries, requests } = summary;
  if (entries.total > 0) {
    kept.push(
      plural(entries.total, "Eintrag", "Einträge") +
        (entries.deleted > 0
          ? `, davon ${numberFormat.format(entries.deleted)} gelöscht`
          : ""),
    );
  }
  if (requests.total > 0) {
    kept.push(
      `${plural(requests.total, "Antrag", "Anträge")} auf Vertretung oder indirekte Leistung` +
        (requests.open > 0
          ? `, davon ${numberFormat.format(requests.open)} offen`
          : ""),
    );
  }

  return (
    <div className="grid gap-3 text-sm">
      {deleted.length > 0 ? (
        <div className="grid gap-1">
          <p className="font-medium">Mit dem Kind werden gelöscht:</p>
          <ul className="grid list-disc gap-1 pl-5">
            {deleted.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {kept.length > 0 ? (
        <div className="grid gap-1">
          <p className="font-medium">
            Bleiben gespeichert, gehören danach aber zu keinem Kind mehr:
          </p>
          <ul className="grid list-disc gap-1 pl-5">
            {kept.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.months.length > 0 ? <UnbilledHours summary={summary} /> : null}
    </div>
  );
}

/** The live entries' hours per month, which no Einsatznachweis bills any more. */
function UnbilledHours({ summary }: { summary: ChildDeletionSummary }) {
  const signed = summary.months.reduce((sum, m) => sum + m.signedMinutes, 0);
  const unsigned = summary.months.reduce(
    (sum, m) => sum + m.unsignedMinutes,
    0,
  );
  return (
    <div className="grid gap-1">
      <p>
        Für diese Stunden kann danach <strong>kein Einsatznachweis</strong> mehr
        erstellt werden:
      </p>
      <div className="max-h-60 overflow-y-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="px-3 py-1.5 font-medium">Monat</th>
              <th className="px-3 py-1.5 text-right font-medium">
                Unterschrieben
              </th>
              <th className="px-3 py-1.5 text-right font-medium">
                Nicht unterschrieben
              </th>
            </tr>
          </thead>
          <tbody>
            {summary.months.map((m) => (
              <tr
                key={m.month}
                className="border-t"
              >
                <td className="px-3 py-1.5">{formatMonthYearLong(m.month)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {hours(m.signedMinutes)}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {hours(m.unsignedMinutes)}
                </td>
              </tr>
            ))}
          </tbody>
          {summary.months.length > 1 ? (
            <tfoot>
              <tr className="border-t font-medium">
                <td className="px-3 py-1.5">Gesamt</td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {hours(signed)}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {hours(unsigned)}
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      <p>
        Bereits erstellte Einsatznachweise bleiben gültig. Einsatznachweise für
        Monate, die noch abgerechnet werden müssen, deshalb vorher erstellen.
      </p>
      <p className="text-xs text-muted-foreground">
        Unterschriebene Stunden wie im Einsatznachweis (mit Vor- und
        Nachviertelstunde, falls eingestellt), nicht unterschriebene wie
        erfasst.
      </p>
    </div>
  );
}
