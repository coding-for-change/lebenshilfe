import { z } from "zod";
import { matchesTypedConfirmation } from "@/lib/typed-confirmation";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

export const PoolFieldsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name fehlt.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name")),
  schoolId: z.string().min(1, "Schule fehlt."),
  kostentraegerId: z.string().min(1, "Kostenträger fehlt."),
});

export type PoolFieldsInput = z.infer<typeof PoolFieldsSchema>;

export const CreatePoolSchema = PoolFieldsSchema;
export const UpdatePoolSchema = PoolFieldsSchema.partial();

export type CreatePoolInput = z.infer<typeof CreatePoolSchema>;
export type UpdatePoolInput = z.infer<typeof UpdatePoolSchema>;

export const SetPoolChildrenSchema = z.object({
  poolId: z.string().min(1),
  childIds: z.array(z.string().min(1)),
});

export const SetPoolAssistantsSchema = z.object({
  poolId: z.string().min(1),
  profileIds: z.array(z.string().min(1)),
});

export type SetPoolChildrenInput = z.infer<typeof SetPoolChildrenSchema>;
export type SetPoolAssistantsInput = z.infer<typeof SetPoolAssistantsSchema>;

// ---------------------------------------------------------------------------
// Deleting a pool (#397)
// ---------------------------------------------------------------------------

/**
 * The sentence an admin types before a pool with signed hours is deleted. The
 * hours stay in the database, but without their pool no export bills them any
 * more. The dialog shows the sentence and the server checks it again with
 * `matchesPoolDeletionConfirmation`.
 */
export const POOL_DELETION_CONFIRMATION_PHRASE =
  "Ich bestätige, dass diese Stunden danach nicht mehr abgerechnet werden können.";

export const POOL_DELETION_CONFIRMATION_MISMATCH =
  "Bitte geben Sie den Bestätigungssatz ein, um den Pool mit seinen unterschriebenen Stunden zu löschen.";

/**
 * A child or Schulbegleiter joined the pool between the deletion's read of
 * its members and its locks (`PoolsFacade.delete`). Nothing is deleted.
 */
export const POOL_CHANGED_DURING_DELETION =
  "Der Pool wurde gerade geändert. Es wurde nichts gelöscht. Bitte prüfen Sie ihn und versuchen Sie es erneut.";

/** True when `typed` is the confirmation sentence, give or take case, umlauts and spaces. */
export function matchesPoolDeletionConfirmation(
  typed: string | null | undefined,
): boolean {
  return matchesTypedConfirmation(typed, POOL_DELETION_CONFIRMATION_PHRASE);
}

export const DeletePoolSchema = z.object({
  // Only required (and checked) when the pool has signed hours.
  confirmation: z.string().max(500).optional(),
});

export type DeletePoolInput = z.infer<typeof DeletePoolSchema>;
