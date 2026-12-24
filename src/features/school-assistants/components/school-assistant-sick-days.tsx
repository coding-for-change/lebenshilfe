"use client";
import { runAction } from "@/lib/run-action";
import type { ActionData } from "@/lib/action-result";

import { useEffect, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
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
import { Textarea } from "@/components/ui/textarea";
import {
  createSickDayAsAdminAction,
  deleteWorkEventAsAdminAction,
  listSickDaysForSchoolAssistantAction,
  takeBackCorrectionAsAdminAction,
  updateSickDayAsAdminAction,
} from "@/features/children/actions";
import {
  MONTHS_LONG,
  currentMonthInBerlin,
  isValidIsoDate,
  todayIsoBerlin,
} from "@/lib/dates";
import { SIGNATURE_PENDING_LABEL, SIGNED_LABEL } from "@/lib/signature-status";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";
import { formatDate, formatShortDateWithWeekday } from "@/lib/utils";

// A Schulbegleiter's own sick days, on their page (decided 2026-12-21). An
// admin enters a sick day, or changes its day and note; the Schulbegleiter
// then signs it in "Änderungen bestätigen", and only then does it count. A
// change of a signed sick day is a correction, which the Schulbegleiter can
// reject and the admin can take back until it is confirmed.

type Listed = NonNullable<
  ActionData<typeof listSickDaysForSchoolAssistantAction>
>;
type SickDay = Listed["sickDays"][number];
type Month = Listed["handedOverMonths"][number];

type Loaded = {
  /** Which year of which person the rows are, and the load they came from. */
  key: string;
  /** null: the person has no account yet (the invitation is open). */
  listed: Listed | null;
  error: string | null;
};

type Props = {
  profileId: string;
  /** The Schulbegleiter's name, for the questions. */
  name: string;
};

function statusOf(day: SickDay) {
  if (day.signed) {
    return {
      label: SIGNED_LABEL,
      tone: "border-emerald-200 text-emerald-700",
    };
  }
  return {
    label: day.isCorrection
      ? `Korrektur · ${SIGNATURE_PENDING_LABEL}`
      : SIGNATURE_PENDING_LABEL,
    tone: "border-amber-200 text-amber-700",
  };
}

/**
 * A question before a change, asked in the app's own dialog (ConfirmDialog),
 * never the browser's box.
 */
type Question = {
  title: string;
  description: string;
  confirmLabel: string;
  /** Makes the change; throws on a refusal, so the question stays open. */
  run: () => Promise<void>;
};

/**
 * The question before a delete. Deleting a correction leaves the signed sick
 * day it replaced withdrawn: the list offers "Korrektur zurücknehmen" instead
 * wherever that brings it back, so a correction offers "Löschen" only when it
 * can't (say, another sick day was entered for the original's day since).
 * The question says so, rather than leave the original withdrawn unsaid.
 */
function deleteQuestion(day: SickDay): Pick<Question, "title" | "description"> {
  const date = formatDate(day.date);
  return day.isCorrection
    ? {
        title: `Korrektur am ${date} löschen?`,
        description:
          "Der ursprüngliche, unterschriebene Krankheitstag bleibt dabei zurückgezogen: Er lässt sich nicht zurückholen, etwa weil für seinen Tag inzwischen ein anderer Krankheitstag eingetragen ist.",
      }
    : {
        title: "Krankheitstag löschen?",
        description: `Krankheitstag am ${date} löschen?`,
      };
}

/**
 * The warning when a sick day goes into a month the Schulbegleiter has
 * handed over to the teacher, like the restore's (#518): the sick day is not
 * in the month sum the teacher signed. A new sick day there, or one a change
 * moves there from another month (`from`, the sick day's day before the
 * change). A change that keeps it in its month warns not: the sick day was
 * there at the hand-over, signed (an unsigned one holds the hand-over back),
 * so it is in that sum. A warning only, the save stays allowed.
 */
function handedOverWarning(date: string, months: Month[], from?: string) {
  if (!isValidIsoDate(date)) return null;
  if (from && from.slice(0, 7) === date.slice(0, 7)) return null;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (!months.some((m) => m.year === year && m.month === month)) return null;
  return `Der ${MONTHS_LONG[month - 1]} ${year} ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten.`;
}

export function SchoolAssistantSickDays({ profileId, name }: Props) {
  const [year, setYear] = useState(() => currentMonthInBerlin().year);
  const [fetchGen, setFetchGen] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [editing, setEditing] = useState<SickDay | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({ date: "", note: "" });
  const [isPending, startTransition] = useTransition();
  // The question before a delete or take-back. It stays set while the dialog
  // closes, so the dialog doesn't go blank as it fades out.
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = (next: Question) => {
    setQuestion(next);
    setAsking(true);
  };

  const key = `${profileId}|${year}|${fetchGen}`;
  useEffect(() => {
    let cancelled = false;
    runAction(listSickDaysForSchoolAssistantAction(profileId, year))
      .then((listed) => {
        if (!cancelled) setLoaded({ key, listed, error: null });
      })
      .catch((err) => {
        if (cancelled) return;
        setLoaded({
          key,
          listed: null,
          error: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [key, profileId, year]);

  const current = loaded?.key === key ? loaded : null;
  const reload = () => setFetchGen((n) => n + 1);
  // A person's handed-over months don't depend on the year shown.
  const warning = handedOverWarning(
    form.date,
    loaded?.listed?.handedOverMonths ?? [],
    editing?.date,
  );

  const openCreate = () => {
    setEditing(null);
    setForm({ date: todayIsoBerlin(), note: "" });
    setDialogOpen(true);
  };

  const openEdit = (day: SickDay) => {
    setEditing(day);
    setForm({ date: day.date, note: day.note ?? "" });
    setDialogOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      try {
        if (editing) {
          await runAction(
            updateSickDayAsAdminAction(editing.id, {
              // The sick day as this dialog showed it: the save is refused if
              // it changed since.
              version: editing.version,
              date: form.date,
              note: form.note,
            }),
          );
          toast.success(
            "Krankheitstag geändert. Er zählt, sobald die Schulbegleitung die Änderung bestätigt hat.",
          );
        } else {
          await runAction(
            createSickDayAsAdminAction({
              profileId,
              date: form.date,
              note: form.note,
            }),
          );
          toast.success(
            "Krankheitstag eingetragen. Er zählt, sobald die Schulbegleitung ihn bestätigt hat.",
          );
        }
        setDialogOpen(false);
        // Show the year of the saved day; this also loads the list again.
        const savedYear = Number(form.date.slice(0, 4));
        if (savedYear !== year) setYear(savedYear);
        else reload();
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
        );
      }
    });
  };

  const handleDelete = (day: SickDay) =>
    ask({
      ...deleteQuestion(day),
      confirmLabel: "Löschen",
      run: async () => {
        try {
          await runAction(deleteWorkEventAsAdminAction(day.id));
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
          );
          throw err;
        }
        toast.success("Krankheitstag gelöscht.");
        reload();
      },
    });

  // "Korrektur zurücknehmen": the change is withdrawn and the signed sick day
  // it replaced counts again, with its signature.
  const handleTakeBack = (day: SickDay) =>
    ask({
      title: "Korrektur zurücknehmen?",
      description: `Die Änderung wird verworfen. Der ursprüngliche, unterschriebene Krankheitstag gilt wieder; ${name} muss nichts neu bestätigen.`,
      confirmLabel: "Zurücknehmen",
      run: async () => {
        try {
          await runAction(takeBackCorrectionAsAdminAction(day.id));
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Zurücknehmen fehlgeschlagen.",
          );
          throw err;
        }
        toast.success(
          "Korrektur zurückgenommen. Der ursprüngliche, unterschriebene Krankheitstag gilt wieder.",
        );
        reload();
      },
    });

  return (
    <section
      aria-labelledby="sb-sick-days-title"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="sb-sick-days-title"
          className="text-sm font-medium"
        >
          Krankheitstage
        </h3>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Vorheriges Jahr"
            onClick={() => setYear((y) => y - 1)}
          >
            <ChevronLeft />
          </Button>
          <span
            className="min-w-12 text-center text-sm tabular-nums"
            aria-live="polite"
          >
            {year}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Nächstes Jahr"
            onClick={() => setYear((y) => y + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Von der Verwaltung eingetragene oder geänderte Krankheitstage muss die
        Schulbegleitung in der App bestätigen. Erst dann zählen sie.
      </p>

      {!current ? (
        <p className="text-sm text-muted-foreground">Laden…</p>
      ) : current.error ? (
        <p
          role="alert"
          className="text-sm text-destructive"
        >
          {current.error}
        </p>
      ) : current.listed === null ? (
        <p className="text-sm text-muted-foreground">
          Krankheitstage lassen sich eintragen, sobald die Schulbegleitung ihre
          Einladung angenommen hat.
        </p>
      ) : (
        <>
          {current.listed.sickDays.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Keine Krankheitstage im Jahr {year}.
            </p>
          ) : (
            <ul
              aria-label={`Krankheitstage ${year}`}
              className="divide-y rounded-md border"
            >
              {current.listed.sickDays.map((day) => {
                const status = statusOf(day);
                const label = formatDate(day.date);
                return (
                  <li
                    key={day.id}
                    className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-sm font-medium">
                        {formatShortDateWithWeekday(day.date)}
                      </span>
                      <Badge
                        variant="outline"
                        className={`w-fit ${status.tone}`}
                      >
                        {status.label}
                      </Badge>
                      {day.note && (
                        <p className="text-sm break-words text-muted-foreground">
                          {day.note}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Krankheitstag am ${label} bearbeiten`}
                        onClick={() => openEdit(day)}
                        disabled={isPending}
                      >
                        Bearbeiten
                      </Button>
                      {day.canTakeBackCorrection ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={`Korrektur am ${label} zurücknehmen`}
                          onClick={() => handleTakeBack(day)}
                          disabled={isPending}
                        >
                          Korrektur zurücknehmen
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={`${day.isCorrection ? "Korrektur" : "Krankheitstag"} am ${label} löschen`}
                          onClick={() => handleDelete(day)}
                          disabled={isPending}
                        >
                          Löschen
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={openCreate}
          >
            <Plus /> Krankheitstag eintragen
          </Button>
        </>
      )}

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing ? "Krankheitstag bearbeiten" : "Krankheitstag eintragen"}
            </DialogTitle>
            <DialogDescription>
              {editing?.signed
                ? `Die Änderung zählt erst, wenn ${name} sie in der App bestätigt. Lehnt ${name} sie ab, gilt der bisherige, unterschriebene Krankheitstag wieder.`
                : `${name} muss den Krankheitstag in der App bestätigen. Erst dann zählt er.`}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={handleSubmit}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor="sick-day-date">Datum</Label>
              <Input
                id="sick-day-date"
                type="date"
                required
                value={form.date}
                aria-describedby={warning ? "sick-day-handed-over" : undefined}
                onChange={(e) =>
                  setForm((f) => ({ ...f, date: e.target.value }))
                }
              />
              {warning && (
                <p
                  id="sick-day-handed-over"
                  role="status"
                  className="rounded-md border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  {warning}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="sick-day-note">Hinweis (optional)</Label>
              {/* A longer note stored before the limit shows in full and can
                  be saved unchanged (#401). */}
              <Textarea
                id="sick-day-note"
                rows={3}
                maxLength={SHORT_TEXT_MAX_LENGTH}
                value={form.note}
                onChange={(e) =>
                  setForm((f) => ({ ...f, note: e.target.value }))
                }
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                disabled={isPending}
              >
                Abbrechen
              </Button>
              <Button
                type="submit"
                disabled={isPending}
              >
                {isPending && <Loader2 className="animate-spin" />}
                Speichern
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={question?.title ?? ""}
        description={question?.description}
        confirmLabel={question?.confirmLabel}
        // Both questions withdraw something: a sick day, or a correction.
        variant="destructive"
        onConfirm={async () => {
          await question?.run();
        }}
      />
    </section>
  );
}
