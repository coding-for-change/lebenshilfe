"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WEEKDAYS_LONG, parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { weekdayOfIso } from "@/lib/schedule";
import { cn, formatDate } from "@/lib/utils";
import {
  changeAssignmentAction,
  listAssignmentVersionsFromAction,
  resetAssignmentDayAction,
} from "../../actions";
import type { SerializedAssignment } from "../../serialize";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";

// A Zuweisung on one day of the child's calendar: who accompanies the child
// and when, for this date only ("Nur dieser Tag") or for this weekday from
// the date on ("Ab diesem Datum"). The server takes a Schulbegleiter's
// complete windows of the date, so the form sends their other windows of the
// day along with the one added, changed or removed here.

const WHOLE_DAY = { startTime: "00:00", endTime: "23:59" };

type Scope = "day" | "from";

type Props = {
  childId: string;
  /** The day's date, YYYY-MM-DD. */
  isoDate: string;
  /** Every Zuweisung window of the child on this date. */
  dayAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** The window to change; none = add one. */
  editing?: SerializedAssignment;
  onSaved: () => void;
  onCancel: () => void;
};

/** "Ganzer Tag" or "08:00–12:00". */
export function assignmentTimeLabel(a: {
  startTime: string;
  endTime: string;
}): string {
  return isWhole(a) ? "Ganzer Tag" : `${a.startTime}–${a.endTime}`;
}

export function AssignmentForm({
  childId,
  isoDate,
  dayAssignments,
  schoolAssistantOptions,
  editing,
  onSaved,
  onCancel,
}: Props) {
  const ids = useId();
  const [profileId, setProfileId] = useState(
    editing?.profileId ?? schoolAssistantOptions[0]?.id ?? "",
  );
  const [wholeDay, setWholeDay] = useState(editing ? isWhole(editing) : true);
  const [start, setStart] = useState(
    editing && !isWhole(editing) ? editing.startTime : "08:00",
  );
  const [end, setEnd] = useState(
    editing && !isWhole(editing) ? editing.endTime : "12:00",
  );
  const [scope, setScope] = useState<Scope>("day");
  const [laterVersions, setLaterVersions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Weekly changes may not start in the past (they would rewrite weeks
  // already worked); a past day is changed on its own.
  const past = isoDate < todayIsoBerlin();
  const weekday = WEEKDAYS_LONG[weekdayOfIso(isoDate)];
  const dateLabel = formatDate(parseIsoDate(isoDate));

  // Versions starting on or after the date are replaced — say so up front.
  useEffect(() => {
    if (scope !== "from" || !profileId) return;
    let cancelled = false;
    runAction(listAssignmentVersionsFromAction(childId, profileId, isoDate))
      .then((dates) => {
        if (!cancelled) setLaterVersions(dates.filter((d) => d > isoDate));
      })
      .catch(() => {
        if (!cancelled) setLaterVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, childId, profileId, isoDate]);

  /** The Schulbegleiter's windows of the date, without the edited one. */
  function otherWindows() {
    return dayAssignments
      .filter((a) => a.profileId === profileId && a.id !== editing?.id)
      .map(({ startTime, endTime }) => ({ startTime, endTime }));
  }

  async function save(
    blocks: { startTime: string; endTime: string }[],
    message: string,
  ) {
    if (!profileId) {
      setError("Bitte Schulbegleiter wählen.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { trimmed, effective } = await runAction(
        changeAssignmentAction({
          childId,
          profileId,
          date: isoDate,
          scope,
          blocks,
        }),
      );
      toast.success(message, {
        description:
          scope === "day"
            ? `Nur am ${dateLabel} – andere Tage bleiben unverändert.`
            : `Jeden ${weekday} ab ${dateLabel}.`,
      });
      if (trimmed) {
        // Only the part within the Stundenplan counts.
        toast.info("Zuweisung auf den Stundenplan gekürzt.", {
          description: `Gilt ${effective
            .map((s) => `${s.start}–${s.end}`)
            .join(", ")}.`,
        });
      }
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!editing) return;
    setBusy(true);
    setError(null);
    try {
      await runAction(
        resetAssignmentDayAction(childId, editing.profileId, isoDate),
      );
      toast.success("Wöchentliche Zuweisung gilt wieder.", {
        description: `Für ${dateLabel}.`,
      });
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Zurücksetzen fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  const changed = wholeDay ? WHOLE_DAY : { startTime: start, endTime: end };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">
        {editing ? `Zuweisung ${editing.userName}` : "Neue Zuweisung"}
      </div>

      {editing ? null : (
        <SchoolAssistantCombobox
          options={schoolAssistantOptions}
          value={profileId || null}
          onChange={(id) => setProfileId(id ?? "")}
          placeholder="Schulbegleiter…"
        />
      )}

      <label className="flex cursor-pointer items-center gap-2">
        <Checkbox
          checked={wholeDay}
          onCheckedChange={(v) => setWholeDay(v === true)}
        />
        <span className="text-xs">Ganzer Tag (laut Stundenplan)</span>
      </label>
      {wholeDay ? null : (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${ids}-start`}
              className="text-xs"
            >
              Von
            </Label>
            <Input
              id={`${ids}-start`}
              type="time"
              step={900}
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="h-8"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${ids}-end`}
              className="text-xs"
            >
              Bis
            </Label>
            <Input
              id={`${ids}-end`}
              type="time"
              step={900}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="h-8"
            />
          </div>
        </div>
      )}

      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">Gilt für</legend>
        <ScopeOption
          name={`${ids}-scope`}
          checked={scope === "day"}
          onSelect={() => setScope("day")}
          label="Nur dieser Tag"
          hint={dateLabel}
        />
        <ScopeOption
          name={`${ids}-scope`}
          checked={scope === "from"}
          onSelect={() => setScope("from")}
          disabled={past}
          label="Ab diesem Datum"
          hint={
            past
              ? "Nicht für vergangene Tage"
              : `Jeden ${weekday} ab ${dateLabel}`
          }
        />
      </fieldset>
      {scope === "from" && laterVersions.length > 0 ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200">
          Ersetzt die bereits geplante Zuweisung ab{" "}
          {laterVersions.map((d) => formatDate(parseIsoDate(d))).join(", ")}.
        </p>
      ) : null}

      {error ? <div className="text-xs text-destructive">{error}</div> : null}

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        {editing ? (
          <>
            {editing.source === "day" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={reset}
                disabled={busy}
                title="Wieder die wöchentliche Zuweisung verwenden"
              >
                Zurücksetzen
              </Button>
            ) : null}
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => save(otherWindows(), "Zuweisung entfernt.")}
              disabled={busy}
            >
              Entfernen
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCancel}
            disabled={busy}
          >
            Zurück
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          onClick={() =>
            save([...otherWindows(), changed], "Zuweisung gespeichert.")
          }
          disabled={busy}
        >
          {busy ? "Speichert…" : editing ? "Speichern" : "Anlegen"}
        </Button>
      </div>
    </div>
  );
}

function isWhole(a: { startTime: string; endTime: string }) {
  return a.startTime === WHOLE_DAY.startTime && a.endTime === WHOLE_DAY.endTime;
}

function ScopeOption({
  name,
  checked,
  onSelect,
  disabled,
  label,
  hint,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  disabled?: boolean;
  label: string;
  hint: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2 rounded-sm px-1 py-1 hover:bg-accent",
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        className="mt-0.5"
      />
      <span className="flex flex-col">
        <span className="text-xs font-medium">{label}</span>
        <span className="text-[11px] text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}
