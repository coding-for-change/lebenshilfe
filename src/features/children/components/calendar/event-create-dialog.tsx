"use client";

import { DAY_LABELS_DE, hoursToTime } from "@/components/calendar/week-utils";
import { EventFormSchedule } from "./event-form-schedule";

type Props = {
  childId: string;
  weekday: number;
  startHour: number;
  endHour: number;
  /** The date the block is added to, and its current Stundenplan blocks. */
  scheduleDate: string;
  scheduleDayBlocks: { startTime: string; endTime: string }[];
  onSaved: () => void;
  onCancel: () => void;
};

// The form of a new Stundenplan block, which dragging in an empty part of a
// day column of the week calendar opens.
// Inline form rendered inside a Popover. State is initialised from the drag
// selection on first mount; the parent remounts (via a fresh `key`) when a
// new drag completes, so we don't need internal reset logic.
export function EventCreateForm({
  childId,
  weekday,
  startHour,
  endHour,
  scheduleDate,
  scheduleDayBlocks,
  onSaved,
  onCancel,
}: Props) {
  const subtitle = `${DAY_LABELS_DE[weekday]} · ${hoursToTime(startHour)} – ${hoursToTime(endHour)}`;

  return (
    <EventFormSchedule
      childId={childId}
      date={scheduleDate}
      dayBlocks={scheduleDayBlocks}
      startHour={startHour}
      endHour={endHour}
      subtitle={subtitle}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}
