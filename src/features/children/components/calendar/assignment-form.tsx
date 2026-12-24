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
import {
  ANSWER_MISSING,
  NOTHING_KEPT,
  ScheduleExtensionQuestion,
  scheduleExtension,
  useExtendAnswer,
  useLaterScheduleVersions,
} from "./schedule-extension";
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

/**
 * The child's Stundenplan as the form checks a Zuweisung against it: the
 * date's own (`day`) and the weekly one of the date's weekday in effect then
 * (`weekly`); null = no Stundenplan at all.
 */
export type FormLessons = { day: Span[] | null; weekly: Span[] | null };

/** The form in the child's calendar: the admin picks the Schulbegleiter. */
export function AssignmentForm({
  childId,
  childName,
  isoDate,
  lessons,
  dayAssignments,
  weeklyAssignments,
  schoolAssistantOptions,
  editing,
  initial,
  onSaved,
  onCancel,
}: {
  childId: string;
  childName: string;
  /** The day's date, YYYY-MM-DD. */
  isoDate: string;
  lessons: FormLessons;
  /** Every Zuweisung window of the child on this date. */
  dayAssignments: SerializedAssignment[];
  /** The same without changes of this day (`weeklyAssignmentsOn`). */
  weeklyAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** The window to change; none = add one. */
  editing?: SerializedAssignment;
  /** The times a new one starts with, e.g. those of a gap. */
  initial?: Span;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [profileId, setProfileId] = useState(editing?.profileId ?? "");
  return (
    <AssignmentEditor
      title={
        editing
          ? `Zuweisung bearbeiten · ${editing.userName}`
          : "Neue Zuweisung"
      }
      childId={childId}
      childName={childName}
      lessons={lessons}
      initial={initial}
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
  childName,
  lessons,
  profileId,
  missing,
  picker,
  notice,
  isoDate,
  others,
  weekly,
  editing,
  initial,
  suggested,
  changedDay,
  onSaved,
  onCancel,
}: {
  title: string;
  /** Empty until picked, like `profileId`; `missing` then says what to do. */
  childId: string;
  /** The child, as the question about its Stundenplan names it. */
  childName: string;
  /** The child's Stundenplan to check against (see FormLessons). */
  lessons: FormLessons;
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
  /** The times a new one starts with; none = "Ganzer Tag". */
  initial?: Span;
  /** The times offered when "Ganzer Tag" is turned off. */
  suggested?: Span;
  /** Their Zuweisung of the date was changed for this day only. */
  changedDay: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const time = useTimeWindow(
    editing
      ? editing.startTime && editing.endTime
        ? { start: editing.startTime, end: editing.endTime }
        : null
      : (initial ?? null),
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

  // Time beyond the Stundenplan: ask whether it changes too (same scope).
  const reference = scope === "day" ? lessons.day : lessons.weekly;
  const extension = childId
    ? scheduleExtension(windows.map(toWindow), reference)
    : null;
  const [answer, setAnswer] = useExtendAnswer(extension, scope);
  const laterSchedules = useLaterScheduleVersions(
    childId,
    weekdayOfIso(isoDate),
    isoDate,
    scope === "from" && answer === "extend",
  );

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

  /** Saves the windows entered, as the answer about the Stundenplan says. */
  function saveWindows() {
    if (!extension) return save(windows, "Zuweisung gespeichert.");
    if (!answer) {
      setError(ANSWER_MISSING);
      return;
    }
    if (answer === "extend") {
      return save(windows, "Zuweisung gespeichert.", true);
    }
    if (extension.kept.length === 0) {
      setError(NOTHING_KEPT);
      return;
    }
    return save(
      extension.kept.map((w) =>
        w.start !== null && w.end !== null
          ? { startTime: w.start, endTime: w.end }
          : { startTime: null, endTime: null },
      ),
      "Zuweisung gespeichert.",
    );
  }

  async function save(
    blocks: AssignmentChangeInput["blocks"],
    message: string,
    extendSchedule?: true,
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
            extendSchedule,
          }),
        ),
      );
      if (!saved) return;
      toast.success(message, {
        description: [
          scope === "day"
            ? `Nur am ${dateLabel} – andere Tage bleiben unverändert.`
            : `Jeden ${weekday} ab ${dateLabel}.`,
          saved.scheduleExtended ? "Der Stundenplan wurde mit geändert." : null,
        ]
          .filter(Boolean)
          .join(" "),
      });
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

      {extension && reference ? (
        <ScheduleExtensionQuestion
          childName={childName}
          where={
            scope === "day"
              ? "an diesem Tag"
              : `${weekday}s ab ${dateLabel}`.replace(/^./, (c) =>
                  c.toLowerCase(),
                )
          }
          scopeLabel={scope === "day" ? "für diesen Tag" : "ab diesem Datum"}
          lessons={reference}
          extension={extension}
          answer={answer}
          onAnswer={setAnswer}
          laterVersions={laterSchedules}
        />
      ) : null}

      {notice?.(windows, scope)}

      {error ? <div className="text-xs text-destructive">{error}</div> : null}

      {changedDay ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={reset}
          disabled={busy}
        >
          Wieder den Wochenplan verwenden
        </Button>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 pt-1">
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
          onClick={saveWindows}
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
