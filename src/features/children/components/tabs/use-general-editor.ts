"use client";
import { runAction } from "@/lib/run-action";

import { toast } from "sonner";
import { useDetailEditor } from "@/components/use-detail-editor";
import { updateChildAction } from "../../actions";
import {
  approvedHoursError,
  parseApprovedHours,
  type ApprovedHoursField,
  type UpdateChildInput,
} from "../../schemas";
import type { SerializedChild } from "../../serialize";

export type GeneralFormState = {
  firstName: string;
  lastName: string;
  schoolId: string | null;
  leosOne: boolean;
  schweigepflichtsentbindung: boolean;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
  ausflugSchullandheim: boolean;
  bescheid: string;
  sbIb: string;
  approvedDirectHours: string;
  approvedIndirectHours: string;
  bemerkung: string;
  kostentraegerId: string | null;
};

function fromChild(c: SerializedChild): GeneralFormState {
  return {
    firstName: c.firstName,
    lastName: c.lastName,
    schoolId: c.school?.id ?? null,
    leosOne: c.leosOne,
    schweigepflichtsentbindung: c.schweigepflichtsentbindung,
    vorviertelstunde: c.vorviertelstunde,
    nachviertelstunde: c.nachviertelstunde,
    ausflugSchullandheim: c.ausflugSchullandheim,
    bescheid: c.bescheid ?? "",
    sbIb: c.sbIb ?? "",
    approvedDirectHours:
      c.approvedDirectHours == null ? "" : String(c.approvedDirectHours),
    approvedIndirectHours:
      c.approvedIndirectHours == null ? "" : String(c.approvedIndirectHours),
    bemerkung: c.bemerkung ?? "",
    kostentraegerId: c.costBearer?.id ?? null,
  };
}

const HOURS_FIELDS: ApprovedHoursField[] = [
  "approvedDirectHours",
  "approvedIndirectHours",
];

/**
 * Why the approved hours as typed can't be saved, the first message of the
 * two fields, or undefined (#577). Only a field the admin changed counts:
 * hours stored before the rule (6,25) stay, also when typed again as "6,25",
 * and the other fields can still be saved.
 */
function hoursError(base: GeneralFormState, next: GeneralFormState) {
  for (const field of HOURS_FIELDS) {
    const hours = parseApprovedHours(next[field]);
    if (hours !== undefined && hours === parseApprovedHours(base[field])) {
      continue;
    }
    const error = approvedHoursError(field, next[field]);
    if (error !== undefined) return error;
  }
  return undefined;
}

function diff(
  base: GeneralFormState,
  next: GeneralFormState,
): UpdateChildInput | null {
  const patch: UpdateChildInput = {};
  if (next.firstName !== base.firstName) patch.firstName = next.firstName;
  if (next.lastName !== base.lastName) patch.lastName = next.lastName;
  if (next.leosOne !== base.leosOne) patch.leosOne = next.leosOne;
  if (next.schweigepflichtsentbindung !== base.schweigepflichtsentbindung) {
    patch.schweigepflichtsentbindung = next.schweigepflichtsentbindung;
  }
  if (next.vorviertelstunde !== base.vorviertelstunde) {
    patch.vorviertelstunde = next.vorviertelstunde;
  }
  if (next.nachviertelstunde !== base.nachviertelstunde) {
    patch.nachviertelstunde = next.nachviertelstunde;
  }
  if (next.ausflugSchullandheim !== base.ausflugSchullandheim) {
    patch.ausflugSchullandheim = next.ausflugSchullandheim;
  }
  if ((next.bescheid || null) !== (base.bescheid || null)) {
    patch.bescheid = next.bescheid || null;
  }
  if ((next.sbIb || null) !== (base.sbIb || null)) {
    patch.sbIb = next.sbIb || null;
  }
  for (const field of HOURS_FIELDS) {
    // Hours the form can't read are never sent; hoursErrors() refuses them.
    const hours = parseApprovedHours(next[field]);
    if (hours !== undefined && hours !== parseApprovedHours(base[field])) {
      patch[field] = hours;
    }
  }
  if ((next.bemerkung || null) !== (base.bemerkung || null)) {
    patch.bemerkung = next.bemerkung || null;
  }
  if (next.kostentraegerId !== base.kostentraegerId) {
    patch.kostentraegerId = next.kostentraegerId;
  }
  if (next.schoolId !== base.schoolId) {
    patch.schoolId = next.schoolId;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * The editor of the child's "Allgemeines" tab. Its save refuses approved
 * hours it can't read (#577), whichever way it is called: the tab's
 * "Speichern" and the "Speichern" of the dialog that asks before an edited
 * sheet closes. The fields are text fields, so nothing is hidden from it.
 */
export function useGeneralEditor(child: SerializedChild | null) {
  const editor = useDetailEditor({
    entity: child,
    entityKey: child?.id,
    toForm: fromChild,
    diff,
    persist: async (patch) => {
      if (!child) return;
      await runAction(updateChildAction(child.id, patch));
    },
  });
  const error =
    editor.form && child
      ? hoursError(fromChild(child), editor.form)
      : undefined;

  return {
    ...editor,
    // Hours the form can't save still count as a change: "Speichern" stays
    // enabled and says what is wrong, and closing the sheet asks first.
    dirty: editor.dirty || error !== undefined,
    async save(): Promise<boolean> {
      if (error !== undefined) {
        toast.error(error);
        return false;
      }
      return editor.save();
    },
  };
}
