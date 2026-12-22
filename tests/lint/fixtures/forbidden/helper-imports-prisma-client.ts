// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: no-restricted-imports
// message: Only src/lib/prisma.ts may use PrismaClient
// A subpath of the generated client is caught too.
import { PrismaClient } from "@/generated/prisma/client";

export const db = (options: ConstructorParameters<typeof PrismaClient>[0]) =>
  new PrismaClient(options);
