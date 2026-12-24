"use client";
import { runAction } from "@/lib/run-action";
import type { ActionData } from "@/lib/action-result";

import { useEffect, useMemo, useReducer, useState, useTransition } from "react";
import {
  FileDown,
  Loader2,
  Mail,
  Plus,
  Pencil,
  RotateCcw,
  Trash,
  Undo2,
} from "lucide-react";
import { match } from "ts-pattern";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MonthYearPicker } from "@/components/month-year-picker";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CostBearerExportDialog } from "@/features/kostentraeger-export";
import {
  listWorkEventsForChildAction,
  createWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  previewRestoreWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
} from "../../actions";
import {
  restoreQuestion,
  type RestoreQuestion,
  type RestoreWithdrawal,
} from "../../restore-question";
import { plannedSchoolAssistant } from "../../planned-assistant";
import {
  formatEntryDayAndTime,
  formatMonthYearLong,
  formatShortDateWithWeekday,
} from "@/lib/utils";
import { currentMonthInBerlin, spanMinutes, todayIsoBerlin } from "@/lib/dates";
import type { SerializedChild } from "../../serialize";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "../calendar/school-assistant-combobox";
import { isBilledEntryType } from "../../billed-entries";
import { holidayOn, holidayRefusal } from "@/lib/school-holiday";
import { SIGNATURE_PENDING_LABEL, SIGNED_LABEL } from "@/lib/signature-status";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";

type Props = {
  child: SerializedChild;
  /**
   * Every Schulbegleiter, by profile id (SchoolAssistantOption); those whose
   * invitation is open are offered disabled.
   */
  schoolAssistantOptions: SchoolAssistantOption[];
};

type HistoryResult = ActionData<typeof listWorkEventsForChildAction>;
type WorkEvent = HistoryResult["events"][number];

function groupByMonth(events: WorkEvent[]) {
  const groups = new Map<string, { label: string; rows: WorkEvent[] }>();
  for (const e of events) {
    const key = e.date.slice(0, 7); // YYYY-MM
    if (!groups.has(key)) {
      groups.set(key, { label: formatMonthYearLong(e.date), rows: [] });
    }
    groups.get(key)!.rows.push(e);
  }
  return [...groups.entries()].map(([key, val]) => ({ key, ...val }));
}

// An entry that is not a real span (it ends before it starts, or at an
// impossible time like 25:00) counts 0 minutes, as in the export (#399).
function minutesOf(e: WorkEvent) {
  if (!e.startTime || !e.endTime) return 0;
  return spanMinutes(e.startTime, e.endTime);
}

function formatHours(mins: number) {
  return (mins / 60).toFixed(2).replace(".", ",");
}

// Header summary for one month. Struck-through rows (deleted, or replaced by
// an admin correction) stay visible for the audit trail but are not counted;
// unsigned rows are counted but called out, since the export leaves them out
// until the Schulbegleiter signs.
function monthSummary(rows: WorkEvent[]) {
  const current = rows.filter((r) => !r.deleted);
  const unsignedMins = current
    .filter((r) => !r.signed)
    .reduce((sum, r) => sum + minutesOf(r), 0);
  const total = `${current.length} ${current.length === 1 ? "Eintrag" : "Einträge"} · ${formatHours(current.reduce((sum, r) => sum + minutesOf(r), 0))} h`;
  return unsignedMins > 0
    ? `${total} · davon ${formatHours(unsignedMins)} h noch nicht unterschrieben`
    : total;
}

// A restored billed entry (work, indirect) comes back without a signature;
// a sick day keeps its own (see handleRestore).
function losesSignatureOnRestore(e: WorkEvent) {
  return e.signed && isBilledEntryType(e.type);
}

function restoreLabel(e: WorkEvent) {
  return losesSignatureOnRestore(e)
    ? "Wiederherstellen (ohne Unterschrift)"
    : "Wiederherstellen";
}

// No restore on a signed original whose correction can be taken back:
// "Korrektur zurücknehmen" on the correction brings it back with its
// signature, while a restore would make the Schulbegleiter confirm it again
// for nothing.
function offersRestore(e: WorkEvent) {
  return !e.hasCorrectionToTakeBack;
}

