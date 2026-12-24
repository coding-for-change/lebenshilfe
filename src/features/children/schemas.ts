import { z } from "zod";
import type { IsoDate } from "@/lib/dates";
import { entryVersionSchema } from "@/lib/entry-version";
import { isoDateSchema, yearSchema } from "@/lib/iso-date-schema";
import {
  END_NOT_AFTER_START_ERROR,
  endTimeSchema,
  endsAfterStart,
  startTimeSchema,
} from "@/lib/time-schema";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";
import { matchesTypedConfirmation } from "@/lib/typed-confirmation";
import {
  hasAtMostTwoDecimals,
  hoursTextError,
  parseHoursText,
} from "@/lib/hours-input";

const INVALID_TIME_ERROR = "Ungültige Uhrzeit (HH:MM).";
const startTime = startTimeSchema(INVALID_TIME_ERROR);
const endTime = endTimeSchema(INVALID_TIME_ERROR);

const optionalText = (max: number, message = "Eingabe ist zu lang.") =>
  z
    .string()
    .max(max, message)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

/**
 * The server refuses approved hours with more than two decimals, as many as
 * the column holds (Decimal(6,2)): a third was rounded without a word, 6.555
 * saved as 6.56 (#577).
 */
export const HOURS_TOO_PRECISE =
  "Stunden dürfen höchstens zwei Nachkommastellen haben.";

const optionalHours = () =>
  z
    .number()
    .min(0, "Stunden dürfen nicht negativ sein.")
    .max(9999, "Stundenzahl ist zu groß.")
    .refine(hasAtMostTwoDecimals, HOURS_TOO_PRECISE)
    .nullable()
    .optional();

export const SchoolSchema = z
  .object({
    placeId: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    address: z.string().nullable().optional(),
    lat: z.number().nullable().optional(),
    lng: z.number().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    const anySet = !!(
      val.placeId ||
      val.name ||
      val.address ||
      val.lat ||
      val.lng
    );
    if (anySet) {
      if (!val.name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["name"],
          message: "Schulname fehlt.",
        });
      }
      if (!val.address) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["address"],
          message: "Schuladresse fehlt.",
        });
      }
    }
  });

export type SchoolInput = z.infer<typeof SchoolSchema>;

// Canonical child fields — WITHOUT `.default()`. Defaults survive `.partial()`
// in Zod, so keeping them here would let a partial update overwrite untouched
// boolean columns. Defaults live only on the create-specific schema below.
const kindFieldsSchema = z.object({
  leosOne: z.boolean(),
  bescheid: optionalText(5000),
  sbIb: optionalText(SHORT_TEXT_MAX_LENGTH, tooLong("SB / IB")),
  approvedDirectHours: optionalHours(),
  approvedIndirectHours: optionalHours(),
  vorviertelstunde: z.boolean(),
  nachviertelstunde: z.boolean(),
  ausflugSchullandheim: z.boolean(),
  schweigepflichtsentbindung: z.boolean(),
  bemerkung: optionalText(5000),
  // No trailing `.transform()`: a transform placed after `.optional()` runs
  // on the `undefined` of an absent field and would coerce it to `null`,
  // clearing the Kostenträger on every partial update. `childFieldsFromCreate`
  // already maps a missing value to `null` for the create path.
  kostentraegerId: z.string().min(1).nullable().optional(),
  schoolId: z.string().min(1).nullable().optional(),
});

// Create accepts omitted booleans by falling back to defaults.
const kindFieldsCreateSchema = kindFieldsSchema.extend({
  leosOne: z.boolean().default(false),
  vorviertelstunde: z.boolean().default(false),
  nachviertelstunde: z.boolean().default(false),
  ausflugSchullandheim: z.boolean().default(false),
  schweigepflichtsentbindung: z.boolean().default(false),
});

/** The most characters a child's first or last name may have (#442). */
const CHILD_NAME_MAX_LENGTH = 100;

const stammdatenSchema = z.object({
  firstName: z
    .string()
    .trim()
    .min(1, "Vorname fehlt.")
    .max(CHILD_NAME_MAX_LENGTH, tooLong("Der Vorname", CHILD_NAME_MAX_LENGTH)),
  lastName: z
    .string()
    .trim()
    .min(1, "Nachname fehlt.")
    .max(CHILD_NAME_MAX_LENGTH, tooLong("Der Nachname", CHILD_NAME_MAX_LENGTH)),
});

