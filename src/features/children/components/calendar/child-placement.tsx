"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { BlockSection, Unplaced } from "../../child-day";
import type { SerializedAssignment } from "../../serialize";
import { AssignmentForm, type FormLessons } from "./assignment-form";
import {
  bannerText,
  isPlacingTarget,
  PLACING_INSTRUCTION_ID,
  PlacementBanner,
  type Placing,
} from "./placing";
import type { SchoolAssistantOption } from "./school-assistant-combobox";

/**
 * Whether a day offers nothing to tap while placing: no section of its
 * blocks, and for a Vertretung no chip of someone assigned without a place
 * in a block either.
 */
export function nothingToTap(
  placing: Pick<Placing, "kind" | "person">,
  sections: BlockSection[],
  unplaced: Unplaced,
): boolean {
  if (sections.some((s) => isPlacingTarget(s, placing))) return false;
  if (placing.kind === "assignment") return true;
  return !unplaced.assignments.some((a) => a.profileId !== placing.person.id);
}

/**
 * The banner of the child calendar while placing. On a day with nothing to
 * tap, a Zuweisung offers "Zeit eingeben" (decided 2026-12-24): the times
 * and the question about the Stundenplan, as in the card.
 */
export function ChildPlacementBanner({
  placing,
  sections,
  unplaced,
  childId,
  childName,
  lessons,
  assignments,
  weeklyAssignments,
  schoolAssistantOptions,
  childSick,
  onChanged,
}: {
  placing: Placing;
  /** The sections of the placing day's blocks. */
  sections: BlockSection[];
  unplaced: Unplaced;
  childId: string;
  childName: string;
  lessons: FormLessons;
  assignments: SerializedAssignment[];
  weeklyAssignments: SerializedAssignment[];
  schoolAssistantOptions: SchoolAssistantOption[];
  childSick: boolean;
  onChanged: () => void;
}) {
  const [typing, setTyping] = useState(false);
  const nothing = nothingToTap(placing, sections, unplaced);
  const { text, hint } = bannerText(placing.kind, placing.person.name, nothing);
  const canType = placing.kind === "assignment" && nothing;
  return (
    <div className="flex flex-col gap-2">
      <PlacementBanner
        text={text}
        hint={hint}
        onCancel={placing.onDone}
        action={
          canType && !typing ? (
            <Button
              type="button"
              size="sm"
              data-banner-action
              aria-describedby={PLACING_INSTRUCTION_ID}
              onClick={() => setTyping(true)}
            >
              Zeit eingeben
            </Button>
          ) : null
        }
      />
      {canType && typing ? (
        <div className="max-w-sm rounded-md border bg-card p-3 shadow-sm">
          <AssignmentForm
            childId={childId}
            childName={childName}
            lessons={lessons}
            isoDate={placing.date}
            dayAssignments={assignments}
            weeklyAssignments={weeklyAssignments}
            schoolAssistantOptions={schoolAssistantOptions}
            person={placing.person}
            childSick={childSick}
            onSaved={() => {
              placing.onDone();
              onChanged();
            }}
            onCancel={() => setTyping(false)}
          />
        </div>
      ) : null}
    </div>
  );
}
