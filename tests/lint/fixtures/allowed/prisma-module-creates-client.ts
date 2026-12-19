// lint-as: src/lib/prisma.ts
// The one place that creates the database client.
import { PrismaClient } from "@/generated/prisma";

export const prisma = new PrismaClient();