export const BasicInfoStepSchema = stammdatenSchema;

export const AdministrationStepSchema = kindFieldsCreateSchema.pick({
  leosOne: true,
  bescheid: true,
  sbIb: true,
  approvedDirectHours: true,
  approvedIndirectHours: true,
  vorviertelstunde: true,
  nachviertelstunde: true,
  ausflugSchullandheim: true,
  schweigepflichtsentbindung: true,
  bemerkung: true,
  kostentraegerId: true,
});

export const CreateChildSchema = stammdatenSchema.merge(kindFieldsCreateSchema);
export type CreateChildInput = z.infer<typeof CreateChildSchema>;

export const UpdateChildSchema = stammdatenSchema
  .partial()
  .merge(kindFieldsSchema.partial());
export type UpdateChildInput = z.infer<typeof UpdateChildSchema>;

/**
 * A weekly block (a Zuweisung or a Stundenplan block) ends after it starts,
 * as an entry does (#580): 22:00-02:00 is refused, not stored.
 */
function blockEndsAfterStart(block: { startTime: string; endTime: string }) {
  return endsAfterStart(block.startTime, block.endTime);
}
const BLOCK_END_NOT_AFTER_START = {
  message: END_NOT_AFTER_START_ERROR,
  path: ["endTime"],
};

const weekday = z.number().int().min(0).max(6);

const assignmentFields = z.object({
  childId: z.string().min(1),
  profileId: z.string().min(1),
  weekday,
  startTime,
  endTime,
});

export const AssignmentSchema = assignmentFields.refine(
  blockEndsAfterStart,
  BLOCK_END_NOT_AFTER_START,
);
export type AssignmentInput = z.infer<typeof AssignmentSchema>;

/**
 * A change of a Zuweisung: its Schulbegleiter or times, each checked like a
 * new one's. Its child never changes, so a `childId` sent along is dropped.
 * Its weekday never changes either: no screen changes a saved Zuweisung, and
 * ChildrenFacade.updateAssignment refuses another. Whether the block the
 * change leaves ends after it starts depends on the stored times too: the
 * facade checks it.
 */
export const UpdateAssignmentSchema = assignmentFields
  .omit({ childId: true })
  .partial();
export type UpdateAssignmentInput = z.infer<typeof UpdateAssignmentSchema>;

const scheduleFields = z.object({
  childId: z.string().min(1),
  weekday,
  startTime,
  endTime,
});

export const ScheduleSchema = scheduleFields.refine(
  blockEndsAfterStart,
  BLOCK_END_NOT_AFTER_START,
);
export type ScheduleInput = z.infer<typeof ScheduleSchema>;

/**
 * A change of a Stundenplan block: its times, checked like a new block's
 * (#580). Its child never changes, so a `childId` sent along is dropped. Its
 * weekday never changes either: the calendar sends the stored one, and
 * ChildrenFacade.updateSchedule refuses another. The facade also checks that
 * the block the change leaves ends after it starts.
 */
export const UpdateScheduleSchema = scheduleFields
  .omit({ childId: true })
  .partial();
export type UpdateScheduleInput = z.infer<typeof UpdateScheduleSchema>;

export const AbsenceSchema = z.object({
  childId: z.string().min(1),
  date: isoDateSchema,
  note: optionalText(2000),
});
export type AbsenceInput = z.infer<typeof AbsenceSchema>;

/**
 * An admin's change of a sick day's note ("Notiz bearbeiten"): the note of a
 * sick report, with its limit (AbsenceSchema), sent every time and trimmed;
 * an empty one clears it. `version` is the sick day as the dialog showed it
 * (entryVersion), so a dialog opened before another change can't overwrite
 * that change.
 */
export const UpdateAbsenceNoteSchema = z.object({
  note: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    AbsenceSchema.shape.note.unwrap(),
  ),
  version: entryVersionSchema,
});
export type UpdateAbsenceNoteInput = z.infer<typeof UpdateAbsenceNoteSchema>;

