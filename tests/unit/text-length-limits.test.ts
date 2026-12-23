import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";
import {
  CreateEventSchema,
  CreateIndirectByNameSchema,
  CreatePoolWorkEventSchema,
  SubmitMonthlyReportSchema,
} from "@/features/timesheet/schemas";
import {
  CreateIndirectPendingRequestSchema,
  CreateVertretungRequestSchema,
} from "@/features/vertretung-requests/schemas";
import {
  AdministrationStepSchema,
  UpdateChildSchema,
  WorkEventSchema,
} from "@/features/children/schemas";
import {
  CreateSchulbegleiterSchema,
  UpdateSchulbegleiterSchema,
} from "@/features/school-assistants/schemas";
import { CreatePoolSchema, UpdatePoolSchema } from "@/features/pools/schemas";
import { CostBearerSchema } from "@/features/cost-bearers/schemas";
import {
  CreateSchoolSchema,
  UpdateSchoolSchema,
} from "@/features/schools/schemas";
import {
  UpdateWorkshopSchema,
  WorkshopSchema,
} from "@/features/workshops/schemas";
import {
  CreateHolidayPlanSchema,
  UpdateHolidayPlanSchema,
} from "@/features/holiday-plans/schemas";
import { InviteAdminUserSchema } from "@/features/users/schemas";
import { CreateInvitationSchema } from "@/features/invitations/schemas";

// Every name, e-mail address, school address and Place ID, and every note on
// a time entry (the Schulbegleiter's own sick day included, decided
// 2026-12-21), holds at most 191 characters (#401): what Prisma's `String`
// holds on MySQL. Before, the inputs allowed 200 or 2,000 characters, or had
// no limit, so a longer value passed validation and then failed in the
// database with the generic error. Each field is tested at the server
// boundary, the schema its action parses: 191 characters pass, 192 are
// refused with a message that names the field.

const SIGNATURE = "A".repeat(120);
const MONDAY = "2026-11-02";

const NOTE = "Die Notiz ist zu lang (höchstens 191 Zeichen).";
const NAME = "Der Name ist zu lang (höchstens 191 Zeichen).";
const CHILD_NAME = "Der Name des Kindes ist zu lang (höchstens 191 Zeichen).";
const EMAIL = "Die E-Mail-Adresse ist zu lang (höchstens 191 Zeichen).";

/** A text of `length` characters, with no space a schema would trim. */
function text(length: number): string {
  return "Elterngespräch-mit-der-Lehrkraft-".repeat(10).slice(0, length);
}

/** A valid e-mail address of `length` characters. */
function email(length: number): string {
  const domain = "@example.test";
  return `${"x".repeat(length - domain.length)}${domain}`;
}

type Field = {
  what: string;
  schema: z.ZodType;
  /** The input with the field set to `value`. */
  input: (value: string) => unknown;
  path: (string | number)[];
  message: string;
  /** The value of a given length; plain text by default. */
  value?: (length: number) => string;
};

