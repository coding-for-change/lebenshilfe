import { z } from "zod";
import type { IsoDate } from "@/lib/dates";
import { isoDateSchema } from "@/lib/iso-date-schema";
import { matchesTypedConfirmation } from "@/lib/typed-confirmation";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

export const WorkshopSelectionSchema = z.object({
  workshopId: z.string().min(1),
  attendedOn: isoDateSchema,
});

export type WorkshopSelectionInput = z.infer<typeof WorkshopSelectionSchema>;

export const WEEKLY_HOURS_TOO_PRECISE =
  "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.";

/**
 * Whether `hours` has at most two decimals, as many as the column holds
 * (Decimal(5,2)): a third would be rounded without a word, 7.125 saved as
 * 7.13. Counted in hundredths with a small tolerance, since numbers such as
 * 0.1 or 7.13 are not exact in binary (7.13 × 100 is 713.0000000000001).
 */
function hasAtMostTwoDecimals(hours: number): boolean {
  const hundredths = hours * 100;
  return Math.abs(hundredths - Math.round(hundredths)) < 1e-6;
}

// Canonical profile fields — deliberately WITHOUT `.default()`. A `.default()`
// survives `.partial()` in Zod, so a partial update parse would silently
// inject `false`/`[]` for untouched fields and overwrite stored data. Defaults
// belong only on the create-specific schema below.
const profileFieldsSchema = z.object({
  leosOne: z.boolean(),
  outlook: z.boolean(),
  weeklyHours: z
    .number()
    .min(0, "Stunden dürfen nicht negativ sein.")
    .max(168, "Maximal 168 Stunden pro Woche.")
    .refine(hasAtMostTwoDecimals, WEEKLY_HOURS_TOO_PRECISE)
    .nullable()
    .optional(),
  zvNeuNachBescheid: z.boolean(),
  zvNeuNote: z.string().max(2000, "Notiz ist zu lang.").nullable().optional(),
  introductionDay: isoDateSchema.nullable().optional(),
  workshops: z.array(WorkshopSelectionSchema),
});

// Create accepts omitted booleans/workshops by falling back to defaults.
const profileFieldsCreateSchema = profileFieldsSchema.extend({
  leosOne: z.boolean().default(false),
  outlook: z.boolean().default(false),
  zvNeuNachBescheid: z.boolean().default(false),
  workshops: z.array(WorkshopSelectionSchema).default([]),
});

const stammdatenSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name fehlt.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name")),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Ungültige E-Mail-Adresse.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Die E-Mail-Adresse")),
});

export const ZV_NOTE_REQUIRED =
  "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.";

/** Whether "ZV neu nach Bescheid" with this note breaks the rule above. */
export function lacksZvNote(
  zvNeuNachBescheid: boolean,
  zvNeuNote: string | null | undefined,
): boolean {
  return zvNeuNachBescheid && !zvNeuNote?.trim();
}

const sharedRefinement = (
  val: { zvNeuNachBescheid: boolean; zvNeuNote?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (lacksZvNote(val.zvNeuNachBescheid, val.zvNeuNote)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["zvNeuNote"],
      message: ZV_NOTE_REQUIRED,
    });
  }
};

// ---------------------------------------------------------------------------
// The weekly hours as typed
// ---------------------------------------------------------------------------

export const WEEKLY_HOURS_INVALID =
  "Die Stunden pro Woche müssen eine Zahl sein, z. B. 20 oder 12,5.";

/**
 * Whole hours, or hours with a decimal comma or point and at most two
 * decimals: "20", "12,5", "7.25". Comma and point both separate the
 * decimals. Two decimals are what the column holds (Decimal(5,2)): a third
 * would be rounded without a word, "7,125" saved as 7,13. The number of
 * whole hours is not limited here: "1000" is read as 1000, and the schema
 * refuses it with its own limit ("Maximal 168 Stunden pro Woche.").
 */
const WEEKLY_HOURS_PATTERN = /^\d+(?:[.,]\d{1,2})?$/;

/** A number with more than two decimals: "7,125", "1.000". */
const TOO_MANY_DECIMALS_PATTERN = /^\d+[.,]\d{3,}$/;