/**
 * A Vertretung without a substitute: the calendar's forms show this before
 * they send anything, and the server refuses with the same words.
 */
export const SUBSTITUTE_REQUIRED = "Bitte den Vertreter wählen.";
const substituteProfileId = z.string().min(1, SUBSTITUTE_REQUIRED);

export const VertretungSchema = z.object({
  childId: z.string().min(1),
  substituteProfileId,
  date: isoDateSchema,
  // startTime / endTime are NOT provided by the caller — they are copied
  // directly from the ChildAssignment rows for that child+weekday.
});
export type VertretungInput = z.infer<typeof VertretungSchema>;

export const UpdateVertretungSchema = z.object({
  // Only the substitute can be changed; times always mirror the Zuweisung.
  substituteProfileId,
});
export type UpdateVertretungInput = z.infer<typeof UpdateVertretungSchema>;

// Kinder-Wizard UI state types — kept here per AGENTS.md ("Zod schemas and TS types").

export type ChildWizardFormState = {
  firstName: string;
  lastName: string;
  schoolId: string | null;
  leosOne: boolean;
  bescheid: string;
  sbIb: string;
  approvedDirectHours: string;
  approvedIndirectHours: string;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
  ausflugSchullandheim: boolean;
  schweigepflichtsentbindung: boolean;
  bemerkung: string;
  kostentraegerId: string | null;
};

export type ChildWizardErrors = Partial<
  Record<keyof ChildWizardFormState, string>
>;

export const CHILD_STEP_LABELS = [
  "Stammdaten",
  "Verwaltung",
  "Übersicht",
] as const;

export const EMPTY_CHILD_FORM: ChildWizardFormState = {
  firstName: "",
  lastName: "",
  schoolId: null,
  leosOne: false,
  bescheid: "",
  sbIb: "",
  approvedDirectHours: "",
  approvedIndirectHours: "",
  vorviertelstunde: false,
  nachviertelstunde: false,
  ausflugSchullandheim: false,
  schweigepflichtsentbindung: false,
  bemerkung: "",
  kostentraegerId: null,
};

/** The two approved-hours fields of a child. */
export type ApprovedHoursField =
  "approvedDirectHours" | "approvedIndirectHours";

/** What the forms call each field in their messages. */
const APPROVED_HOURS_NAMES: Record<ApprovedHoursField, string> = {
  approvedDirectHours: "Die genehmigte direkte Leistung",
  approvedIndirectHours: "Die genehmigte indirekte Leistung",
};

/**
 * Reads an approved-hours field as typed, like a Schulbegleiter's weekly
 * hours (src/lib/hours-input.ts): null for an empty field (no hours), the
 * number for "80", "12,5" or "12.5", and undefined for anything else
 * ("--80", "-", "abc", "6,555"), which is never saved: the forms refuse it
 * with approvedHoursError() (#577). Before, such text was saved as "no
 * hours". A minus before such a number gives the negative number, so the
 * schema refuses it with its own message ("Stunden dürfen nicht negativ
 * sein.") instead of saving "no hours" in its place (#443).
 */
export function parseApprovedHours(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("-")) return parseHoursText(trimmed);
  const hours = parseHoursText(trimmed.slice(1));
  return typeof hours === "number" ? -hours : undefined;
}

/**
 * Why the forms refuse an approved-hours field as typed, or undefined: text
 * that is not a number, or hours that are neither whole nor half (6,25 or
 * 6,555). Whole and half hours are what the field has always allowed (it
 * was a number field with steps of 0.5); whether a Bescheid may approve
 * quarter hours is to confirm (#577). A negative number is left to the
 * schema, which refuses it with its own message.
 */
export function approvedHoursError(
  field: ApprovedHoursField,
  raw: string,
): string | undefined {
  const name = APPROVED_HOURS_NAMES[field];
  const notHalf = `${name} muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5.`;
  const hours = parseApprovedHours(raw);
  if (hours === undefined) {
    // The digits after a minus are judged like the rest: "-6,555" has too
    // many decimals, "-" alone is no number.
    const digits = raw.trim().replace(/^-/, "");
    const invalid = `${name} muss eine Zahl sein, z. B. 80 oder 12,5.`;
    return hoursTextError(digits, { invalid, tooPrecise: notHalf }) ?? invalid;
  }
  if (hours !== null && hours > 0 && !Number.isInteger(hours * 2)) {
    return notHalf;
  }
  return undefined;
}

