// lint-as: src/lib/prisma.ts
// The server-only marker is an installed package, so the boundaries plugin
// sees it as external, not as an unknown local file.
import "server-only";
import { PrismaClient } from "@/generated/prisma";

export const prisma = new PrismaClient();
