import { z } from "zod";
import { Role } from "@/generated/prisma";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

export const RoleSchema = z.nativeEnum(Role);

export const CreateInvitationSchema = z.object({
  email: z
    .string()
    .email()
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Die E-Mail-Adresse")),
  role: RoleSchema.default(Role.SCHOOL_ASSISTANT),
});
