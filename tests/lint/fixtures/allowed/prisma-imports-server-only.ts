// lint-as: src/lib/prisma.ts
// The server-only marker is an installed package, so the boundaries plugin
// sees it as external, not as an unknown local file.
import "server-only";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@/generated/prisma/client";

export const prisma = new PrismaClient({ adapter: new PrismaMariaDb({}) });
