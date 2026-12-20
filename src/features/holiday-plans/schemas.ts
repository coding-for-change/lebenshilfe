import { z } from "zod";
import { isoDateSchema } from "@/lib/iso-date-schema";

const optionalString = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "Eingabe ist zu lang.")
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const END_BEFORE_START_ERROR =
  "Enddatum darf nicht vor dem Startdatum liegen.";

const entryRange = z
  .object({
    name: optionalString(200),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
  })
  .superRefine((val, ctx) => {
    if (val.endDate < val.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endDate"],
        message: END_BEFORE_START_ERROR,
      });
    }
  });

export const HolidayPlanFieldsSchema = z.object({
  name: z.string().trim().min(1, "Name fehlt.").max(200),
});

// Create accepts an optional initial set of holiday ranges.
export const CreateHolidayPlanSchema = z.object({
  name: z.string().trim().min(1, "Name fehlt.").max(200),
  entries: z.array(entryRange).optional(),
});
export type CreateHolidayPlanInput = z.infer<typeof CreateHolidayPlanSchema>;

export const UpdateHolidayPlanSchema = HolidayPlanFieldsSchema.partial();
export type UpdateHolidayPlanInput = z.infer<typeof UpdateHolidayPlanSchema>;

export const HolidayEntrySchema = z
  .object({
    planId: z.string().min(1),
    name: optionalString(200),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
  })
  .superRefine((val, ctx) => {
    if (val.endDate < val.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endDate"],
        message: END_BEFORE_START_ERROR,
      });
    }
  });
export type HolidayEntryInput = z.infer<typeof HolidayEntrySchema>;

// A change sends only the fields it changes, like a workshop's: a field left
// out keeps its stored value, and `name: null` or an empty name clears the
// name. A start or end sent alone is checked against the stored other end in
// the facade.
export const UpdateHolidayEntrySchema = z
  .object({
    name: optionalString(200),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.startDate && val.endDate && val.endDate < val.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endDate"],
        message: END_BEFORE_START_ERROR,
      });
    }
  });
export type UpdateHolidayEntryInput = z.infer<typeof UpdateHolidayEntrySchema>;

/**
 * Why a plan that schools still use is not deleted (#424): its holidays
 * decide on which days the children of those schools can have direct work,
 * and without a plan nothing is refused.
 */
export function holidayPlanInUseError(schoolCount: number): string {
  return `Der Ferienplan wird noch von ${schoolCount} ${
    schoolCount === 1 ? "Schule" : "Schulen"
  } verwendet und kann nicht gelöscht werden. Bitte zuerst unter „Schulen“ einen anderen Ferienplan zuweisen.`;
}
