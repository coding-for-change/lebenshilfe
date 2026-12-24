"use client";
import { runAction } from "@/lib/run-action";
import { savePlanChange } from "../../emptied-vertretungen";
import { useConfirm } from "@/components/use-confirm";

import { useState } from "react";
import { toast } from "sonner";
import { setDayScheduleAction } from "../../actions";
import { formatDate } from "@/lib/utils";
import { parseIsoDate } from "@/lib/dates";
import { hoursToTime } from "@/components/calendar/week-utils";
import { EventFormShell, TimeRangeFields } from "./event-form-shell";

type Props = {
  childId: string;
  /** The date the block is added to (only this day changes). */
  date: string;
  /** The date's current Stundenplan blocks. */
  dayBlocks: { startTime: string; endTime: string }[];
  startHour: number;
  endHour: number;
  subtitle: string;
  onSaved: () => void;
  onCancel: () => void;
};

export function EventFormSchedule({
  childId,
  date,
  dayBlocks,
  startHour,
  endHour,
  subtitle,
  onSaved,
  onCancel,
}: Props) {
  const [start, setStart] = useState(hoursToTime(startHour));
  const [end, setEnd] = useState(hoursToTime(endHour));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();

  async function handleSubmit() {
    setError(null);
    setBusy(true);
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            setDayScheduleAction({
              confirmed,
              childId,
              date,
              blocks: [
                ...dayBlocks.map(({ startTime, endTime }) => ({
                  startTime,
                  endTime,
                })),
                { startTime: start, endTime: end },
              ],
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success("Block hinzugefügt.", {
        description: `Nur am ${formatDate(parseIsoDate(date))} – andere Tage bleiben unverändert.`,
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

  return (
    <EventFormShell
      title="Block nur für diesen Tag"
      subtitle={subtitle}
      error={error}
      busy={busy}
      onSubmit={handleSubmit}
      onCancel={onCancel}
    >
      {confirmDialog}
      <TimeRangeFields
        start={start}
        end={end}
        onStartChange={setStart}
        onEndChange={setEnd}
      />
    </EventFormShell>
  );
}
