import { z } from "zod";
import { Role } from "@/generated/prisma/browser";
import { SHORT_TEXT_MAX_LENGTH, tooLong } from "@/lib/text-limits";

export const UserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email(),
  role: z.enum(Role),
});

export const InviteAdminUserSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name fehlt.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Der Name")),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Ungültige E-Mail-Adresse.")
    .max(SHORT_TEXT_MAX_LENGTH, tooLong("Die E-Mail-Adresse")),
  role: z.enum(Role).refine((r) => r === Role.ADMIN || r === Role.OWNER, {
    message: "Rolle muss ADMIN oder OWNER sein.",
  }),
});

export type InviteAdminUserInput = z.infer<typeof InviteAdminUserSchema>;
