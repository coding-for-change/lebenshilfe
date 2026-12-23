"use client";
import { runAction } from "@/lib/run-action";
import { PAST_START_HINT } from "./past-start-hint";
import { savePlanChange } from "../../emptied-vertretungen";

import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { WEEKDAYS_LONG, parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { toWindow, windowsOverlap } from "@/lib/assignments";
import type { Span } from "@/lib/calendar-fill";
import { weekdayOfIso } from "@/lib/schedule";
import { formatDate } from "@/lib/utils";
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
// complete windows, so the form sends their other ones along with the one
// added, changed or removed here: those of the day for a change of the day,
// and the weekly ones for a change from the date on, also when the day itself
// was changed.

type Scope = "day" | "from";

type Window = AssignmentChangeInput["blocks"][number];

/** "Ganzer Tag" or "08:00–12:00". */
export function assignmentTimeLabel(a: {
  startTime: string | null;
  endTime: string | null;
}): string {
  return a.startTime && a.endTime
    ? `${a.startTime}–${a.endTime}`
    : "Ganzer Tag";
}

const toBlock = (a: {
  startTime: string | null;
  endTime: string | null;
}): Window =>
  a.startTime !== null && a.endTime !== null
    ? { startTime: a.startTime, endTime: a.endTime }
    : { startTime: null, endTime: null };

/** "08:00–10:00, 11:00–12:00", by start. */
const timesLabel = (windows: Window[]) =>
  windows.map(assignmentTimeLabel).sort().join(", ");

const sameWindows = (a: Window[], b: Window[]) =>
  timesLabel(a) === timesLabel(b);

/** The form in the child's calendar: the admin picks the Schulbegleiter. */
export function AssignmentForm({
  childId,
  isoDate,
  dayAssignments,
  weeklyAssignments,
  schoolAssistantOptions,
  editing,
  onSaved,
  onCancel,
}: {
  childId: string;
  /** The day's date, YYYY-MM-DD. */
  isoDate: string;
  /** Every Zuweisung window of the child on this date. */
  dayAssignments: SerializedAssignment[];
  /** The same without changes of this day (`weeklyAssignmentsOn`). */
  weeklyAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** The window to change; none = add one. */
  editing?: SerializedAssignment;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [profileId, setProfileId] = useState(editing?.profileId ?? "");
  return (
    <AssignmentEditor
      title={editing ? `Zuweisung ${editing.userName}` : "Neue Zuweisung"}
      childId={childId}
      profileId={profileId}
      missing="Bitte Schulbegleiter wählen."
      picker={
        editing ? null : (
          <SchoolAssistantCombobox
            options={schoolAssistantOptions}
            value={profileId || null}
            onChange={(id) => setProfileId(id ?? "")}
            placeholder="Schulbegleiter…"
          />
        )
      }
      isoDate={isoDate}
      others={dayAssignments
        .filter((a) => a.profileId === profileId && a.id !== editing?.id)
        .map(toBlock)}
      weekly={weeklyAssignments
        .filter((a) => a.profileId === profileId)
        .map(toBlock)}
      editing={editing ? toBlock(editing) : undefined}
      changedDay={editing?.source === "day"}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

/**
 * The form itself, shared by the child's calendar and the Schulbegleiter's
 * (school-assistant-assignment-form.tsx): time, scope, saving, removing.
 */
export function AssignmentEditor({
  title,
  childId,
  profileId,
  missing,
  picker,
  notice,
  isoDate,
  others,
  weekly,
  editing,
  suggested,
  changedDay,
  onSaved,
  onCancel,
}: {
  title: string;
  /** Empty until picked, like `profileId`; `missing` then says what to do. */
  childId: string;
  profileId: string;
  missing: string;
  picker?: ReactNode;
  /** A hint about their windows with the child as they are entered. */
  notice?: (windows: Window[], scope: Scope) => ReactNode;
  /** The day's date, YYYY-MM-DD. */
  isoDate: string;
  /** The Schulbegleiter's other windows with the child on the date. */
  others: Window[];
  /** All their weekly windows with the child on the date's weekday. */
  weekly: Window[];
  /** The window to change; none = add one. */
  editing?: Window;
  /** The times offered when "Ganzer Tag" is turned off. */
  suggested?: Span;
  /** Their Zuweisung of the date was changed for this day only. */
  changedDay: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const time = useTimeWindow(
    editing?.startTime && editing.endTime
      ? { start: editing.startTime, end: editing.endTime }
      : null,
    suggested,
  );
  const [scope, setScope] = useState<Scope>("day");
  const [laterVersions, setLaterVersions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What stays next to the window entered here. From a date on, that is the
  // weekly Zuweisung without the time this window stands for.
  const keptWeekly = editing
    ? weekly.filter((w) => !windowsOverlap(toWindow(w), toWindow(editing)))
    : weekly;
  const kept = scope === "day" ? others : keptWeekly;
  const windows = [...kept, time.value];
  const differs = !sameWindows(others, keptWeekly);

  const past = isoDate < todayIsoBerlin();
  const weekday = WEEKDAYS_LONG[weekdayOfIso(isoDate)];
  const dateLabel = formatDate(parseIsoDate(isoDate));

  // Versions starting on or after the date are replaced — say so up front.
  useEffect(() => {
    if (scope !== "from" || !profileId || !childId) return;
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

  async function save(
    blocks: AssignmentChangeInput["blocks"],
    message: string,
  ) {
    if (!profileId || !childId) {
      setError(missing);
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
    setBusy(true);
    setError(null);
    try {
      const saved = await savePlanChange((confirmed) =>
        runAction(
          resetAssignmentDayAction(childId, profileId, isoDate, confirmed),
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
      <div className="text-xs font-medium">{title}</div>

      {picker}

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
          label="Ab diesem Datum"
          hint={`Jeden ${weekday} ab ${dateLabel}`}
        />
      </fieldset>
      {scope === "from" && past ? (
        <p className="text-xs text-muted-foreground">{PAST_START_HINT}</p>
      ) : null}
      {scope === "from" && laterVersions.length > 0 ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200">
          Ersetzt die bereits geplante Zuweisung ab{" "}
          {laterVersions.map((d) => formatDate(parseIsoDate(d))).join(", ")}.
        </p>
      ) : null}

      {scope === "from" && differs ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200">
          Dieser Tag weicht von der wöchentlichen Zuweisung ab. Mit „
          {editing ? "Speichern" : "Anlegen"}“ gilt jeden {weekday}:{" "}
          {timesLabel(windows)}.
        </p>
      ) : null}

      {notice?.(windows, scope)}

      {error ? <div className="text-xs text-destructive">{error}</div> : null}

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        {changedDay ? (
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
        {editing ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => save(kept, "Zuweisung entfernt.")}
            disabled={busy}
          >
            Entfernen
          </Button>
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
          onClick={() => save(windows, "Zuweisung gespeichert.")}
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
  label,
  hint,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-sm px-1 py-1 hover:bg-accent">
      <input
        type="radio"
        name={name}
        checked={checked}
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
