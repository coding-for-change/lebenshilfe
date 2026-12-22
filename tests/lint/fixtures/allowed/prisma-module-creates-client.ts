// lint-as: src/lib/prisma.ts
// The one place that creates the database client.
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@/generated/prisma/client";

export const prisma = new PrismaClient({ adapter: new PrismaMariaDb({}) });
