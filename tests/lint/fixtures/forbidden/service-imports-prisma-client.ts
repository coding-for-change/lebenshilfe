// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: no-restricted-imports
// message: Only src/lib/prisma.ts may use PrismaClient
import { PrismaClient } from "@/generated/prisma/client";

export const db = (options: ConstructorParameters<typeof PrismaClient>[0]) =>
  new PrismaClient(options);