/**
 * The weekly hours an admin typed into the wizard or the detail sheet: null
 * for an empty field (no hours), the number for "20", "12,5" or "7.25", and
 * undefined for anything else ("12abc", "1.2.3", "abc", "7,125"). Undefined
 * is never saved, neither as the number the text starts with nor as "no
 * hours" (#436), nor rounded: the forms refuse it with weeklyHoursError().
 */
export function parseWeeklyHours(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!WEEKLY_HOURS_PATTERN.test(trimmed)) return undefined;
  return Number(trimmed.replace(",", "."));
}

/**
 * Why the forms refuse the weekly hours as typed, or undefined when
 * parseWeeklyHours() reads them: more than two decimals, which can't be
 * stored exactly (WEEKLY_HOURS_TOO_PRECISE), or text that is not a number
 * (WEEKLY_HOURS_INVALID).
 */
export function weeklyHoursError(raw: string): string | undefined {
  if (parseWeeklyHours(raw) !== undefined) return undefined;
  return TOO_MANY_DECIMALS_PATTERN.test(raw.trim())
    ? WEEKLY_HOURS_TOO_PRECISE
    : WEEKLY_HOURS_INVALID;
}

export const CreateSchulbegleiterSchema = stammdatenSchema
  .merge(profileFieldsCreateSchema)
  .superRefine(sharedRefinement);

export type CreateSchoolAssistantInput = z.infer<
  typeof CreateSchulbegleiterSchema
>;

// Email is intentionally omitted — it's the stable identity for the linked
// invitation/account.
export const UpdateSchulbegleiterSchema = z
  .object({ name: stammdatenSchema.shape.name.optional() })
  .merge(profileFieldsSchema.partial());

export type UpdateSchoolAssistantInput = z.infer<
  typeof UpdateSchulbegleiterSchema
>;

export const BasicInfoStepSchema = stammdatenSchema;
export const VertragStepSchema = profileFieldsCreateSchema
  .pick({
    leosOne: true,
    outlook: true,
    weeklyHours: true,
    zvNeuNachBescheid: true,
    zvNeuNote: true,
    introductionDay: true,
  })
  .superRefine(sharedRefinement);
export const WorkshopsStepSchema = profileFieldsCreateSchema.pick({
  workshops: true,
});

// ---------------------------------------------------------------------------
// Deleting a Schulbegleiter
// ---------------------------------------------------------------------------

/**
 * The sentence an admin types before a Schulbegleiter with an account (and so
 * with entries and monthly reports) is deleted. The dialog shows it and the
 * server checks it again with `matchesDeletionConfirmation`.
 */
export const DELETION_CONFIRMATION_PHRASE =
  "Ich bestätige, dass alle Einträge des Schulbegleiters mitgelöscht werden";

export const DELETION_CONFIRMATION_MISMATCH =
  "Bitte geben Sie den Bestätigungssatz ein, um den Schulbegleiter mit allen Einträgen zu löschen.";

/** True when `typed` is the confirmation phrase, give or take case, umlauts and spaces. */
export function matchesDeletionConfirmation(
  typed: string | null | undefined,
): boolean {
  return matchesTypedConfirmation(typed, DELETION_CONFIRMATION_PHRASE);
}

export const DeleteSchulbegleiterSchema = z.object({
  // Only required (and checked) when the deletion takes an account with it.
  confirmation: z.string().max(500).optional(),
});

export type DeleteSchoolAssistantInput = z.infer<
  typeof DeleteSchulbegleiterSchema
>;

/**
 * What deleting a Schulbegleiter removes, computed from the database right
 * before the dialog opens and again inside the deletion itself.
 *
 * `account`:
 * - "none": the invitation was never accepted, there is no login.
 * - "deleted": the login goes too, with every entry, monthly report and request.
 * - "kept": the account has since become an Admin or Hauptadmin; only the
 *   Schulbegleiter profile is removed, the account and its entries stay.
 */
export type SchoolAssistantDeletionSummary = {
  account: "none" | "deleted" | "kept";
  requiresTypedConfirmation: boolean;
  entries: {
    total: number;
    signed: number;
    /** null without entries. */
    firstDate: IsoDate | null;
    lastDate: IsoDate | null;
    /** Earlier versions of edited or removed signed entries, kept for history. */
    history: number;
  };
  monthlyReports: number;
  requests: { total: number; open: number };
  /** Number of children the Schulbegleiter is assigned to. */
  assignedChildren: number;
  vertretungen: number;
  workshopAttendances: number;
};