/** An entry's note, which the admin's dialog calls "Hinweis" (#401). */
export const ENTRY_NOTE_TOO_LONG = tooLong("Der Hinweis");

/**
 * An admin's new entry ("Eintrag" in the child's Historie). The Schulbegleiter
 * is named by their profile (`SchoolAssistantProfile.id`), as every admin
 * screen picks them, never by their account (`User.id`): the "Mitarbeiter"
 * list of the children page carries profile ids, which the assignment form
 * needs. The facade finds the account (createWorkEventAsAdmin).
 */
export const WorkEventSchema = z
  .object({
    childId: z.string().min(1),
    profileId: z.string().min(1),
    date: isoDateSchema,
    startTime,
    endTime,
    note: optionalText(SHORT_TEXT_MAX_LENGTH, ENTRY_NOTE_TOO_LONG),
  })
  .refine((v) => endsAfterStart(v.startTime, v.endTime), {
    message: END_NOT_AFTER_START_ERROR,
    path: ["endTime"],
  });
export type WorkEventInput = z.infer<typeof WorkEventSchema>;

/**
 * An admin's change of an entry: only the fields sent change. Whether the end
 * still lies after the start is checked against the stored entry
 * (ChildrenFacade.updateWorkEventAsAdmin), since a change may send only one of
 * the two times. So is the note's length (#401): a note stored before the
 * limit may be longer, and the dialog sends it back unchanged. `version` is
 * the entry's version the edit dialog showed (entryVersion): the change is
 * saved only if the entry is still that version. The Schulbegleiter never
 * changes: `userId` is accepted only so that a change naming another person
 * (an older dialog sent it) is refused with a clear message instead of being
 * saved without it.
 */
export const UpdateWorkEventSchema = z.object({
  version: entryVersionSchema,
  userId: z.string().min(1).optional(),
  date: isoDateSchema.optional(),
  startTime: startTime.optional(),
  endTime: endTime.optional(),
  note: optionalText(2000),
});
export type UpdateWorkEventInput = z.infer<typeof UpdateWorkEventSchema>;

/**
 * An own sick day an admin enters for a Schulbegleiter (decided 2026-12-21):
 * the person by their profile, the day and an optional note. The note keeps
 * to the limit of every entry note (#401).
 */
export const SickDaySchema = z.object({
  profileId: z.string().min(1),
  date: isoDateSchema,
  note: optionalText(SHORT_TEXT_MAX_LENGTH, ENTRY_NOTE_TOO_LONG),
});
export type SickDayInput = z.infer<typeof SickDaySchema>;

/**
 * An admin's change of an own sick day: its day and note only, saved only if
 * the sick day is still the version the dialog showed. An empty note clears
 * it. As for any entry, a new or changed note must fit the limit, and a
 * longer note stored before it may be sent back unchanged
 * (ChildrenFacade.updateSickDayAsAdmin).
 */
export const UpdateSickDaySchema = z.object({
  version: entryVersionSchema,
  date: isoDateSchema.optional(),
  note: optionalText(2000),
});
export type UpdateSickDayInput = z.infer<typeof UpdateSickDaySchema>;

/** Which year of a Schulbegleiter's sick days the admin's list shows. */
export const SickDayYearSchema = yearSchema;

/**
 * The other versions the admin was told a restore withdraws, and whether each
 * was confirmed (#396). The restore checks it again and refuses when it is no
 * longer true.
 */
export const ExpectedRestoreWithdrawalsSchema = z
  .array(z.object({ id: z.string().min(1).max(64), confirmed: z.boolean() }))
  .max(100);
export type ExpectedRestoreWithdrawals = z.infer<
  typeof ExpectedRestoreWithdrawalsSchema
>;

/**
 * Scopes the per-child Historie to a single month, or a whole year when
 * `month` is null ("Alle"). Keeps the history query — and its per-event
 * signature downloads — bounded instead of loading every event at once.
 */
