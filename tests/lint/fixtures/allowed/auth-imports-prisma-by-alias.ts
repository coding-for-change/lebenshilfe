// lint-as: src/lib/auth.ts
// src/lib/auth.ts may import the database client under any spelling (see
// auth-imports-prisma for the relative one it uses today).
import { prisma } from "@/lib/prisma";

export { prisma };
