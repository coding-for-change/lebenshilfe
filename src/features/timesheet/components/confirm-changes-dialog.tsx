"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatDateLong, formatDuration } from "@/lib/dates";
import { SignaturePadDialog } from "./signature-pad-dialog";
import { confirmWorkEventsAction, rejectCorrectionAction } from "../actions";
import { REJECTED, REJECT_QUESTION } from "../open-correction";
import { hasTimesToCheck } from "./own-totals";
import { TimesToCheckBadge } from "./times-to-check-badge";
import {
  CONFIRMATION_OUTDATED,
  sickDayOrigin,
  sickDayToConfirm,
} from "../entries-awaiting-confirmation";

export type PendingConfirmEvent = {
  id: string;
  /**
   * The entry's version as shown here (entryVersion). The confirmation sends
   * it back, so the signature covers only what the Schulbegleiter saw (#491).
   */
  version: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  type?: string;
  child: { firstName: string; lastName: string } | null;
  /**
   * An admin's correction of a signed entry (isOpenCorrection): it can be
   * rejected ("Ablehnen", #414), which brings the signed entry back.
   */
  isCorrection?: boolean;
};

type Props = {
  open: boolean;
  /** Called when the user defers (Später, Esc, click-away). */
  onLater: () => void;
  /** Called after the entries were successfully signed. */
  onConfirmed: () => void;
  events: PendingConfirmEvent[];
  signerLabel: string;
};

export function ConfirmChangesDialog({
  open,
  onLater,
  onConfirmed,
  events,
  signerLabel,
}: Props) {
  const router = useRouter();
  // The entries as the list showed them when "Signieren" was pressed, each
  // with its version; null while the signature pad is closed. The signature
  // covers exactly these: the page may load its data again while the pad is
  // open (AutoRefresh), and an entry that came in or changed then was not
  // seen. The server refuses when the entries awaiting confirmation are no
  // longer these, and the list shows the new ones to sign.
  const [signing, setSigning] = useState<Array<{
    id: string;
    version: string;
  }> | null>(null);
  const signOpen = signing !== null;
  const setSignOpen = (next: boolean) => {
    setSigning(
      next ? events.map((e) => ({ id: e.id, version: e.version })) : null,
    );
  };
  // The pad says how many entries the signature covers: those kept at
  // "Signieren", not the list as the page loaded it since.
  const signedCount = signing?.length ?? events.length;
  const [submitting, setSubmitting] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  // The page loads the list again afterwards, without the rejected entry. A
  // refused rejection loads it again too: the correction may be gone or
  // confirmed meanwhile, and the list shows its current state.
  const handleReject = async (id: string) => {
    if (!confirm(REJECT_QUESTION)) return;
    setRejectingId(id);
    try {
      await runAction(rejectCorrectionAction(id));
      toast.success(REJECTED);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Ablehnen fehlgeschlagen.",
      );
      router.refresh();
    } finally {
      setRejectingId(null);
    }
  };

  const handleSign = async (pngBase64: string) => {
    if (!signing) return;
    setSubmitting(true);
    try {
      await runAction(
        confirmWorkEventsAction({
          entries: signing,
          signaturePngBase64: pngBase64,
        }),
      );
      toast.success("Änderungen bestätigt.");
      setSignOpen(false);
      onConfirmed();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Bestätigung fehlgeschlagen.";
      toast.error(message);
      if (message === CONFIRMATION_OUTDATED) {
        // An entry changed or came in after this list was shown, and nothing
        // was confirmed. Back to the list, loaded again, to check it once
        // more.
        setSignOpen(false);
        router.refresh();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) onLater();
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-5 text-amber-600" />
              Änderungen bestätigen
            </DialogTitle>
            <DialogDescription>
              {events.length === 1
                ? "Ein Eintrag wurde von der Verwaltung erstellt, geändert oder wiederhergestellt. Bitte prüfen und signieren Sie ihn, um ihn zu bestätigen."
                : `${events.length} Einträge wurden von der Verwaltung erstellt, geändert oder wiederhergestellt. Bitte prüfen und signieren Sie sie, um sie zu bestätigen.`}
              {events.some((e) => e.isCorrection) &&
                " Stimmt eine Änderung nicht, lehnen Sie sie ab: Dann gilt Ihr ursprünglicher Eintrag wieder."}
            </DialogDescription>
          </DialogHeader>

          <ul className="max-h-64 space-y-2 overflow-y-auto">
            {events.map((ev) => {
              const dur =
                ev.startTime && ev.endTime
                  ? formatDuration(ev.startTime, ev.endTime)
                  : "";
              return (
                <li
                  key={ev.id}
                  className="rounded-lg border p-3 text-sm"
                >
                  {/* An own sick day has no child and no times: it reads as
                      the day it is for, and who made the change. */}
                  {ev.type === "SICK" ? (
                    <p className="font-medium">
                      {sickDayToConfirm(ev.date)}{" "}
                      <span className="font-normal text-muted-foreground">
                        {sickDayOrigin(Boolean(ev.isCorrection))}
                      </span>
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {ev.child
                            ? `${ev.child.firstName} ${ev.child.lastName}`
                            : "Arbeit"}
                          {ev.type === "INDIRECT" && (
                            <span className="font-normal text-muted-foreground">
                              {" "}
                              · indirekte Leistung
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          {ev.startTime}–{ev.endTime}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                        {/* With the year: an entry can be from any month. */}
                        <span>
                          {formatDateLong(ev.date)} {ev.date.getUTCFullYear()}
                        </span>
                        {hasTimesToCheck(ev) ? (
                          <TimesToCheckBadge />
                        ) : (
                          dur && (
                            <Badge
                              variant="secondary"
                              className="font-mono"
                            >
                              {dur}
                            </Badge>
                          )
                        )}
                      </div>
                    </>
                  )}
                  {ev.note && (
                    <p className="mt-1 text-muted-foreground">{ev.note}</p>
                  )}
                  {ev.isCorrection && (
                    <div className="mt-2 flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleReject(ev.id)}
                        disabled={submitting || rejectingId !== null}
                      >
                        Ablehnen
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={onLater}
              disabled={submitting}
            >
              Später
            </Button>
            <Button
              type="button"
              onClick={() => setSignOpen(true)}
              disabled={submitting}
            >
              Signieren
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SignaturePadDialog
        open={signOpen}
        onOpenChange={setSignOpen}
        title="Änderungen signieren"
        subtitle={`Mit Ihrer Unterschrift bestätigen Sie ${signedCount === 1 ? "einen Eintrag" : `${signedCount} Einträge`}.`}
        signerLabel={signerLabel}
        onConfirm={handleSign}
        submitting={submitting}
      />
    </>
  );
}