// The month of such an original's correction, when an admin moved it to
// another month: "Korrektur zurücknehmen" is offered only there, so the
// original points to it. In the original's own month the button is right
// there, so null.
function correctionInOtherMonth(e: WorkEvent) {
  const at = e.correctionToTakeBackMonth;
  if (!at) return null;
  const [year, month] = e.date.split("-").map(Number);
  return at.year === year && at.month === month ? null : at;
}

// "Oktober 2026", from the year and month alone, as a calendar date (UTC
// midnight): the device's time zone cannot shift it into another month.
function monthLabel({ year, month }: Period) {
  return formatMonthYearLong(new Date(Date.UTC(year, month - 1, 1)));
}

// The hint on an original whose correction is in another month; it opens
// that month.
function CorrectionInOtherMonthHint({
  entry,
  onOpen,
}: {
  entry: WorkEvent;
  onOpen: (month: Period) => void;
}) {
  const at = correctionInOtherMonth(entry);
  if (!at) return null;
  const label = monthLabel(at);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onOpen(at)}
          className="w-fit rounded bg-amber-500/15 px-1 py-0.5 text-left text-[10px] text-amber-700 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {`Korrektur im ${label} – dort zurücknehmen`}
        </button>
      </TooltipTrigger>
      <TooltipContent>{`${label} anzeigen`}</TooltipContent>
    </Tooltip>
  );
}

// An admin's correction the Schulbegleiter has not confirmed yet: live and
// unsigned, and the server found its signed original to bring back.
function canTakeBack(e: WorkEvent) {
  return !e.deleted && !e.signed && e.canTakeBackCorrection;
}

const TAKE_BACK_LABEL = "Korrektur zurücknehmen";

/** The tag of a version an admin made, next to its signature status. */
const BY_ADMIN_LABEL = "Von der Verwaltung";

/**
 * The question before a delete. It names whose entry it is, the day and the
 * time, so the admin sees which of two similar rows goes, and what a restore
 * would bring back: a signed work or indirect entry comes back without its
 * signature. Deleting an open correction leaves the entry it replaced
 * withdrawn, and a restore of that entry brings it back without a signature
 * too; where "Korrektur zurücknehmen" would bring it back signed, the question
 * says so, like the admin's list of a Schulbegleiter's sick days. (Restoring
 * the deleted correction and then taking it back also does that; the help
 * explains it, the question stays short.)
 */
function deleteQuestion(e: WorkEvent): RestoreQuestion {
  const when = formatEntryDayAndTime(e.date, e.startTime, e.endTime);
  if (e.isOpenCorrection) {
    const takeBack = canTakeBack(e)
      ? ` Soll er mit seiner Unterschrift wieder gelten, nehmen Sie die Korrektur stattdessen zurück („${TAKE_BACK_LABEL}“).`
      : "";
    return {
      title: "Korrektur löschen?",
      description: `Korrektur von ${e.userName} am ${when} löschen? Der ursprüngliche Eintrag bleibt dabei zurückgezogen. Stellen Sie ihn wieder her, kommt er ohne Unterschrift zurück.${takeBack}`,
    };
  }
  const restore = losesSignatureOnRestore(e)
    ? "Er lässt sich hier wiederherstellen, kommt dann aber ohne Unterschrift zurück und muss erneut unterschrieben werden."
    : "Er lässt sich hier wiederherstellen.";
  return {
    title: "Eintrag löschen?",
    description: `Eintrag von ${e.userName} am ${when} löschen? ${restore}`,
  };
}

/**
 * A question before a change, asked in the app's own dialog (ConfirmDialog),
 * never the browser's box.
 */
type Question = RestoreQuestion & {
  confirmLabel: string;
  variant: "default" | "destructive";
  /** Makes the change; throws on a refusal, so the question stays open. */
  run: () => Promise<void>;
};

type Period = { year: number; month: number };
// month null = "Alle" (the whole selected year)
type Selection = { year: number; month: number | null };

