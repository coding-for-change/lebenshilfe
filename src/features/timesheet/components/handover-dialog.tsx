"use client";
import { runAction } from "@/lib/run-action";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ShieldCheck } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { SignaturePadDialog } from "./signature-pad-dialog";
import { submitMonthlyReportAction } from "../actions";
import { entriesAwaitingConfirmationMessage } from "../entries-awaiting-confirmation";
import { openRequestsMessage } from "../open-requests";
import { HANDOVER_OUTDATED, HANDOVER_TOO_FAR_BACK } from "../handover-as-shown";
import { entryVersion } from "@/lib/entry-version";
import {
  MONTHS_LONG,
  WEEKDAYS_SHORT,
  formatMinutes,
  weekdayIndex,
} from "@/lib/dates";
import type { Event } from "@/generated/prisma";
import type { VertretungDay } from "./timesheet-shell";
import { hasTimesToCheck, ownTotals } from "./own-totals";
import { TimesToCheckBadge } from "./times-to-check-badge";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  year: number;
  month: number;
  /**
   * The month's live entries. The hand-over sends each with its version
   * (`updatedAt`): the teacher signs only the month as shown (#524).
   */
  events: Array<
    Pick<
      Event,
      "id" | "date" | "type" | "startTime" | "endTime" | "childId" | "updatedAt"
    > & {
      child: { firstName: string; lastName: string } | null;
    }
  >;
  /** Days this user steps in as substitute — used to flag Vertretung entries. */
  substituteOn?: VertretungDay[];
  /**
   * The month's entries that wait for the Schulbegleiter's confirmation. The
   * hand-over waits for them (#466); the server refuses it too.
   */
  awaitingConfirmationCount?: number;
  /** Leads to the confirmation of the open corrections. */
  onReviewCorrections?: () => void;
  /**
   * The Schulbegleiter's requests for days of the month that the admins have
   * still to decide. The hand-over waits for them too (F11); the server
   * refuses it as well.
   */
  openRequestCount?: number;
};

type Stage = "intro" | "sign" | "done";

