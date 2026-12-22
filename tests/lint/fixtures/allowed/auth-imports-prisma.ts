// lint-as: src/lib/auth.ts
// better-auth's Prisma adapter needs the database client.
// @ts-expect-error -- resolves only at the lint-as path.
import { prisma } from "./prisma";
import { Role } from "@/generated/prisma/client";

export { prisma, Role };