// One reducer holds all history-tab data so the first load can adopt the
// server-resolved default period (period + events together) without kicking off
// a second fetch.
type State = {
  childId: string;
  status: "loading" | "loaded" | "error";
  events: WorkEvent[];
  message: string;
  period: Selection | null;
  earliest: Period | null;
  order: "asc" | "desc";
  // Incremented only by actions that must trigger a fetch.
  fetchGen: number;
};

type Action =
  | { type: "FETCH_START" }
  | { type: "SET_MONTH"; month: number | null }
  | { type: "SET_YEAR"; year: number }
  | { type: "SET_ORDER"; order: "asc" | "desc" }
  | { type: "JUMP_TO"; year: number; month: number }
  | { type: "RELOAD" }
  | {
      type: "LOADED";
      childId: string;
      events: WorkEvent[];
      resolved: Selection;
      earliest: Period | null;
    }
  | { type: "ERROR"; childId: string; message: string };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "FETCH_START":
      return { ...state, status: "loading" };
    case "SET_MONTH":
      return state.period
        ? {
            ...state,
            period: { ...state.period, month: action.month },
            fetchGen: state.fetchGen + 1,
          }
        : state;
    case "SET_YEAR":
      return state.period
        ? {
            ...state,
            period: { ...state.period, year: action.year },
            fetchGen: state.fetchGen + 1,
          }
        : state;
    case "SET_ORDER":
      return { ...state, order: action.order, fetchGen: state.fetchGen + 1 };
    case "JUMP_TO":
      return {
        ...state,
        period: { year: action.year, month: action.month },
        fetchGen: state.fetchGen + 1,
      };
    case "RELOAD":
      return { ...state, fetchGen: state.fetchGen + 1 };
    case "LOADED":
      return {
        ...state,
        childId: action.childId,
        status: "loaded",
        events: action.events,
        earliest: action.earliest,
        // Adopt the server default on first load / child switch, keep the
        // user's selection otherwise.
        period:
          action.childId !== state.childId
            ? action.resolved
            : (state.period ?? action.resolved),
      };
    case "ERROR":
      return {
        ...state,
        childId: action.childId,
        status: "error",
        message: action.message,
      };
    default:
      return state;
  }
}

