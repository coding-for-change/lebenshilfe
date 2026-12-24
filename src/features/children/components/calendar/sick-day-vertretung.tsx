"use client";

import { VertretungForm } from "./day-quick-add";
import type { SchoolAssistantOption } from "./school-assistant-combobox";
import { useChildDay } from "./school-assistant-placing";
import { assignedOnDay, VertretungCreateCard } from "./vertretung-card";

/**
 * The calendar's Vertretung cards where a sick day is listed (Handlungsbedarf,
 * decided by the developer 2026-12-24). It loads the child's date first
 * (getChildDayAction), then shows:
 * - without `vertretungId`, "Vertretung eintragen" for `replacedProfileId`:
 *   "Wer fällt aus?" as one line with their time still open, "Wer springt
 *   ein?" in the calendar's order, and "Die ganze Zeit von …" or Von/Bis;
 * - with it, that Vertretung's form, to name someone else.
 */
export function SickDayVertretung({
  childId,
  date,
  replacedProfileId,
  vertretungId,
  schoolAssistantOptions,
  onDone,
  onCancel,
}: {
  childId: string;
  date: string;
  /** Who is out. */
  replacedProfileId: string;
  /** The Vertretung to change; without it a new one. */
  vertretungId?: string;
  schoolAssistantOptions: SchoolAssistantOption[];
  /** Saved or deleted. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const loaded = useChildDay(childId, date);
  if (loaded === null) {
    return <p className="text-xs text-muted-foreground">Lädt…</p>;
  }
  const { day } = loaded;
  if (!day) {
    return <p className="text-xs text-destructive">{loaded.error}</p>;
  }
  const people = assignedOnDay({
    hasPlan: day.hasPlan,
    blocks: day.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
    assignments: day.assignments,
    vertretungen: day.vertretungen,
    sickUserIds: new Set(day.sickUserIds),
  });
  if (vertretungId !== undefined) {
    const vertretung = day.vertretungen.find((v) => v.id === vertretungId);
    if (!vertretung) {
      return (
        <p className="text-xs text-muted-foreground">
          Diese Vertretung gibt es nicht mehr. Bitte die Seite neu laden.
        </p>
      );
    }
    return (
      <VertretungForm
        childId={childId}
        vertretung={vertretung}
        replaced={people.find(
          (p) => p.profileId === vertretung.replacedProfileId,
        )}
        empty={false}
        schoolAssistantOptions={schoolAssistantOptions}
        entries={[]}
        onDone={onDone}
        onChanged={onDone}
      />
    );
  }
  return (
    <VertretungCreateCard
      childId={childId}
      isoDate={date}
      people={people}
      replacedId={replacedProfileId}
      substitute={null}
      initial={null}
      schoolAssistantOptions={schoolAssistantOptions}
      onSaved={onDone}
      onCancel={onCancel}
    />
  );
}
