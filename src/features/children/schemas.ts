import { z } from "zod";
import { isoDateSchema, yearSchema } from "@/lib/iso-date-schema";
import {
  END_NOT_AFTER_START_ERROR,
  endTimeSchema,
  endsAfterStart,
  startTimeSchema,
} from "@/lib/time-schema";

const INVALID_TIME_ERROR = "Ungültige Uhrzeit (HH:MM).";
const startTime = startTimeSchema(INVALID_TIME_ERROR);
const endTime = endTimeSchema(INVALID_TIME_ERROR);

const optionalText = (max: number) =>
  z
    .string()
    .max(max, "Eingabe ist zu lang.")
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const optionalHours = () =>
  z
    .number()
    .min(0, "Stunden dürfen nicht negativ sein.")
    .max(9999, "Stundenzahl ist zu groß.")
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
  sbIb: optionalText(200),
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

const stammdatenSchema = z.object({
  firstName: z.string().trim().min(1, "Vorname fehlt.").max(100),
  lastName: z.string().trim().min(1, "Nachname fehlt.").max(100),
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

const timeRange = z
  .object({ startTime, endTime })
  .refine((b) => endsAfterStart(b.startTime, b.endTime), {
    message: "Das Ende eines Blocks muss nach dem Beginn liegen.",
  });

/** Blocks of one day must not overlap (they are drawn as separate blocks). */
function noOverlap(
  blocks: { startTime: string; endTime: string }[],
  ctx: z.RefinementCtx,
) {
  const sorted = [...blocks].sort((a, b) =>
    a.startTime.localeCompare(b.startTime),
  );
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startTime < sorted[i - 1].endTime) {
      ctx.addIssue({
        code: "custom",
        message: `Blöcke überschneiden sich (${sorted[i - 1].startTime}–${sorted[i - 1].endTime} und ${sorted[i].startTime}–${sorted[i].endTime}).`,
      });
      return;
    }
  }
}

/** A weekly Stundenplan version, valid from `validFrom` on. */
export const WeeklyPlanSchema = z
  .object({
    childId: z.string().min(1),
    validFrom: isoDateSchema,
    blocks: z
      .array(
        timeRange.and(z.object({ weekday: z.number().int().min(0).max(6) })),
      )
      .max(70),
  })
  .superRefine((plan, ctx) => {
    for (let wd = 0; wd < 7; wd++) {
      noOverlap(
        plan.blocks.filter((b) => b.weekday === wd),
        ctx,
      );
    }
  });
export type WeeklyPlanInput = z.infer<typeof WeeklyPlanSchema>;

/** The Stundenplan of one date, replacing the weekly plan for that day. */
export const DayScheduleSchema = z
  .object({
    childId: z.string().min(1),
    date: isoDateSchema,
    blocks: z.array(timeRange).max(10),
  })
  .superRefine((day, ctx) => noOverlap(day.blocks, ctx));
export type DayScheduleInput = z.infer<typeof DayScheduleSchema>;

/**
 * The Zuweisung of one Schulbegleiter with a child on a date: all their
 * windows of that date (none = not there). "day" changes that date only;
 * "from" changes that weekday in every week from the date on. A window of
 * 00:00–23:59 means the whole Stundenplan.
 */
export const AssignmentChangeSchema = z
  .object({
    childId: z.string().min(1),
    profileId: z.string().min(1),
    date: isoDateSchema,
    scope: z.enum(["day", "from"]),
    blocks: z.array(timeRange).max(10),
  })
  .superRefine((change, ctx) => noOverlap(change.blocks, ctx));
export type AssignmentChangeInput = z.infer<typeof AssignmentChangeSchema>;

/** One Schulbegleiter's Zuweisung with a child on a date. */
export const AssignmentDateSchema = z.object({
  childId: z.string().min(1),
  profileId: z.string().min(1),
  date: isoDateSchema,
});

export const AbsenceSchema = z.object({
  childId: z.string().min(1),
  date: isoDateSchema,
  note: optionalText(2000),
});
export type AbsenceInput = z.infer<typeof AbsenceSchema>;

export const VertretungSchema = z.object({
  childId: z.string().min(1),
  substituteProfileId: z.string().min(1),
  /**
   * The Schulbegleiter replaced that date. Without one (older data) the
   * Vertretung replaces everyone assigned that day.
   */
  replacedProfileId: z.string().min(1).nullable().optional(),
  date: isoDateSchema,
  // startTime / endTime are NOT provided by the caller: they are the
  // replaced Schulbegleiter's Zuweisung within the Stundenplan of the date
  // (see vertretungSpans), or the whole Stundenplan without one.
});
export type VertretungInput = z.infer<typeof VertretungSchema>;

/**
 * Which Vertretung of a date to change or delete: the one for a replaced
 * Schulbegleiter, null = the older one replacing everyone, not given = all.
 */
export const ReplacedProfileIdSchema = z.string().min(1).nullable().optional();

export const UpdateVertretungSchema = z.object({
  // Only the substitute can be changed; the times follow the Zuweisung.
  substituteProfileId: z.string().min(1),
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

/** Parses a raw hours input string to a number, or null when empty/invalid. */
export function parseHoursInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export const WorkEventSchema = z
  .object({
    childId: z.string().min(1),
    userId: z.string().min(1),
    date: isoDateSchema,
    startTime,
    endTime,
    note: optionalText(2000),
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
 * the two times.
 */
export const UpdateWorkEventSchema = z.object({
  userId: z.string().min(1).optional(),
  date: isoDateSchema.optional(),
  startTime: startTime.optional(),
  endTime: endTime.optional(),
  note: optionalText(2000),
});
export type UpdateWorkEventInput = z.infer<typeof UpdateWorkEventSchema>;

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
