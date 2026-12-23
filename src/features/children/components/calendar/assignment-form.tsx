"use client";
import { runAction } from "@/lib/run-action";
import { savePlanChange } from "../../emptied-vertretungen";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { WEEKDAYS_LONG, parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { weekdayOfIso } from "@/lib/schedule";
import { cn, formatDate } from "@/lib/utils";
import {
  changeAssignmentAction,
  listAssignmentVersionsFromAction,
  resetAssignmentDayAction,
} from "../../actions";
import type { AssignmentChangeInput } from "../../schemas";
import type { SerializedAssignment } from "../../serialize";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";
import { TimeWindowFields, useTimeWindow } from "./time-window-fields";

// A Zuweisung on one day of the child's calendar: who accompanies the child
// and when, for this date only ("Nur dieser Tag") or for this weekday from
// the date on ("Ab diesem Datum"). The server takes a Schulbegleiter's
// complete windows of the date, so the form sends their other windows of the
// day along with the one added, changed or removed here.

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
  startTime: string | null;
  endTime: string | null;
}): string {
  return a.startTime && a.endTime
    ? `${a.startTime}–${a.endTime}`
    : "Ganzer Tag";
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
  const [profileId, setProfileId] = useState(editing?.profileId ?? "");
  const time = useTimeWindow(
    editing?.startTime && editing.endTime
      ? { start: editing.startTime, end: editing.endTime }
      : null,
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
  function otherWindows(): AssignmentChangeInput["blocks"] {
    return dayAssignments
      .filter((a) => a.profileId === profileId && a.id !== editing?.id)
      .map(({ startTime, endTime }) =>
        startTime !== null && endTime !== null
          ? { startTime, endTime }
          : { startTime: null, endTime: null },
      );
  }

  async function save(
    blocks: AssignmentChangeInput["blocks"],
    message: string,
  ) {
    if (!profileId) {
      setError("Bitte Schulbegleiter wählen.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await savePlanChange((confirmed) =>
        runAction(
          changeAssignmentAction({
            confirmed,
            childId,
            profileId,
            date: isoDate,
            scope,
            blocks,
          }),
        ),
      );
      if (!saved) return;
      const { trimmed, effective } = saved;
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
      const saved = await savePlanChange((confirmed) =>
        runAction(
          resetAssignmentDayAction(
            childId,
            editing.profileId,
            isoDate,
            confirmed,
          ),
        ),
      );
      if (!saved) return;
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

      <TimeWindowFields
        label="Ganzer Tag (laut Stundenplan)"
        time={time}
      />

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
            save([...otherWindows(), time.value], "Zuweisung gespeichert.")
          }
          disabled={busy}
        >
          {busy ? "Speichert…" : editing ? "Speichern" : "Anlegen"}
        </Button>
      </div>
    </div>
  );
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