export function TabHistory({ child, schoolAssistantOptions }: Props) {
  const [state, dispatch] = useReducer(reducer, {
    childId: child.id,
    status: "loading",
    events: [],
    message: "",
    period: null,
    earliest: null,
    order: "desc",
    fetchGen: 0,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<WorkEvent | null>(null);
  const [formData, setFormData] = useState({
    date: "",
    startTime: "",
    endTime: "",
    note: "",
  });
  // A new entry's Schulbegleiter, as the admin chose them in the list
  // "Mitarbeiter"; null until they choose one. Until then the entry is for
  // the person the child's plan names for its date, and follows the date
  // when it changes (plannedSchoolAssistant). A choice is a click on a name,
  // or Enter on the highlighted one, also on the person already shown; it
  // stays when the date changes. Opening the list and closing it without a
  // choice (Escape, a click outside) is none. An edit keeps the entry's own
  // person.
  const [pickedProfileId, setPickedProfileId] = useState<string | null>(null);
  const profileId =
    pickedProfileId ??
    plannedSchoolAssistant(child, formData.date, schoolAssistantOptions) ??
    "";
  const [isPending, startTransition] = useTransition();
  const [exportOpen, setExportOpen] = useState(false);
  // The question before a delete, restore or take-back, in the app's own
  // dialog. It stays set while the dialog closes, so the dialog doesn't go
  // blank as it fades out.
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = (next: Question) => {
    setQuestion(next);
    setAsking(true);
  };

  // A WORK entry is a Vertretung when this child has a Vertretung block for the
  // same substitute (the entry's user) on the same day. Vertretung is not a flag
  // on the Event, so it is derived from the child's serialized Vertretungen.
  const vertretungKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const v of child.vertretungen) {
      // Skip invitation-pending substitutes (no linked User) — they cannot have
      // signed WORK Events to correlate with.
      if (!v.substituteUserId) continue;
      keys.add(`${v.substituteUserId}|${v.date}`);
    }
    return keys;
  }, [child.vertretungen]);

  // null mid-switch (state still belongs to the previous child) → picker hidden.
  const active = state.childId === child.id ? state.period : null;

  useEffect(() => {
    let cancelled = false;
    dispatch({ type: "FETCH_START" });
    // Mid-switch the childId is still the previous child's, so treat it as "no
    // selection yet" and let the server resolve a fresh default.
    const sameChild = state.childId === child.id;
    const query =
      sameChild && state.period
        ? {
            year: state.period.year,
            month: state.period.month,
            order: state.order,
          }
        : undefined;
    runAction(listWorkEventsForChildAction(child.id, query))
      .then((res) => {
        if (cancelled) return;
        dispatch({
          type: "LOADED",
          childId: child.id,
          events: res.events,
          resolved: { year: res.year, month: res.month },
          earliest: res.earliest,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        dispatch({
          type: "ERROR",
          childId: child.id,
          message: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
        });
      });
    return () => {
      cancelled = true;
    };
    // Re-run only on child switch or when a user action increments fetchGen.
    // period/order/childId are read above but deliberately not deps: they are
    // always updated together with fetchGen, so LOADED adopting the server
    // default cannot cause a redundant fetch. Listing them would reintroduce it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [child.id, state.fetchGen]);

  const reload = () => dispatch({ type: "RELOAD" });

  const handleMonthChange = (month: number | null) =>
    dispatch({ type: "SET_MONTH", month });

  const handleYearChange = (year: number) =>
    dispatch({ type: "SET_YEAR", year });

  // Selectable range floor: earliest month with data, or — for a child with no
  // data yet — the current Berlin month (as the server's default period), so
  // it is always selectable.
  const periodFloor = state.earliest ?? currentMonthInBerlin();
  const minYear = state.earliest?.year;

  const handleOpenAdd = () => {
    setEditingEvent(null);
    setPickedProfileId(null);
    setFormData({
      date: todayIsoBerlin(),
      startTime: "",
      endTime: "",
      note: "",
    });
    setDialogOpen(true);
  };

  const handleOpenEdit = (e: WorkEvent) => {
    setEditingEvent(e);
    // No person: an edit keeps the entry's Schulbegleiter.
    setFormData({
      date: e.date,
      startTime: e.startTime ?? "",
      endTime: e.endTime ?? "",
      note: e.note ?? "",
    });
    setDialogOpen(true);
  };

  const handleDelete = (e: WorkEvent) =>
    ask({
      ...deleteQuestion(e),
      confirmLabel: "Löschen",
      variant: "destructive",
      run: async () => {
        try {
          await runAction(deleteWorkEventAsAdminAction(e.id));
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Fehler beim Löschen.",
          );
          throw err;
        }
        toast.success("Eintrag gelöscht.");
        reload();
      },
    });

  // A restored work or indirect entry comes back without a signature. It is
  // billed only once the Schulbegleiter confirms it again in the app, like an
  // admin's correction. A sick day is never billed and keeps its signature.
  // A restore also withdraws every other live version of the entry, even a
  // confirmed correction (#396): the server says which first, the question
  // names them, and the restore refuses if that changed in between.
  const handleRestore = (e: WorkEvent) => {
    // Throws on a refusal, after saying why.
    const restore = async (withdrawals: RestoreWithdrawal[]) => {
      try {
        await runAction(restoreWorkEventAsAdminAction(e.id, withdrawals));
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Fehler beim Wiederherstellen.",
        );
        throw err;
      }
      toast.success(
        isBilledEntryType(e.type)
          ? "Eintrag wiederhergestellt. Er wird abgerechnet, sobald die Schulbegleitung ihn bestätigt hat."
          : "Eintrag wiederhergestellt.",
      );
      reload();
    };
    startTransition(async () => {
      let preview: ActionData<typeof previewRestoreWorkEventAsAdminAction>;
      try {
        preview = await runAction(previewRestoreWorkEventAsAdminAction(e.id));
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Fehler beim Wiederherstellen.",
        );
        return;
      }
      const { withdrawals, handedOverMonth } = preview;
      const restoring = restoreQuestion(e, withdrawals, handedOverMonth);
      if (!restoring) {
        // Nothing to warn about: restored without asking. The refusal has
        // been shown.
        await restore(withdrawals).catch(() => {});
        return;
      }
      ask({
        ...restoring,
        confirmLabel: "Wiederherstellen",
        variant: "default",
        run: () => restore(withdrawals),
      });
    });
  };

  // "Korrektur zurücknehmen": an admin's correction the Schulbegleiter has
  // not confirmed yet is taken back, and the signed entry it replaced counts
  // again with its signature, so nobody has to sign again. The server offers
  // it only where that is safe (canTakeBackCorrection).
  const handleTakeBack = (e: WorkEvent) =>
    ask({
      title: "Korrektur zurücknehmen?",
      description: `Die Korrektur wird zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder; ${e.userName} muss nichts neu bestätigen.`,
      confirmLabel: "Zurücknehmen",
      variant: "destructive",
      run: async () => {
        try {
          await runAction(takeBackCorrectionAsAdminAction(e.id));
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Fehler beim Zurücknehmen.",
          );
          throw err;
        }
        toast.success(
          "Korrektur zurückgenommen. Der ursprüngliche, unterschriebene Eintrag gilt wieder.",
        );
        reload();
      },
    });

  // Direct work on a day the child's school is off (a public or school
  // holiday of its plan) is refused (#424): a new entry, or an entry moved
  // to such a day. The form says so before anything is saved. An entry that
  // already lies on such a day can still be corrected there.
  const movesWork =
    !editingEvent ||
    (editingEvent.type === "WORK" && formData.date !== editingEvent.date);
  const offDay = movesWork
    ? holidayOn(child.school?.holidays ?? [], formData.date)
    : null;
  const schoolOff = offDay ? holidayRefusal(formData.date, offDay.name) : null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (schoolOff) return;
    startTransition(async () => {
      try {
        if (editingEvent) {
          // No userId: an edit keeps the entry's Schulbegleiter
          // (updateWorkEventAsAdmin).
          const { date, startTime, endTime, note } = formData;
          await runAction(
            updateWorkEventAsAdminAction(editingEvent.id, {
              // The entry as this dialog showed it: the save is refused if
              // it changed since.
              version: editingEvent.version,
              date,
              startTime,
              endTime,
              note: note || undefined,
            }),
          );
          toast.success("Eintrag aktualisiert.");
          reload();
        } else {
          if (!profileId) throw new Error("Benutzer auswählen.");
          await runAction(
            createWorkEventAsAdminAction({
              childId: child.id,
              profileId,
              date: formData.date,
              startTime: formData.startTime,
              endTime: formData.endTime,
              note: formData.note || undefined,
            }),
          );
          toast.success("Eintrag hinzugefügt.");
          // Jump to the new entry's month so it is visible even if it lands
          // outside the period currently shown; this also refetches.
          const [year, month] = formData.date.split("-").map(Number);
          dispatch({ type: "JUMP_TO", year, month });
        }
        setDialogOpen(false);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
        );
      }
    });
  };

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Übersicht aller Arbeitszeiten der Schulbegleiter mit{" "}
            <strong>
              {child.firstName} {child.lastName}
            </strong>
            .
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleOpenAdd}
            >
              <Plus className="mr-1 h-4 w-4" />
              Eintrag
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExportOpen(true)}
            >
              <FileDown />
              Exportieren
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0}>
                  <Button
                    type="button"
                    size="sm"
                    disabled
                  >
                    <Mail />
                    An Kostenstelle senden
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>Kommt in Kürze.</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {active && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-fit">
              <MonthYearPicker
                id="history-period"
                label="Zeitraum"
                month={active.month}
                year={active.year}
                earliest={periodFloor}
                allowAll
                onMonthChange={handleMonthChange}
                onYearChange={handleYearChange}
              />
            </div>
            <Select
              value={state.order}
              onValueChange={(v) =>
                dispatch({ type: "SET_ORDER", order: v as "asc" | "desc" })
              }
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="desc">Neueste zuerst</SelectItem>
                <SelectItem value="asc">Älteste zuerst</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        {match(state)
          .with({ status: "error", childId: child.id }, ({ message }) => (
            <div className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
              {message}
            </div>
          ))
          .with({ status: "loaded", childId: child.id, events: [] }, () => (
            <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
              Keine Einträge in diesem Zeitraum.
            </div>
          ))
          .with({ status: "loaded", childId: child.id }, ({ events }) => (
            <div className="flex flex-col gap-3">
              {groupByMonth(events).map(({ key, label, rows }) => (
                <div
                  key={key}
                  className="overflow-hidden rounded-md border"
                >
                  <div className="flex items-baseline justify-between gap-2 border-b bg-muted/40 px-4 py-2">
                    <h4 className="text-sm font-medium">{label}</h4>
                    <span className="text-right text-xs text-muted-foreground">
                      {monthSummary(rows)}
                    </span>
                  </div>
                  <ul className="divide-y">
                    {rows.map((r) => (
                      <li
                        key={r.id}
                        className={`grid grid-cols-1 gap-1.5 px-4 py-3 text-sm hover:bg-muted/30 md:grid-cols-[max-content_1fr_max-content_max-content] md:items-center md:gap-3 md:py-2 ${
                          r.deleted ? "opacity-60" : ""
                        }`}
                      >
                        <span
                          className={`font-medium ${
                            r.deleted ? "line-through" : ""
                          }`}
                        >
                          {formatShortDateWithWeekday(r.date)}
                        </span>
                        <span className="text-muted-foreground flex flex-col gap-0.5">
                          <span className="flex items-center gap-2">
                            {r.userName}
                            {r.type === "INDIRECT" && (
                              <span className="rounded bg-violet-500/10 px-1 py-0.5 text-[10px] text-violet-600">
                                Indirekt
                              </span>
                            )}
                            {vertretungKeys.has(`${r.userId}|${r.date}`) && (
                              <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-700">
                                Vertretung
                              </span>
                            )}
                            {r.signed ? (
                              <>
                                <span className="rounded bg-emerald-500/10 px-1 py-0.5 text-[10px] text-emerald-600">
                                  {SIGNED_LABEL}
                                </span>
                                {r.signatureBase64 && (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={`data:image/png;base64,${r.signatureBase64}`}
                                    alt="Unterschrift"
                                    className="h-5 max-w-[100px] rounded border bg-white object-contain"
                                  />
                                )}
                              </>
                            ) : (
                              <>
                                {/* Who made this version: an entry is
                                    unsigned only because an admin created,
                                    corrected or restored it (a
                                    Schulbegleiter signs on saving). */}
                                <span className="rounded bg-primary/10 px-1 py-0.5 text-[10px] text-primary">
                                  {BY_ADMIN_LABEL}
                                </span>
                                {/* The status, as everywhere; a deleted
                                    version waits for nothing. */}
                                {!r.deleted && (
                                  <span className="rounded bg-amber-500/10 px-1 py-0.5 text-[10px] text-amber-700">
                                    {SIGNATURE_PENDING_LABEL}
                                  </span>
                                )}
                              </>
                            )}
                            {r.deleted && (
                              <span className="rounded bg-destructive/10 px-1 py-0.5 text-[10px] text-destructive">
                                Gelöscht/Bearbeitet
                              </span>
                            )}
                          </span>
                          {r.note && (
                            <span className="text-xs">Hinweis: {r.note}</span>
                          )}
                          <CorrectionInOtherMonthHint
                            entry={r}
                            onOpen={(at) =>
                              dispatch({ type: "JUMP_TO", ...at })
                            }
                          />
                        </span>
                        <span className="tabular-nums">
                          {r.startTime ?? "—"} – {r.endTime ?? "—"}
                        </span>
                        <div className="flex items-center gap-1">
                          {r.deleted ? (
                            offersRestore(r) && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                    onClick={() => handleRestore(r)}
                                    aria-label={restoreLabel(r)}
                                  >
                                    <Undo2 className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {restoreLabel(r)}
                                </TooltipContent>
                              </Tooltip>
                            )
                          ) : (
                            <>
                              {canTakeBack(r) && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                      onClick={() => handleTakeBack(r)}
                                      aria-label={TAKE_BACK_LABEL}
                                    >
                                      <RotateCcw className="h-4 w-4" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {TAKE_BACK_LABEL}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                aria-label="Eintrag bearbeiten"
                                onClick={() => handleOpenEdit(r)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:bg-destructive/10"
                                aria-label="Eintrag löschen"
                                onClick={() => handleDelete(r)}
                              >
                                <Trash className="h-4 w-4" />
                              </Button>
                            </>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))
          .otherwise(() => (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Lade Historie…
            </div>
          ))}

        <Dialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {editingEvent
                  ? "Eintrag bearbeiten"
                  : "Neuen Eintrag hinzufügen"}
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleSubmit}
              className="flex flex-col gap-4"
            >
              <div className="flex flex-col gap-2">
                <Label htmlFor="entry-person">Mitarbeiter</Label>
                {/* An edit keeps the entry's Schulbegleiter: someone else
                    would have to confirm work they did not do. */}
                {editingEvent ? (
                  <>
                    <Input
                      id="entry-person"
                      readOnly
                      value={editingEvent.userName}
                      aria-describedby="entry-person-hint"
                    />
                    <p
                      id="entry-person-hint"
                      className="text-xs text-muted-foreground"
                    >
                      Die Schulbegleitung eines Eintrags lässt sich nicht
                      ändern. Ist es die falsche Person, löschen Sie den Eintrag
                      und legen ihn für die richtige Person neu an.
                    </p>
                  </>
                ) : (
                  // A Schulbegleiter whose invitation is open has no account,
                  // so nobody could confirm the entry: listed, but not
                  // selectable (decided 2026-12-22). The server refuses them
                  // too. Saving without a person is refused in handleSubmit.
                  <SchoolAssistantCombobox
                    id="entry-person"
                    options={schoolAssistantOptions}
                    value={profileId || null}
                    onChange={setPickedProfileId}
                    placeholder="Bitte wählen..."
                    required
                    disableInvited
                    modal
                  />
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="entry-date">Datum</Label>
                <Input
                  id="entry-date"
                  type="date"
                  required
                  value={formData.date}
                  aria-invalid={schoolOff ? true : undefined}
                  aria-describedby={
                    schoolOff ? "history-entry-school-off" : undefined
                  }
                  onChange={(e) =>
                    setFormData((p) => ({ ...p, date: e.target.value }))
                  }
                />
                {schoolOff && (
                  <p
                    id="history-entry-school-off"
                    className="rounded-md border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                  >
                    {schoolOff}
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="entry-start">Von</Label>
                  <Input
                    id="entry-start"
                    type="time"
                    required
                    value={formData.startTime}
                    onChange={(e) =>
                      setFormData((p) => ({ ...p, startTime: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="entry-end">Bis</Label>
                  <Input
                    id="entry-end"
                    type="time"
                    required
                    value={formData.endTime}
                    onChange={(e) =>
                      setFormData((p) => ({ ...p, endTime: e.target.value }))
                    }
                  />
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="entry-note">Hinweis (optional)</Label>
                {/* A textarea, as in the Schulbegleiter's form: a text input
                    would drop the note's line breaks. A longer note stored
                    before the limit shows in full and can be saved unchanged
                    (#401). */}
                <Textarea
                  id="entry-note"
                  rows={3}
                  maxLength={SHORT_TEXT_MAX_LENGTH}
                  value={formData.note}
                  onChange={(e) =>
                    setFormData((p) => ({ ...p, note: e.target.value }))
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
                  disabled={isPending || Boolean(schoolOff)}
                >
                  {isPending && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  Speichern
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <CostBearerExportDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          childId={child.id}
          childName={`${child.firstName} ${child.lastName}`}
          minYear={minYear}
        />

        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={question?.title ?? ""}
          description={question?.description}
          confirmLabel={question?.confirmLabel}
          variant={question?.variant}
          onConfirm={async () => {
            await question?.run();
          }}
        />
      </div>
    </TooltipProvider>
  );
}
