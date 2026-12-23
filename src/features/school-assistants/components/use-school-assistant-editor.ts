"use client";
import { runAction } from "@/lib/run-action";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useDetailEditor } from "@/components/use-detail-editor";
import { updateSchoolAssistantAction } from "../actions";
import {
  lacksZvNote,
  parseWeeklyHours,
  weeklyHoursError,
  ZV_NOTE_REQUIRED,
  type UpdateSchoolAssistantInput,
} from "../schemas";
import type { SerializedProfile } from "../serialize";
import type { WizardWorkshopRow, WorkshopOption } from "./wizard-types";

export type DetailFormState = {
  name: string;
  leosOne: boolean;
  outlook: boolean;
  weeklyHours: string;
  zvNeuNachBescheid: boolean;
  zvNeuNote: string;
  introductionDay: string;
  workshops: WizardWorkshopRow[];
};

function fromProfile(
  profile: SerializedProfile,
  workshops: WorkshopOption[],
): DetailFormState {
  const attendanceMap = new Map(
    profile.attendances.map((a) => [a.workshopId, a]),
  );
  return {
    name: profile.name,
    leosOne: profile.leosOne,
    outlook: profile.outlook,
    weeklyHours: profile.weeklyHours == null ? "" : String(profile.weeklyHours),
    zvNeuNachBescheid: profile.zvNeuNachBescheid,
    zvNeuNote: profile.zvNeuNote ?? "",
    introductionDay: profile.introductionDay ?? "",
    workshops: workshops.map((w) => {
      const found = attendanceMap.get(w.id);
      return {
        workshopId: w.id,
        selected: !!found,
        attendedOn: found ? found.attendedOn : "",
      };
    }),
  };
}

/** The messages for fields the form can't save as they are. */
export type DetailFormErrors = {
  weeklyHours?: string;
  zvNeuNote?: string;
};

/**
 * What keeps the form from being saved: hours that are not a number (#436)
 * or have more than two decimals, and "ZV neu nach Bescheid" without a note
 * (#434). The server checks the decimals and the note too; the ZV rule
 * counts only when the switch or the note changed, as on the server.
 */
function validate(base: DetailFormState, next: DetailFormState) {
  const errors: DetailFormErrors = {};
  const hoursError = weeklyHoursError(next.weeklyHours);
  if (hoursError !== undefined) errors.weeklyHours = hoursError;
  const zvChanged =
    next.zvNeuNachBescheid !== base.zvNeuNachBescheid ||
    next.zvNeuNote.trim() !== base.zvNeuNote.trim();
  if (zvChanged && lacksZvNote(next.zvNeuNachBescheid, next.zvNeuNote)) {
    errors.zvNeuNote = ZV_NOTE_REQUIRED;
  }
  return errors;
}

function workshopsEqual(a: WizardWorkshopRow[], b: WizardWorkshopRow[]) {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((row) => [row.workshopId, row]));
  for (const row of b) {
    const other = byId.get(row.workshopId);
    if (!other) return false;
    if (other.selected !== row.selected) return false;
    if (other.attendedOn !== row.attendedOn) return false;
  }
  return true;
}

function diff(
  base: DetailFormState,
  next: DetailFormState,
): UpdateSchoolAssistantInput | null {
  const patch: UpdateSchoolAssistantInput = {};

  if (next.name.trim() !== base.name.trim()) patch.name = next.name.trim();
  if (next.leosOne !== base.leosOne) patch.leosOne = next.leosOne;
  if (next.outlook !== base.outlook) patch.outlook = next.outlook;

  // Hours the form can't read are never sent; validate() refuses them.
  const baseHours = parseWeeklyHours(base.weeklyHours);
  const nextHours = parseWeeklyHours(next.weeklyHours);
  if (nextHours !== undefined && baseHours !== nextHours) {
    patch.weeklyHours = nextHours;
  }

  if (next.zvNeuNachBescheid !== base.zvNeuNachBescheid) {
    patch.zvNeuNachBescheid = next.zvNeuNachBescheid;
  }
  const baseNote = base.zvNeuNote.trim() || null;
  const nextNote = next.zvNeuNote.trim() || null;
  if (baseNote !== nextNote) patch.zvNeuNote = nextNote;

  const baseDay = base.introductionDay || null;
  const nextDay = next.introductionDay || null;
  if (baseDay !== nextDay) patch.introductionDay = nextDay;

  if (!workshopsEqual(base.workshops, next.workshops)) {
    // Unselected or date-less rows represent "not attended" — drop them so
    // we don't emit attendance records for them.
    patch.workshops = next.workshops
      .filter((w) => w.selected && w.attendedOn)
      .map((w) => ({ workshopId: w.workshopId, attendedOn: w.attendedOn }));
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

export function useSchoolAssistantEditor(
  profile: SerializedProfile | null,
  workshops: WorkshopOption[],
) {
  const toForm = useCallback(
    (p: SerializedProfile) => fromProfile(p, workshops),
    [workshops],
  );

  const editor = useDetailEditor({
    entity: profile,
    entityKey: profile?.id,
    toForm,
    diff,
    persist: async (patch) => {
      if (!profile) return;
      await runAction(updateSchoolAssistantAction(profile.id, patch));
    },
  });

  // The fields show their messages once a save was refused, for this profile.
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  const errors =
    editor.form && profile ? validate(toForm(profile), editor.form) : {};
  const firstError = errors.weeklyHours ?? errors.zvNeuNote;

  return {
    ...editor,
    // Text the form can't save still counts as a change: "Speichern" stays
    // enabled and says what is wrong, and closing the sheet asks first.
    dirty: editor.dirty || firstError !== undefined,
    errors: refusedFor !== null && refusedFor === profile?.id ? errors : {},
    async save(): Promise<boolean> {
      if (firstError !== undefined && profile) {
        setRefusedFor(profile.id);
        toast.error(firstError);
        return false;
      }
      return editor.save();
    },
  };
}
