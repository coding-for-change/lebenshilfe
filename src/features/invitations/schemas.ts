import { z } from "zod";
import { Role } from "@/generated/prisma/browser";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

export const RoleSchema = z.nativeEnum(Role);

export const CreateInvitationSchema = z.object({
  email: z
    .string()
    .email()
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Die E-Mail-Adresse")),
  role: RoleSchema.default(Role.SCHOOL_ASSISTANT),
  // The name the admin entered for a new Admin or Hauptadmin; sign-up takes
  // it. Null for a Schulbegleiter: their name is in their profile.
  name: z
    .string()
    .trim()
    .min(1, "Name fehlt.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name"))
    .nullable()
    .default(null),
});
