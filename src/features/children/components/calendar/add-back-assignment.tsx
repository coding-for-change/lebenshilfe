"use client";

import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/use-confirm";
import { parseIsoDate } from "@/lib/dates";
import { addBackToDay, type TimeWindow } from "@/lib/assignments";
import type { Span } from "@/lib/calendar-fill";
import { runAction } from "@/lib/run-action";
import { weekdayOfIso } from "@/lib/schedule";
import { formatDate } from "@/lib/utils";
import {
  changeAssignmentAction,
  getPlanningChildrenAction,
  resetAssignmentDayAction,
} from "../../actions";
import { savePlanChange } from "../../emptied-vertretungen";
import type { PlanningChild } from "../../serialize";

// "Wieder hinzufügen" of a ghost of the weekly Zuweisung (decided
// 2026-12-24): only the ghost's time comes back. The Schulbegleiter's other
// windows of the day stay as they are; when the day then has the weekly
// Zuweisung's time again, its own change goes (`addBackToDay`). The panel
// says what is saved before anything is, so a stray click changes nothing.

const windowsText = (windows: TimeWindow[]) =>
  windows
    .map((w) =>
      w.start === null || w.end === null ? "Ganzer Tag" : `${w.start}–${w.end}`,
    )
    .join(", ");

const toBlock = (w: TimeWindow) =>
  w.start !== null && w.end !== null
    ? { startTime: w.start, endTime: w.end }
    : { startTime: null, endTime: null };

/**
 * The panel of a Zuweisung ghost: what the weekly plan gives, what the day
 * will have, and "Wieder hinzufügen". Saved at scope "day" like any change
 * of the day, so the server checks it the same way (a time outside the
 * day's Stundenplan is refused with a message, never cut), and asks first
 * when it leaves a Vertretung with nothing to cover.
 */
export function AddBackAssignmentPanel({
  childId,
  profileId,
  isoDate,
  name,
  childName,
  time,
  day,
  weekly,
  lessons,
  onDone,
}: {
  childId: string;
  profileId: string;
  isoDate: string;
  /** The Schulbegleiter. */
  name: string;
  /** The child, where the panel does not say it already. */
  childName?: string;
  /** The ghost's time. */
  time: Span;
  /** Their windows with the child on the date, and the weekly ones. */
  day: TimeWindow[];
  weekly: TimeWindow[];
  /** The child's Stundenplan of the date; null = none. */
  lessons: Span[] | null;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { ask, dialog: confirmDialog } = useConfirm();
  const result = addBackToDay(
    day,
    weekly,
    time,
    lessons ? { blocks: lessons } : null,
  );
  const dateLabel = formatDate(parseIsoDate(isoDate));

  async function addBack() {
    setBusy(true);
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          result === null
            ? runAction(
                resetAssignmentDayAction(
                  childId,
                  profileId,
                  isoDate,
                  confirmed,
                ),
              )
            : runAction(
                changeAssignmentAction({
                  confirmed,
                  childId,
                  profileId,
                  date: isoDate,
                  scope: "day",
                  blocks: result.map(toBlock),
                }),
              ),
        ask,
      );
      if (!saved) return;
      if (result === null) {
        toast.success("Wöchentliche Zuweisung gilt wieder.", {
          description: `Für ${dateLabel}.`,
        });
      } else {
        toast.success("Zeit wieder hinzugefügt.", {
          description: `Nur am ${dateLabel}: ${windowsText(result)}.`,
        });
      }
      onDone();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      {confirmDialog}
      <p className="text-xs">
        Laut Wochenplan ist <strong>{name}</strong> von {time.start} bis{" "}
        {time.end} Uhr{childName ? ` bei ${childName}` : ""} da. Die Zuweisung
        wurde für diesen Tag geändert.
      </p>
      <p className="text-xs text-muted-foreground">
        {result === null
          ? `Mit „Wieder hinzufügen“ gilt an diesem Tag wieder die wöchentliche Zuweisung (${windowsText(weekly)}).`
          : `Mit „Wieder hinzufügen“ kommt nur ${time.start}–${time.end} dazu; an diesem Tag dann: ${windowsText(result)}.`}
      </p>
      <Button
        type="button"
        size="sm"
        className="self-start"
        aria-label={`Zuweisung ${name} wieder hinzufügen`}
        disabled={busy}
        onClick={addBack}
      >
        <Undo2 />
        Wieder hinzufügen
      </Button>
    </div>
  );
}

/**
 * The same panel in the Schulbegleiter's calendar, which loads the child's
 * plan of the date first (the windows, the weekly ones and the lessons, as
 * "Zuweisung bearbeiten" there does).
 */
export function SchoolAssistantGhostPanel({
  profileId,
  name,
  childId,
  isoDate,
  time,
  onDone,
}: {
  profileId: string;
  /** The Schulbegleiter. */
  name: string;
  childId: string;
  isoDate: string;
  time: Span;
  onDone: () => void;
}) {
  const [loaded, setLoaded] = useState<{
    child: PlanningChild | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    runAction(getPlanningChildrenAction(profileId, isoDate))
      .then((data) => {
        if (cancelled) return;
        setLoaded({
          child: data.children.find((c) => c.id === childId) ?? null,
          error: null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setLoaded({
          child: null,
          error: err instanceof Error ? err.message : "Laden fehlgeschlagen.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, childId, isoDate]);

  if (!loaded) return <p className="text-xs text-muted-foreground">Lädt…</p>;
  if (loaded.error) {
    return <p className="text-xs text-destructive">{loaded.error}</p>;
  }
  const child = loaded.child;
  if (!child) {
    return (
      <p className="text-xs text-muted-foreground">
        Das wurde inzwischen geändert. Bitte die Ansicht neu laden.
      </p>
    );
  }
  return (
    <AddBackAssignmentPanel
      childId={childId}
      profileId={profileId}
      isoDate={isoDate}
      name={name}
      childName={child.name}
      time={time}
      day={child.day.windows}
      weekly={child.week[weekdayOfIso(isoDate)].windows}
      lessons={child.hasSchedule ? child.day.lessons : null}
      onDone={onDone}
    />
  );
}