export const HistoryQuerySchema = z.object({
  year: yearSchema,
  month: z.number().int().min(1).max(12).nullable(),
  // Date sort direction for the listed entries. "desc" = newest first.
  order: z.enum(["asc", "desc"]).default("desc"),
});
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>;

// ---------------------------------------------------------------------------
// Deleting a child (#422)
// ---------------------------------------------------------------------------

/**
 * The sentence an admin types before a child with anything stored about it
 * (entries, Zuweisungen, Stundenplan, sick days, Vertretungen, requests) is
 * deleted. The child's plan data goes with it; its entries stay in the
 * database, but without the child no export bills them any more. The dialog
 * shows the sentence and the server checks it again with
 * `matchesChildDeletionConfirmation`.
 */
export const CHILD_DELETION_CONFIRMATION_PHRASE =
  "Ich bestätige, dass das Kind gelöscht wird und seine Stunden danach nicht mehr abgerechnet werden können.";

export const CHILD_DELETION_CONFIRMATION_MISMATCH =
  "Bitte den Bestätigungssatz eingeben, um das Kind mit seinen Daten zu löschen.";

/** The refusal when the child is gone, e.g. another admin deleted it. */
export const CHILD_NOT_FOUND = "Kind nicht gefunden.";

/**
 * The refusal of a Schulbegleiter's own entry for a child that isn't theirs
 * that day, or that doesn't exist: the same message for both.
 */
export const CHILD_NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";

/** True when `typed` is the confirmation sentence, give or take case, umlauts and spaces. */
export function matchesChildDeletionConfirmation(
  typed: string | null | undefined,
): boolean {
  return matchesTypedConfirmation(typed, CHILD_DELETION_CONFIRMATION_PHRASE);
}

export const DeleteChildSchema = z.object({
  // Only required (and checked) when anything is stored about the child.
  confirmation: z.string().max(500).optional(),
});

export type DeleteChildInput = z.infer<typeof DeleteChildSchema>;

/** One month of a child's entries, which no export bills once the child is deleted. */
export type ChildDeletionMonth = {
  /** The first day of the month. */
  month: IsoDate;
  /**
   * Minutes of signed work and indirect work, as the child's Einsatznachweis
   * bills them: with the quarter hours, without "auffüllen".
   */
  signedMinutes: number;
  /** Minutes of entries not signed yet, as recorded (not billed until signed). */
  unsignedMinutes: number;
};

/**
 * What deleting a child does, computed from the database when the dialog
 * opens and again inside the deletion itself.
 *
 * Deleted with the child: its Zuweisungen, Stundenplan, sick days and
 * planned Vertretungen. Kept, but no longer linked to the child: its entries
 * (with their signatures) and the Vertretung and indirect-service requests
 * assigned to it.
 */
export type ChildDeletionSummary = {
  /** The live entries' hours per month, oldest first; empty without any. */
  months: ChildDeletionMonth[];
  entries: {
    /** Every entry of the child, deleted ones and earlier versions included. */
    total: number;
    /** Of those, deleted entries and earlier versions of corrected ones. */
    deleted: number;
  };
  assignments: number;
  scheduleEntries: number;
  sickDays: number;
  /** Planned Vertretungen: one per substitute and day, however many time blocks. */
  vertretungen: number;
  requests: { total: number; open: number };
  /** False only when nothing but the child itself is stored. */
  requiresTypedConfirmation: boolean;
};

/**
 * The search parameter that opens a child's delete dialog on the children
 * page (`?deleteChild=<child id>`). The page loads that child's deletion
 * summary with it, so the dialog shows what the server counts, for that
 * child only.
 */
export const DELETE_CHILD_PARAM = "deleteChild";

/**
 * The child a `?deleteChild=` link names: one non-empty id, or null for an
 * empty or repeated parameter, which opens no dialog.
 */
export function linkedDeleteChildId(
  value: string | string[] | null | undefined,
): string | null {
  const id = Array.isArray(value)
    ? value.length === 1
      ? value[0]
      : null
    : value;
  return id ? id : null;
}

/** The deletion summary the children page loaded for `?deleteChild=`. */
export type ChildDeletion = {
  childId: string;
  /** Null when there is no such child. */
  summary: ChildDeletionSummary | null;
};