const FIELDS: Field[] = [
  // Notes on time entries, written by the Schulbegleiter.
  {
    what: "the note on a work entry",
    schema: CreateEventSchema,
    input: (note) => ({
      type: "WORK",
      date: MONDAY,
      childIds: ["child-1"],
      startTime: "08:00",
      endTime: "12:00",
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  {
    what: "the note on an indirect entry for a chosen child",
    schema: CreateEventSchema,
    input: (note) => ({
      type: "INDIRECT",
      date: MONDAY,
      childIds: ["child-1"],
      startTime: "13:00",
      endTime: "14:00",
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  {
    // It took 2,000 characters before (decided 2026-12-21).
    what: "the note on the Schulbegleiter's own sick day",
    schema: CreateEventSchema,
    input: (note) => ({
      type: "SICK",
      date: MONDAY,
      childIds: [],
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  {
    what: "the note on a pool work entry",
    schema: CreatePoolWorkEventSchema,
    input: (note) => ({
      date: MONDAY,
      startTime: "08:00",
      endTime: "12:00",
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  {
    what: "the note on an indirect entry by the child's name",
    schema: CreateIndirectByNameSchema,
    input: (note) => ({
      childNameText: "Mia Beispiel",
      date: MONDAY,
      startTime: "13:00",
      endTime: "14:00",
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  {
    what: "the note on an indirect-service request for the admin",
    schema: CreateIndirectPendingRequestSchema,
    input: (note) => ({
      childNameText: "Mia Beispiel",
      date: MONDAY,
      startTime: "13:00",
      endTime: "14:00",
      note,
      signaturePngBase64: SIGNATURE,
    }),
    path: ["note"],
    message: NOTE,
  },
  // The child's name as the Schulbegleiter types it.
  {
    what: "the child's name in a Vertretung",
    schema: CreateVertretungRequestSchema,
    input: (childNameText) => ({
      childNameText,
      date: MONDAY,
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    }),
    path: ["childNameText"],
    message: CHILD_NAME,
  },
  {
    what: "the child's name in an indirect entry",
    schema: CreateIndirectByNameSchema,
    input: (childNameText) => ({
      childNameText,
      date: MONDAY,
      startTime: "13:00",
      endTime: "14:00",
      note: "Elterngespräch",
      signaturePngBase64: SIGNATURE,
    }),
    path: ["childNameText"],
    message: CHILD_NAME,
  },
  {
    what: "the child's name in an indirect-service request",
    schema: CreateIndirectPendingRequestSchema,
    input: (childNameText) => ({
      childNameText,
      date: MONDAY,
      startTime: "13:00",
      endTime: "14:00",
      note: "Elterngespräch",
      signaturePngBase64: SIGNATURE,
    }),
    path: ["childNameText"],
    message: CHILD_NAME,
  },
  {
    what: "the supervisor's name at the monthly handover",
    schema: SubmitMonthlyReportSchema,
    input: (supervisorName) => ({
      year: 2026,
      month: 11,
      supervisorName,
      signaturePngBase64: SIGNATURE,
      entries: [],
    }),
    path: ["supervisorName"],
    message: NAME,
  },
  // An admin's entry and a child's master data.
  {
    what: "the note on an admin's new entry",
    schema: WorkEventSchema,
    input: (note) => ({
      childId: "child-1",
      profileId: "profile-1",
      date: MONDAY,
      startTime: "08:00",
      endTime: "12:00",
      note,
    }),
    path: ["note"],
    message: "Der Hinweis ist zu lang (höchstens 191 Zeichen).",
  },
  {
    what: "a child's SB / IB, in the wizard",
    schema: AdministrationStepSchema,
    input: (sbIb) => ({ sbIb }),
    path: ["sbIb"],
    message: "SB / IB ist zu lang (höchstens 191 Zeichen).",
  },
  {
    what: "a child's SB / IB, changed",
    schema: UpdateChildSchema,
    input: (sbIb) => ({ sbIb }),
    path: ["sbIb"],
    message: "SB / IB ist zu lang (höchstens 191 Zeichen).",
  },
  // Names and e-mail addresses the admins enter.
  {
    what: "a new Schulbegleiter's name",
    schema: CreateSchulbegleiterSchema,
    input: (name) => ({ name, email: "sam@example.test" }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a new Schulbegleiter's e-mail address",
    schema: CreateSchulbegleiterSchema,
    input: (address) => ({ name: "Sam Beispiel", email: address }),
    path: ["email"],
    message: EMAIL,
    value: email,
  },
  {
    what: "a Schulbegleiter's name, changed",
    schema: UpdateSchulbegleiterSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a new pool's name",
    schema: CreatePoolSchema,
    input: (name) => ({ name, schoolId: "school-1", kostentraegerId: "kt-1" }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a pool's name, changed",
    schema: UpdatePoolSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a Kostenträger's name",
    schema: CostBearerSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a Kostenträger's e-mail address",
    schema: CostBearerSchema,
    input: (address) => ({ name: "Bezirk", email: address }),
    path: ["email"],
    message: EMAIL,
    value: email,
  },
  {
    what: "a new school's name",
    schema: CreateSchoolSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: "Der Schulname ist zu lang (höchstens 191 Zeichen).",
  },
  {
    what: "a new school's address",
    schema: CreateSchoolSchema,
    input: (address) => ({ name: "Grundschule", address }),
    path: ["address"],
    message: "Die Schuladresse ist zu lang (höchstens 191 Zeichen).",
  },
  {
    what: "a new school's Google Place ID",
    schema: CreateSchoolSchema,
    input: (placeId) => ({ name: "Grundschule", placeId }),
    path: ["placeId"],
    message: "Die Google-Place-ID ist zu lang (höchstens 191 Zeichen).",
    value: (length) => "C".repeat(length),
  },
  {
    what: "a school's address, changed",
    schema: UpdateSchoolSchema,
    input: (address) => ({ address }),
    path: ["address"],
    message: "Die Schuladresse ist zu lang (höchstens 191 Zeichen).",
  },
  {
    what: "a new workshop's name",
    schema: WorkshopSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a workshop's name, changed",
    schema: UpdateWorkshopSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a new holiday plan's name",
    schema: CreateHolidayPlanSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "a holiday plan's name, changed",
    schema: UpdateHolidayPlanSchema,
    input: (name) => ({ name }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "an invited admin's name",
    schema: InviteAdminUserSchema,
    input: (name) => ({ name, email: "admin@example.test", role: "ADMIN" }),
    path: ["name"],
    message: NAME,
  },
  {
    what: "an invited admin's e-mail address",
    schema: InviteAdminUserSchema,
    input: (address) => ({ name: "Alex", email: address, role: "ADMIN" }),
    path: ["email"],
    message: EMAIL,
    value: email,
  },
  {
    what: "the e-mail address of an invitation the facade sends",
    schema: CreateInvitationSchema,
    input: (address) => ({ email: address, role: "ADMIN" }),
    path: ["email"],
    message: EMAIL,
    value: email,
  },
  {
    what: "the name on an invitation the facade sends",
    schema: CreateInvitationSchema,
    input: (name) => ({ email: "admin@example.test", role: "ADMIN", name }),
    path: ["name"],
    message: NAME,
  },
];

describe.each(FIELDS)(
  "$what",
  ({ schema, input, path, message, value = text }) => {
    it("takes 191 characters", () => {
      const fits = value(SHORT_TEXT_MAX_LENGTH);
      expect(fits).toHaveLength(191);

      const result = schema.safeParse(input(fits));

      expect(result.error?.issues).toBeUndefined();
      expect(result.data).toMatchObject(Object.fromEntries([[path[0], fits]]));
    });

    it("refuses 192 characters with a message that names the field", () => {
      const tooLong = value(SHORT_TEXT_MAX_LENGTH + 1);
      expect(tooLong).toHaveLength(192);

      const result = schema.safeParse(input(tooLong));

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path, message }),
      ]);
    });
  },
);
