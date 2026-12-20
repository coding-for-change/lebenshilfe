import { z } from "zod";
import { isoDateSchema } from "@/lib/iso-date-schema";
import {
  END_NOT_AFTER_START_ERROR,
  endTimeSchema,
  endsAfterStart,
  startTimeSchema,
} from "@/lib/time-schema";
import {
  NOTE_TOO_LONG,
  SHORT_TEXT_MAX_LENGTH,
  tooLong,
} from "@/lib/text-limits";

const startTime = startTimeSchema("Ungültige Startzeit.");
const endTime = endTimeSchema("Ungültige Endzeit.");

/** A request whose end is not after its start is refused (#399). */
const endAfterStart = (v: { startTime: string; endTime: string }) =>
  endsAfterStart(v.startTime, v.endTime);
const endAfterStartError = {
  message: END_NOT_AFTER_START_ERROR,
  path: ["endTime"],
};

/** The child's name as the Schulbegleiter types it, for the admin to match. */
const childNameText = z
  .string()
  .min(2, "Name muss mindestens 2 Zeichen haben.")
  .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name des Kindes"));

export const CreateVertretungRequestSchema = z
  .object({
    childNameText,
    date: isoDateSchema,
    startTime,
    endTime,
    signaturePngBase64: z.string().min(1, "Unterschrift fehlt."),
  })
  .refine(endAfterStart, endAfterStartError);

export type CreateVertretungRequestInput = z.infer<
  typeof CreateVertretungRequestSchema
>;

export const ResolveVertretungRequestSchema = z.object({
  childId: z.string().min(1, "Kind muss ausgewählt werden."),
});

export type ResolveVertretungRequestInput = z.infer<
  typeof ResolveVertretungRequestSchema
>;

export const CreateIndirectPendingRequestSchema = z
  .object({
    childNameText,
    date: isoDateSchema,
    startTime,
    endTime,
    note: z
      .string()
      .trim()
      .min(1, "Notiz ist Pflicht (mind. 1 Zeichen).")
      .max(SHORT_TEXT_MAX_LENGTH, NOTE_TOO_LONG),
    signaturePngBase64: z.string().min(1, "Unterschrift fehlt."),
  })
  .refine(endAfterStart, endAfterStartError);

export type CreateIndirectPendingRequestInput = z.infer<
  typeof CreateIndirectPendingRequestSchema
>;

export const ResolveIndirectRequestSchema = z.object({
  childId: z.string().min(1, "Kind muss ausgewählt werden."),
});

export type ResolveIndirectRequestInput = z.infer<
  typeof ResolveIndirectRequestSchema
>;

export const VertretungPrefillLookupSchema = z.object({
  name: z.string(),
  date: isoDateSchema,
});

export type VertretungPrefillLookupInput = z.infer<
  typeof VertretungPrefillLookupSchema
>;

export type VertretungPrefillResult =
  | { matched: false }
  | {
      matched: true;
      startTime: string | null;
      endTime: string | null;
      vorviertelstunde: boolean;
      nachviertelstunde: boolean;
      /**
       * Only when the child's school is off that day (#424): the refusal
       * that saving the Vertretung would give, for the form to show first.
       */
      schoolOff?: string;
    };