export function HandoverDialog({
  open,
  onOpenChange,
  year,
  month,
  events,
  substituteOn = [],
  awaitingConfirmationCount = 0,
  onReviewCorrections,
  openRequestCount = 0,
}: Props) {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>("intro");
  const [supervisorName, setSupervisorName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const byDay = useMemo(() => {
    const map = new Map<number, typeof events>();
    for (const ev of events) {
      const d = ev.date.getUTCDate();
      const arr = map.get(d) ?? [];
      arr.push(ev);
      map.set(d, arr);
    }
    return map;
  }, [events]);

  // Vertretung is stored as a plain WORK Event; it is recognised by a matching
  // Vertretung block (same child + day) among the days this user substitutes.
  const vertretungKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const v of substituteOn) keys.add(`${v.childId}|${v.date}`);
    return keys;
  }, [substituteOn]);

  const isVertretung = useCallback(
    (ev: Pick<Event, "type" | "date" | "childId">) =>
      ev.type === "WORK" &&
      ev.childId != null &&
      vertretungKeys.has(`${ev.childId}|${ev.date.toISOString().slice(0, 10)}`),
    [vertretungKeys],
  );

  // The Schulbegleiter's own month: time with two children at once counts
  // once, and an entry with impossible times counts 0 (#483). Direkt and
  // Vertretung each show their own time; what they share counts once in the
  // total.
  const totals = useMemo(() => {
    const own = ownTotals(events, isVertretung);
    return {
      direct: formatMinutes(own.directMinutes),
      indirect: formatMinutes(own.indirectMinutes),
      vertretung: formatMinutes(own.vertretungMinutes),
      overlap:
        own.overlapMinutes > 0 ? formatMinutes(own.overlapMinutes) : null,
      hours: formatMinutes(own.totalMinutes),
      sickDays: own.sickDays,
      count: events.length,
    };
  }, [events, isVertretung]);

  const waiting = awaitingConfirmationCount > 0 || openRequestCount > 0;

  // The month as the dialog showed it when the teacher went on to sign: its
  // entries, each with its version, and its totals; null while the signature
  // pad is closed. The teacher signs exactly these (#524): the page may load
  // its data again while the pad is open (AutoRefresh), and an entry that
  // came in or changed then was not checked. The server refuses when the
  // month's entries are no longer these, and the dialog loads it again.
  const [signing, setSigning] = useState<{
    entries: Array<{ id: string; version: string }>;
    totals: typeof totals;
  } | null>(null);
  const sigOpen = signing !== null;
  const setSigOpen = (next: boolean) => {
    setSigning(
      next
        ? {
            entries: events.map((e) => ({
              id: e.id,
              version: entryVersion(e),
            })),
            totals,
          }
        : null,
    );
  };
  const signedTotals = signing?.totals ?? totals;

  const reset = () => {
    setStage("intro");
    setSupervisorName("");
  };

  const handleOpenChange = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };

  const submit = async (pngBase64: string) => {
    if (!signing) return;
    setSubmitting(true);
    try {
      await runAction(
        submitMonthlyReportAction({
          year,
          month,
          supervisorName: supervisorName.trim(),
          signaturePngBase64: pngBase64,
          entries: signing.entries,
        }),
      );
      setSigOpen(false);
      setStage("done");
      toast.success("Monat freigegeben.");
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : "Freigabe fehlgeschlagen.";
      toast.error(message);
      if (message === HANDOVER_OUTDATED || message === HANDOVER_TOO_FAR_BACK) {
        // The month's entries are not the ones the dialog showed, and nothing
        // was signed. The dialog closes and the page loads the month again,
        // so the teacher checks the new total when it is opened again (or
        // the month view says it is too far back). The signature goes, as it
        // must cover the new total; the teacher's name stays.
        setSigOpen(false);
        setStage("intro");
        onOpenChange(false);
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
        onOpenChange={handleOpenChange}
      >
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5" />
              {stage === "done"
                ? "Monat freigegeben"
                : `Freigabe — ${MONTHS_LONG[month - 1]} ${year}`}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {stage === "done"
                ? `Der Monat ${MONTHS_LONG[month - 1]} ${year} wurde freigegeben.`
                : `Übersicht und Freigabe der Einträge im ${MONTHS_LONG[month - 1]} ${year}.`}
            </DialogDescription>
          </DialogHeader>

          {stage === "intro" && (
            <div className="space-y-4">
              {waiting && (
                <div
                  role="alert"
                  className="space-y-3 rounded-xl border border-amber-200 bg-amber-500/10 p-4 text-sm text-amber-900"
                >
                  {awaitingConfirmationCount > 0 && (
                    <p>
                      {entriesAwaitingConfirmationMessage(
                        awaitingConfirmationCount,
                      )}
                    </p>
                  )}
                  {openRequestCount > 0 && (
                    <p>{openRequestsMessage(openRequestCount)}</p>
                  )}
                  {awaitingConfirmationCount > 0 && onReviewCorrections && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        handleOpenChange(false);
                        onReviewCorrections();
                      }}
                    >
                      Korrekturen prüfen
                    </Button>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-border bg-muted/40 p-4">
                <p className="text-sm">
                  Bitte geben Sie Ihr Telefon nun an Ihre Lehrkraft, damit diese
                  den Monat prüfen und unterschreiben kann.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                <Stat
                  label="Direkt"
                  value={totals.direct}
                />
                <Stat
                  label="Indirekt"
                  value={totals.indirect}
                />
                <Stat
                  label="Vertretung"
                  value={totals.vertretung}
                />
                <Stat
                  label="Krank"
                  value={
                    totals.sickDays === 1 ? "1 Tag" : `${totals.sickDays} Tage`
                  }
                />
              </div>
              {totals.overlap && (
                <p className="text-xs text-muted-foreground">
                  Direkt und Vertretung überschneiden sich um {totals.overlap};
                  diese Zeit zählt in der Summe einmal.
                </p>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="supervisor">Name Lehrkraft</Label>
                <Input
                  id="supervisor"
                  maxLength={SHORT_TEXT_MAX_LENGTH}
                  value={supervisorName}
                  onChange={(e) => setSupervisorName(e.target.value)}
                  placeholder="z.B. Frau Meier"
                />
              </div>

              <div className="rounded-xl border border-border overflow-hidden">
                <div className="px-3 py-2 text-xs font-medium uppercase tracking-wider text-muted-foreground bg-muted/40">
                  Tage im {MONTHS_LONG[month - 1]}
                </div>
                <ul className="max-h-64 overflow-auto divide-y divide-border">
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(
                    (day) => {
                      const dayEvents = byDay.get(day) ?? [];
                      const date = new Date(Date.UTC(year, month - 1, day));
                      const wd = WEEKDAYS_SHORT[weekdayIndex(date)];
                      const sick = dayEvents.find((e) => e.type === "SICK");
                      const workEvents = dayEvents.filter(
                        (e) =>
                          (e.type === "WORK" || e.type === "INDIRECT") &&
                          e.startTime &&
                          e.endTime,
                      );
                      return (
                        <li
                          key={day}
                          className="flex items-start justify-between gap-2 px-3 py-2 text-sm"
                        >
                          <span className="pt-0.5 font-mono tabular-nums text-muted-foreground">
                            {wd} {String(day).padStart(2, "0")}.
                          </span>
                          {sick ? (
                            <Badge className="bg-rose-500/15 text-rose-700 border-rose-200">
                              Krank
                            </Badge>
                          ) : workEvents.length > 0 ? (
                            <div className="flex flex-col items-end gap-1">
                              {workEvents.map((e) => (
                                <span
                                  key={e.id}
                                  className="flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-right"
                                >
                                  {e.child && (
                                    <span className="font-medium">
                                      {e.child.firstName} {e.child.lastName}
                                    </span>
                                  )}
                                  <span className="font-mono tabular-nums text-muted-foreground">
                                    {e.startTime}–{e.endTime}
                                  </span>
                                  {hasTimesToCheck(e) && <TimesToCheckBadge />}
                                  {e.type === "INDIRECT" ? (
                                    <Badge className="bg-violet-500/15 text-violet-700 border-violet-200">
                                      Indirekt
                                    </Badge>
                                  ) : isVertretung(e) ? (
                                    <Badge className="bg-amber-500/15 text-amber-700 border-amber-200">
                                      Vertretung
                                    </Badge>
                                  ) : null}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </li>
                      );
                    },
                  )}
                </ul>
              </div>

              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={() => handleOpenChange(false)}
                >
                  Abbrechen
                </Button>
                <Button
                  disabled={!supervisorName.trim() || waiting}
                  onClick={() => setSigOpen(true)}
                >
                  Weiter zur Unterschrift
                </Button>
              </div>
            </div>
          )}

          {stage === "done" && (
            <div className="space-y-4 py-6 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700">
                <Check className="size-8" />
              </div>
              <p className="text-lg font-semibold">
                {MONTHS_LONG[month - 1]} {year} freigegeben
              </p>
              <p className="text-sm text-muted-foreground">
                {totals.count}{" "}
                {totals.count === 1 ? "Eintrag wurde" : "Einträge wurden"} von{" "}
                {supervisorName} unterschrieben.
              </p>
              <Button onClick={() => handleOpenChange(false)}>Fertig</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <SignaturePadDialog
        open={sigOpen}
        onOpenChange={setSigOpen}
        title={`${MONTHS_LONG[month - 1]} ${year}`}
        subtitle={`${signedTotals.count} ${signedTotals.count === 1 ? "Eintrag" : "Einträge"} · ${signedTotals.hours} Arbeit · ${signedTotals.sickDays} ${signedTotals.sickDays === 1 ? "Krankentag" : "Krankentage"}`}
        signerLabel={`${supervisorName || "Lehrkraft"} (Lehrkraft)`}
        onConfirm={submit}
        submitting={submitting}
      />
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-muted/40 p-2">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <p className="text-base font-semibold">{value}</p>
    </div>
  );
}
