import { z } from "zod";
import { isoDateSchema } from "@/lib/iso-date-schema";
import type { IsoDate } from "@/lib/dates";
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
import { ownChildAnswerSchema } from "@/lib/own-child-answer";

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
    /**
     * The answer to the form's question when the name is that of a child
     * the Schulbegleiter sees (src/lib/own-child-answer.ts); none for any
     * other name.
     */
    ownChildAnswer: ownChildAnswerSchema.optional(),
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

/**
 * A child as the admin's lists and the child picker in Handlungsbedarf show
 * it: the name, and what tells it apart from a child of the same name (#400,
 * decided 2026-12-23). Nothing else of the child.
 */
export type ChildOption = {
  id: string;
  firstName: string;
  lastName: string;
  schoolName: string | null;
  kostentraegerName: string | null;
  /** The pool the child is in, if any. */
  poolName: string | null;
  /** The Schulbegleiter assigned to the child, one per Zuweisung. */
  assistantNames: string[];
};

/**
 * A row of the admin's list of Vertretung or indirect-service requests in
 * Handlungsbedarf (decided 2026-12-23):
 * - "open": the typed name matched no child, or several, or the
 *   Schulbegleiter said it is not the child of theirs with that name
 *   (decided 2026-12-24); the admin assigns a child or declines the request.
 * - "match": the typed name matched one child on submission; the entry is
 *   saved and billed, and waits for the admin to confirm the child, choose
 *   another one, or decline the request. Until then the Schulbegleiter sees
 *   it as an open request.
 */
export type QueueRow = {
  id: string;
  state: "open" | "match";
  date: IsoDate;
  startTime: string;
  endTime: string;
  substituteUserName: string;
  /** The name as typed. */
  childNameText: string;
  /** How many children an open request's typed name matches exactly. */
  matchingChildCount: number | null;
  /** The note of indirect service. */
  note: string | null;
  /**
   * The child of a match, with what tells it apart; null for an open
   * request, and when the child was deleted since.
   */
  child: ChildOption | null;
};

const idsToCheck = z
  .array(z.string().min(1))
  .max(500, "Bitte höchstens 500 Einträge auf einmal prüfen.")
  .default([]);

/**
 * What an admin confirms in Handlungsbedarf: requests matched on submission,
 * at least one.
 */
export const MarkRequestsCheckedSchema = z
  .object({ ids: idsToCheck })
  .refine((v) => v.ids.length > 0, {
    message: "Keine Einträge ausgewählt.",
  });

export type MarkRequestsCheckedInput = z.input<
  typeof MarkRequestsCheckedSchema
>;

/**
 * What a Schulbegleiter's submission by a child's name gives back: the entry
 * was saved for a child they already see that day, the one they confirmed
 * ("CREATED"), or it waits for an admin in Handlungsbedarf ("QUEUED"). Every
 * other name, and "Nein, ein anderes Kind", gets the same "QUEUED" answer,
 * whether or not it is the name of a child and was matched to it (decided
 * 2026-12-23 and 2026-12-24).
 */
export type CreateByNameResult = { status: "CREATED" } | { status: "QUEUED" };
