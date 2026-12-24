import { z } from "zod";
import { EventType } from "@/generated/prisma";
import { isWeekend, parseIsoDate } from "@/lib/dates";
import { entryVersionSchema } from "@/lib/entry-version";
import { isoDateSchema, yearSchema } from "@/lib/iso-date-schema";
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

const INVALID_TIME_ERROR = "Ungültige Zeit.";

const signatureSchema = z
  .string()
  .min(100, "Unterschrift fehlt.")
  .refine(
    (v) => v.startsWith("data:image/") || /^[A-Za-z0-9+/=\n\r]+$/.test(v),
    "Ungültige Signatur.",
  );

/** The child's name as the Schulbegleiter types it. */
const childNameTextSchema = z
  .string()
  .min(2, "Name muss mindestens 2 Zeichen haben.")
  .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name des Kindes"));

export const CreateEventSchema = z
  .object({
    type: z.nativeEnum(EventType),
    date: isoDateSchema,
    childIds: z.array(z.string().min(1)).default([]),
    startTime: startTimeSchema(INVALID_TIME_ERROR).optional(),
    endTime: endTimeSchema(INVALID_TIME_ERROR).optional(),
    // Every note the Schulbegleiter writes on an entry, the one on their own
    // sick day included (decided 2026-12-21; it took 2,000 before).
    note: z.string().max(SHORT_TEXT_MAX_LENGTH, NOTE_TOO_LONG).optional(),
    signaturePngBase64: signatureSchema,
  })
  .superRefine((val, ctx) => {
    const requireTimes = () => {
      if (!val.startTime)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["startTime"],
          message: "Startzeit fehlt.",
        });
      if (!val.endTime)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["endTime"],
          message: "Endzeit fehlt.",
        });
      if (
        val.startTime &&
        val.endTime &&
        !endsAfterStart(val.startTime, val.endTime)
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["endTime"],
          message: END_NOT_AFTER_START_ERROR,
        });
    };

    if (val.type === "WORK") {
      if (val.childIds.length < 1)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["childIds"],
          message: "Mindestens ein Kind auswählen.",
        });
      if (isWeekend(parseIsoDate(val.date)))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["date"],
          message: "Reguläre Arbeit ist nur an Werktagen möglich.",
        });
      requireTimes();
    }

    if (val.type === "INDIRECT") {
      if (val.childIds.length !== 1)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["childIds"],
          message: "Für eine indirekte Leistung genau ein Kind auswählen.",
        });
      if (!val.note || val.note.trim().length < 1)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["note"],
          message: "Notiz ist Pflicht (mind. 1 Zeichen).",
        });
      requireTimes();
    }

    if (val.type === "SICK") {
      if (val.childIds.length !== 0)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["childIds"],
          message: "Bei Krankheit darf kein Kind gewählt werden.",
        });
      if (val.startTime || val.endTime)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["startTime"],
          message: "Krankheit ist ganztägig.",
        });
    }
  });

export type CreateEventInput = z.infer<typeof CreateEventSchema>;

/** An entry as a dialog showed it: its id and version (entryVersion). */
const shownEntrySchema = z.object({
  id: z.string().min(1),
  version: entryVersionSchema,
});

export const SubmitMonthlyReportSchema = z.object({
  year: yearSchema,
  month: z.number().int().min(1).max(12),
  supervisorName: z
    .string()
    .trim()
    .min(1, "Name fehlt.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name")),
  signaturePngBase64: signatureSchema,
  // The month's entries the dialog counted, each with its version: the
  // teacher signs only the month as it was shown (#524, handover-as-shown.ts).
  // Empty for a month without entries.
  entries: z.array(shownEntrySchema),
});

export type SubmitMonthlyReportInput = z.infer<
  typeof SubmitMonthlyReportSchema
>;

// A Schulbegleiter confirms admin-created/edited work entries by re-signing
// them. One signature applies to all listed (still-unconfirmed) entries. Each
// comes with the version the dialog showed (entryVersion): the signature
// covers only what the Schulbegleiter saw (#491).
export const ConfirmWorkEventsSchema = z.object({
  entries: z.array(shownEntrySchema).min(1, "Keine Einträge ausgewählt."),
  signaturePngBase64: signatureSchema,
});

export type ConfirmWorkEventsInput = z.infer<typeof ConfirmWorkEventsSchema>;

// INDIRECT entry created by free-text child name. The SB types the child's
// name (same UX as a Vertretung free-text entry). For the name of a child the
// SB supports or covers that day, the form asks whether that child is meant
// (`ownChildAnswer`, src/lib/own-child-answer.ts): "Ja" saves it at once,
// "Nein" sends it to the admin's queue, as any other name does
// (src/use-cases/create-indirect-event-by-name.ts).
export const CreateIndirectByNameSchema = z
  .object({
    childNameText: childNameTextSchema,
    date: isoDateSchema,
    startTime: startTimeSchema(INVALID_TIME_ERROR),
    endTime: endTimeSchema(INVALID_TIME_ERROR),
    note: z
      .string()
      .trim()
      .min(1, "Notiz ist Pflicht (mind. 1 Zeichen).")
      .max(SHORT_TEXT_MAX_LENGTH, NOTE_TOO_LONG),
    signaturePngBase64: signatureSchema,
    ownChildAnswer: ownChildAnswerSchema.optional(),
  })
  .refine((v) => endsAfterStart(v.startTime, v.endTime), {
    message: END_NOT_AFTER_START_ERROR,
    path: ["endTime"],
  });

export type CreateIndirectByNameInput = z.infer<
  typeof CreateIndirectByNameSchema
>;

// Pool work entry: the SB records only when they were active, not for which
// child. No childId; one WORK Event is stored against the SB's pool.
export const CreatePoolWorkEventSchema = z
  .object({
    date: isoDateSchema,
    startTime: startTimeSchema(INVALID_TIME_ERROR),
    endTime: endTimeSchema(INVALID_TIME_ERROR),
    note: z.string().max(SHORT_TEXT_MAX_LENGTH, NOTE_TOO_LONG).optional(),
    signaturePngBase64: signatureSchema,
  })
  .superRefine((val, ctx) => {
    if (isWeekend(parseIsoDate(val.date)))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["date"],
        message: "Reguläre Arbeit ist nur an Werktagen möglich.",
      });
    if (!endsAfterStart(val.startTime, val.endTime))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endTime"],
        message: END_NOT_AFTER_START_ERROR,
      });
  });

export type CreatePoolWorkEventInput = z.infer<
  typeof CreatePoolWorkEventSchema
>;
