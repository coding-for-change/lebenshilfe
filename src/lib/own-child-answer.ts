import { z } from "zod";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";

/**
 * The Schulbegleiter's answer to the entry form's question about a typed
 * child's name (decided 2026-12-24). When the name they type for a Vertretung
 * or for indirect service is that of a child they see anyway (one they
 * support with a Zuweisung, or one with a Vertretung planned for them that
 * day), the form asks "Meinen Sie das Kind …, das Sie begleiten?" before it
 * saves:
 * - `{ answer: "yes", childId }`: "Ja", or one of two such children picked.
 *   The server saves the entry for that child, after checking that it is one
 *   of the caller's children of that day with that name.
 * - `{ answer: "no" }`: "Nein, ein anderes Kind". The entry goes to the
 *   admins' queue as open, as for a name of none of their children.
 * The form asks whether or not a child elsewhere has the name too, so the
 * question tells the Schulbegleiter nothing they don't know. Shared by the
 * Vertretung and the indirect-service forms and their schemas.
 */
export const ownChildAnswerSchema = z.discriminatedUnion("answer", [
  z.object({
    answer: z.literal("yes"),
    childId: z.string().min(1).max(SHORT_TEXT_MAX_LENGTH),
  }),
  z.object({ answer: z.literal("no") }),
]);

export type OwnChildAnswer = z.infer<typeof ownChildAnswerSchema>;
