"use client";

import { useEffect, useState } from "react";
import { toWindow } from "@/lib/assignments";
import { overlaps, type Span } from "@/lib/calendar-fill";
import { runAction } from "@/lib/run-action";
import { weekdayOfIso } from "@/lib/schedule";
import { getPlanningChildrenAction } from "../../actions";
import type { PlanningChild } from "../../serialize";
import { AssignmentEditor } from "./assignment-form";
import { DoubleBookingHint } from "./double-booking-hint";
import { SchoolAssistantCombobox } from "./school-assistant-combobox";

type Window = PlanningChild["day"]["windows"][number];

const toBlock = ({ start, end }: Window) =>
  start !== null && end !== null
    ? { startTime: start, endTime: end }
    : { startTime: null, endTime: null };

/** The window a time shown in the calendar comes from. */
const windowAt = (windows: Window[], shown: Span) =>
  windows.find(
    (w) =>
      w.start === null ||
      w.end === null ||
      overlaps({ start: w.start, end: w.end }, shown),
  );

/**
 * A Zuweisung in the Schulbegleiter's own calendar: the admin picks the
 * child, or changes the one shown at `editing`. Only children with lessons
 * that day are offered; what is saved is the same Zuweisung as in the
 * child's calendar.
 */
export function SchoolAssistantAssignmentForm({
  profileId,
  isoDate,
  editing,
  onSaved,
  onCancel,
}: {
  profileId: string;
  /** YYYY-MM-DD */
  isoDate: string;
  editing?: { childId: string; time: Span };
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [children, setChildren] = useState<PlanningChild[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [childId, setChildId] = useState(editing?.childId ?? "");

  useEffect(() => {
    let cancelled = false;
    runAction(getPlanningChildrenAction(profileId, isoDate))
      .then((loaded) => {
        if (!cancelled) setChildren(loaded.children);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Laden fehlgeschlagen.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, isoDate]);

  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!children) {
    return <p className="text-xs text-muted-foreground">Lädt…</p>;
  }

  const child = children.find((c) => c.id === childId);
  const edited =
    editing && child ? windowAt(child.day.windows, editing.time) : undefined;
  if (editing && !edited) {
    return (
      <p className="text-xs text-muted-foreground">
        Diese Zuweisung wurde inzwischen geändert. Bitte die Ansicht neu laden.
      </p>
    );
  }
  const others = (child?.day.windows ?? []).filter((w) => w !== edited);
  const weekday = weekdayOfIso(isoDate);
  const lessons = child?.day.lessons ?? [];

  return (
    <AssignmentEditor
      // Another child: its own time and hints.
      key={childId}
      title={edited ? `Zuweisung bei ${child!.name}` : "Neue Zuweisung"}
      childId={childId}
      profileId={profileId}
      missing="Bitte ein Kind wählen."
      picker={
        <>
          {edited ? null : (
            <SchoolAssistantCombobox
              options={children.filter(
                (c) => c.day.lessons.length > 0 && !c.day.holiday,
              )}
              value={childId || null}
              onChange={(id) => setChildId(id ?? "")}
              placeholder="Kind…"
              emptyText="Kein Kind mit Stundenplan an diesem Tag."
            />
          )}
          {child ? (
            <p className="text-[11px] text-muted-foreground tabular-nums">
              Stundenplan:{" "}
              {child.day.lessons.map((l) => `${l.start}–${l.end}`).join(", ") ||
                "kein Unterricht"}
            </p>
          ) : null}
          {!edited && child?.day.changed ? (
            <p className="text-[11px] text-muted-foreground">
              Für diesen Tag wurde die wöchentliche Zuweisung geändert.
            </p>
          ) : null}
        </>
      }
      notice={(windows, scope) => {
        if (!child) return null;
        // What the plan will say: this child with the time entered here.
        const planned = children.map((c) => {
          const day = scope === "day" ? c.day : c.week[weekday];
          return {
            id: c.id,
            name: c.name,
            lessons: day.lessons,
            windows: c.id === childId ? windows.map(toWindow) : day.windows,
          };
        });
        return <DoubleBookingHint planned={planned} />;
      }}
      isoDate={isoDate}
      others={others.map(toBlock)}
      weekly={(child?.week[weekday].windows ?? []).map(toBlock)}
      editing={edited ? toBlock(edited) : undefined}
      suggested={
        lessons.length > 0
          ? { start: lessons[0].start, end: lessons[lessons.length - 1].end }
          : undefined
      }
      changedDay={child?.day.changed ?? false}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}
