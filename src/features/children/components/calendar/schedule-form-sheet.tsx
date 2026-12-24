"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MobileSheet } from "@/components/mobile-sheet";
import { useConfirm } from "@/components/use-confirm";
import { runAction } from "@/lib/run-action";
import type { DayBlock } from "@/lib/schedule";
import { savePlanChange } from "../../emptied-vertretungen";
import { setDayScheduleAction } from "../../actions";
import { TimeRangeFields } from "./event-form-shell";

/**
 * A block of one date's Stundenplan in a form: its times, "Löschen", or a
 * new block. Only that date changes. The phone's "+ Block" and both
 * calendars' "Stundenplan bearbeiten" (also the keyboard's way to move a
 * block, decided by the developer 2026-12-24) open it.
 */
export function ScheduleFormSheet({
  open,
  onOpenChange,
  childId,
  date,
  dayBlocks,
  dayLabel,
  schedule,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  /** Only this date's Stundenplan changes. */
  date: string;
  dayBlocks: DayBlock[];
  dayLabel: string;
  schedule: DayBlock | null;
  onChanged: () => void;
}) {
  const isEdit = schedule != null;
  const [start, setStart] = useState(schedule?.startTime ?? "08:00");
  const [end, setEnd] = useState(schedule?.endTime ?? "13:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();

  async function handleSave() {
    setError(null);
    setBusy(true);
    try {
      const blocks = schedule
        ? dayBlocks.map((b) =>
            b.id === schedule.id ? { ...b, startTime: start, endTime: end } : b,
          )
        : [...dayBlocks, { id: "new", startTime: start, endTime: end }];
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            setDayScheduleAction({
              confirmed,
              childId,
              date,
              blocks: blocks.map(({ startTime, endTime }) => ({
                startTime,
                endTime,
              })),
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success(schedule ? "Block geändert." : "Block hinzugefügt.", {
        description: "Nur für diesen Tag – andere Tage bleiben unverändert.",
      });
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!schedule) return;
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
              blocks: dayBlocks
                .filter((b) => b.id !== schedule.id)
                .map(({ startTime, endTime }) => ({ startTime, endTime })),
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success("Block für diesen Tag entfernt.");
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Löschen fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? "Block bearbeiten" : "Block hinzufügen"}
      description={dayLabel}
      footer={
        <>
          {isEdit ? (
            <Button
              type="button"
              variant="destructive"
              onClick={handleDelete}
              disabled={busy}
              className="mr-auto"
            >
              <Trash2 /> Löschen
            </Button>
          ) : null}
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
            {busy ? "Speichert…" : isEdit ? "Speichern" : "Anlegen"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {confirmDialog}
        <TimeRangeFields
          start={start}
          end={end}
          onStartChange={setStart}
          onEndChange={setEnd}
        />
        <p className="text-xs text-muted-foreground">
          Gilt nur für diesen Tag. Den Stundenplan für alle Wochen ändern Sie
          unter „Wochenstundenplan bearbeiten“.
        </p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </MobileSheet>
  );
}
