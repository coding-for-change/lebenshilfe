"use client";
import { runAction } from "@/lib/run-action";
import { PAST_START_HINT } from "./past-start-hint";
import { savePlanChange } from "../../emptied-vertretungen";
import { useConfirm } from "@/components/use-confirm";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MobileSheet } from "@/components/mobile-sheet";
import { formatDate } from "@/lib/utils";
import { parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import {
  hasVersionOn,
  sameBlocks,
  versionInEffect,
  type PlanVersion,
} from "@/lib/schedule";
import { DAY_LABELS_DE } from "@/components/calendar/week-utils";
import {
  listPlanVersionsFromAction,
  saveWeeklyPlanAction,
} from "../../actions";

type EditBlock = { key: string; startTime: string; endTime: string };

/** After every version: the ones planned last. */
const LAST_DATE = "9999-12-31";

let keySeq = 0;
const nextKey = () => `b${++keySeq}`;

/** "HH:MM" plus minutes, capped at 23:59. */
function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(":").map(Number);
  const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * The blocks per weekday in effect on a date; before the child's first
 * Stundenplan, the ones planned last.
 */
function blocksByWeekday(
  versions: PlanVersion[],
  dateIso: string,
): EditBlock[][] {
  const at = hasVersionOn(versions, dateIso) ? dateIso : LAST_DATE;
  return Array.from({ length: 7 }, (_, weekday) =>
    (versionInEffect(versions, weekday, at)?.blocks ?? [])
      .map((b) => ({
        key: nextKey(),
        startTime: b.startTime,
        endTime: b.endTime,
      }))
      .sort((a, b) => a.startTime.localeCompare(b.startTime)),
  );
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  childLabel: string;
  versions: PlanVersion[];
  onSaved: () => void;
};

/**
 * Window for the weekly Stundenplan of a child: the blocks per weekday that
 * apply to every week from "Gültig ab" on. Past weeks keep their plan, and
 * dates changed individually in the calendar keep their own Stundenplan.
 */
export function WeeklyPlanDialog({
  open,
  onOpenChange,
  childId,
  childLabel,
  versions,
  onSaved,
}: Props) {
  const today = todayIsoBerlin();
  const [validFrom, setValidFrom] = useState(today);
  const [days, setDays] = useState<EditBlock[][]>(() =>
    blocksByWeekday(versions, today),
  );
  // Until the admin edits a weekday, its blocks follow "Gültig ab": they show
  // the plan in effect on that date, so a save never copies another
  // version's blocks over it by accident.
  const [edited, setEdited] = useState<ReadonlySet<number>>(new Set());
  const [showWeekend, setShowWeekend] = useState(
    () => days[5].length > 0 || days[6].length > 0,
  );
  const [planned, setPlanned] = useState<
    { weekday: number; validFrom: string }[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();

  // A changed weekday's versions after "Gültig ab" are replaced on save — say
  // so up front. The other weekdays keep theirs.
  useEffect(() => {
    if (!open || !validFrom) return;
    let cancelled = false;
    runAction(listPlanVersionsFromAction(childId, validFrom))
      .then((rows) => {
        if (!cancelled) setPlanned(rows);
      })
      .catch(() => {
        if (!cancelled) setPlanned([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, childId, validFrom]);

  function update(weekday: number, next: EditBlock[]) {
    setEdited((prev) => new Set(prev).add(weekday));
    setDays((prev) => prev.map((d, i) => (i === weekday ? next : d)));
  }

  function changeValidFrom(next: string) {
    setValidFrom(next);
    if (next) {
      const reloaded = blocksByWeekday(versions, next).map((blocks, weekday) =>
        edited.has(weekday) ? days[weekday] : blocks,
      );
      setDays(reloaded);
      if (reloaded[5].length > 0 || reloaded[6].length > 0) {
        setShowWeekend(true);
      }
    }
  }

  // Before the child's first Stundenplan a save writes all seven weekdays, so
  // what the window shows for each of them goes along.
  const first = !hasVersionOn(versions, validFrom);

  async function handleSave() {
    setError(null);
    if (!validFrom) {
      setError("Bitte „Gültig ab“ wählen.");
      return;
    }
    setBusy(true);
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            saveWeeklyPlanAction({
              confirmed,
              childId,
              validFrom,
              // Only what was edited here: another admin may have changed the
              // other weekdays since the window opened.
              weekdays: first ? [0, 1, 2, 3, 4, 5, 6] : [...edited].sort(),
              blocks: days.flatMap((blocks, weekday) =>
                first || edited.has(weekday)
                  ? blocks.map((b) => ({
                      weekday,
                      startTime: b.startTime,
                      endTime: b.endTime,
                    }))
                  : [],
              ),
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success("Wochenstundenplan gespeichert.", {
        description: `Gilt ab ${formatDate(parseIsoDate(validFrom))} für alle Wochen.`,
      });
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  const weekdays = showWeekend ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
  const currentSince = versions
    .map((v) => v.validFrom)
    .filter((d) => d <= today)
    .sort()
    .at(-1);
  const replaced = [
    ...new Set(
      planned
        .filter(
          (v) =>
            first ||
            !sameBlocks(
              days[v.weekday],
              versionInEffect(versions, v.weekday, validFrom)?.blocks ?? [],
            ),
        )
        .map((v) => v.validFrom),
    ),
  ];

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Wochenstundenplan"
      description={`${childLabel} · gilt für alle Wochen ab dem gewählten Datum`}
      className="md:max-w-2xl"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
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
      <div className="flex flex-col gap-4">
        {confirmDialog}
        <Field>
          <FieldLabel htmlFor="plan-valid-from">
            <FieldContent>
              <span>Gültig ab</span>
            </FieldContent>
          </FieldLabel>
          <DatePicker
            id="plan-valid-from"
            value={validFrom}
            onChange={changeValidFrom}
          />
          <p className="text-xs text-muted-foreground">
            Wochen davor behalten ihren bisherigen Stundenplan. Tage, die im
            Kalender einzeln geändert wurden, behalten ihren eigenen
            Stundenplan.
          </p>
          {validFrom && validFrom < today ? (
            <p className="text-xs text-muted-foreground">{PAST_START_HINT}</p>
          ) : null}
          {currentSince ? (
            <p className="text-xs text-muted-foreground">
              Aktueller Plan gilt seit {formatDate(parseIsoDate(currentSince))}.
            </p>
          ) : null}
          {replaced.length > 0 ? (
            <p className="rounded-md border border-cal-check/30 bg-cal-check-soft px-2 py-1 text-xs text-cal-check-text">
              Ersetzt den bereits geplanten Stundenplan ab{" "}
              {replaced.map((d) => formatDate(parseIsoDate(d))).join(", ")}.
            </p>
          ) : null}
        </Field>

        <div className="flex flex-col gap-3">
          {weekdays.map((wd) => (
            <WeekdayBlocks
              key={wd}
              label={DAY_LABELS_DE[wd]}
              blocks={days[wd]}
              onChange={(next) => update(wd, next)}
            />
          ))}
          {!showWeekend ? (
            <button
              type="button"
              className="self-start text-xs text-muted-foreground underline-offset-2 hover:underline"
              onClick={() => setShowWeekend(true)}
            >
              Samstag und Sonntag anzeigen
            </button>
          ) : null}
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </MobileSheet>
  );
}

function WeekdayBlocks({
  label,
  blocks,
  onChange,
}: {
  label: string;
  blocks: EditBlock[];
  onChange: (next: EditBlock[]) => void;
}) {
  const set = (key: string, patch: Partial<EditBlock>) =>
    onChange(blocks.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  const last = blocks.at(-1);
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            onChange([
              ...blocks,
              {
                key: nextKey(),
                startTime: last ? last.endTime : "08:00",
                endTime: last ? addMinutes(last.endTime, 45) : "13:00",
              },
            ])
          }
        >
          <Plus />
          Block
        </Button>
      </div>
      {blocks.length === 0 ? (
        <p className="text-xs text-muted-foreground">Kein Unterricht.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {blocks.map((b) => (
            <li
              key={b.key}
              className="flex items-center gap-2"
            >
              <Input
                type="time"
                step={900}
                value={b.startTime}
                onChange={(e) => set(b.key, { startTime: e.target.value })}
                className="h-8 w-28"
                aria-label={`${label} Beginn`}
              />
              <span className="text-muted-foreground">–</span>
              <Input
                type="time"
                step={900}
                value={b.endTime}
                onChange={(e) => set(b.key, { endTime: e.target.value })}
                className="h-8 w-28"
                aria-label={`${label} Ende`}
              />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Block entfernen"
                onClick={() => onChange(blocks.filter((x) => x.key !== b.key))}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
