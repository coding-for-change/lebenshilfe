import { z } from "zod";
import type { IsoDate } from "@/lib/dates";

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Ungültiges Datum.");

export const WorkshopSelectionSchema = z.object({
  workshopId: z.string().min(1),
  attendedOn: dateStringSchema,
});

export type WorkshopSelectionInput = z.infer<typeof WorkshopSelectionSchema>;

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
    .nullable()
    .optional(),
  zvNeuNachBescheid: z.boolean(),
  zvNeuNote: z.string().max(2000, "Notiz ist zu lang.").nullable().optional(),
  introductionDay: dateStringSchema.nullable().optional(),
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
  name: z.string().trim().min(1, "Name fehlt.").max(200),
  email: z.string().trim().toLowerCase().email("Ungültige E-Mail-Adresse."),
});

const sharedRefinement = (
  val: { zvNeuNachBescheid: boolean; zvNeuNote?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (val.zvNeuNachBescheid && !val.zvNeuNote?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["zvNeuNote"],
      message: "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.",
    });
  }
};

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
  "Bitte gib den Bestätigungssatz ein, um den Schulbegleiter mit allen Einträgen zu löschen.";

// Folds what a keyboard (especially a phone keyboard) may change without the
// meaning changing: case, ä/ö/ü written as ae/oe/ue, ß as ss, commas and
// periods, and any run of spaces.
function normalizeConfirmation(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const NORMALIZED_PHRASE = normalizeConfirmation(DELETION_CONFIRMATION_PHRASE);

/** True when `typed` is the confirmation phrase, give or take case, umlauts and spaces. */
export function matchesDeletionConfirmation(
  typed: string | null | undefined,
): boolean {
  if (typeof typed !== "string") return false;
  return normalizeConfirmation(typed) === NORMALIZED_PHRASE;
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
