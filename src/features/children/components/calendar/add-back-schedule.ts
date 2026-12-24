"use client";

import { toast } from "sonner";
import { addBackToSchedule } from "@/lib/assignments";
import type { Span } from "@/lib/calendar-fill";
import { parseIsoDate } from "@/lib/dates";
import { runAction } from "@/lib/run-action";
import type { DayBlock } from "@/lib/schedule";
import type { Ask } from "@/components/use-confirm";
import { formatDate } from "@/lib/utils";
import { resetDayScheduleAction, setDayScheduleAction } from "../../actions";
import { savePlanChange } from "../../emptied-vertretungen";

const spansOf = (blocks: DayBlock[]): Span[] =>
  blocks.map((b) => ({ start: b.startTime, end: b.endTime }));

/**
 * "Wieder hinzufügen" of a ghost of the weekly Stundenplan (decided
 * 2026-12-24): only the time the date's own Stundenplan leaves out of that
 * weekly block comes back; the date's other changes stay. Once the date has
 * the weekly Stundenplan's time again, its own Stundenplan goes. Adding time
 * changes nothing that is there, so it saves straight away; the toast says
 * what changed. Desktop and phone share it.
 */
export async function addBackScheduleTime({
  childId,
  date,
  blocks,
  weeklyBlocks,
  missing,
  onChanged,
  ask,
}: {
  childId: string;
  date: string;
  /** The date's own Stundenplan. */
  blocks: DayBlock[];
  /** The weekly Stundenplan of its weekday. */
  weeklyBlocks: DayBlock[];
  /** What the ghost shows missing. */
  missing: Span[];
  onChanged: () => void;
  /** Asks when the change leaves a Vertretung with nothing to cover. */
  ask: Ask;
}) {
  const result = addBackToSchedule(
    spansOf(blocks),
    spansOf(weeklyBlocks),
    missing,
  );
  const dateLabel = formatDate(parseIsoDate(date));
  try {
    const saved = await savePlanChange(
      (confirmed) =>
        result === null
          ? runAction(resetDayScheduleAction(childId, date, confirmed))
          : runAction(
              setDayScheduleAction({
                confirmed,
                childId,
                date,
                blocks: result.map((b) => ({
                  startTime: b.start,
                  endTime: b.end,
                })),
              }),
            ),
      ask,
    );
    if (!saved) return;
    if (result === null) {
      toast.success("Wochenstundenplan gilt wieder.", {
        description: `Für ${dateLabel}.`,
      });
    } else {
      toast.success("Stundenplan-Zeit wieder hinzugefügt.", {
        description: `Nur am ${dateLabel}: ${missing.map((m) => `${m.start}–${m.end}`).join(", ")} – die anderen Änderungen dieses Tages bleiben.`,
      });
    }
    onChanged();
  } catch (err) {
    toast.error(
      err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
    );
  }
}
