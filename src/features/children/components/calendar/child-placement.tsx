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
import { NEEDS_STUNDENPLAN, noStundenplanOnDay } from "../../schemas";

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
 * The banner of the child calendar while placing. On a day without a
 * Stundenplan block a Zuweisung has nothing to attach to: the banner says
 * so and offers to add a block for the day or the weekly Stundenplan
 * (decided by the developer 2026-12-24); the placing goes on, so the new
 * block can be tapped. On a day with blocks but nothing to tap, a Zuweisung
 * offers "Zeit eingeben" (decided 2026-12-24): the times and the question
 * about the Stundenplan, as in the card.
 */
export function ChildPlacementBanner({
  placing,
  sections,
  unplaced,
  noStundenplan,
  childId,
  childName,
  lessons,
  assignments,
  weeklyAssignments,
  schoolAssistantOptions,
  childSick,
  onAddDaySchedule,
  onOpenWeeklyPlan,
  onChanged,
}: {
  placing: Placing;
  /** The sections of the placing day's blocks. */
  sections: BlockSection[];
  unplaced: Unplaced;
  /** The placing day has no Stundenplan block. */
  noStundenplan: boolean;
  /** "Stundenplan für diesen Tag anlegen": a block of that date only. */
  onAddDaySchedule: () => void;
  /** "Wochenstundenplan". */
  onOpenWeeklyPlan: () => void;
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
  const needsStundenplan = placing.kind === "assignment" && noStundenplan;
  const { text, hint } = needsStundenplan
    ? {
        text: `Zuweisung für ${placing.person.name}: ${noStundenplanOnDay(childName)}`,
        hint: NEEDS_STUNDENPLAN,
      }
    : bannerText(placing.kind, placing.person.name, nothing);
  const canType = placing.kind === "assignment" && nothing && !noStundenplan;
  return (
    <div className="flex flex-col gap-2">
      <PlacementBanner
        text={text}
        hint={hint}
        onCancel={placing.onDone}
        action={
          needsStundenplan ? (
            <>
              <Button
                type="button"
                size="sm"
                data-banner-action
                aria-describedby={PLACING_INSTRUCTION_ID}
                onClick={onAddDaySchedule}
              >
                Stundenplan für diesen Tag anlegen
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-describedby={PLACING_INSTRUCTION_ID}
                onClick={onOpenWeeklyPlan}
              >
                Wochenstundenplan
              </Button>
            </>
          ) : canType && !typing ? (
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
