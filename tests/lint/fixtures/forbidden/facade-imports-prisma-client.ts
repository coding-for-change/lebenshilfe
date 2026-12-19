// lint-as: src/features/schools/facade.ts
// expect: no-restricted-imports
// message: Only src/lib/prisma.ts may use PrismaClient
import { PrismaClient } from "@/generated/prisma";

export const db = new PrismaClient();
