// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Feature helpers and schemas.ts are plain code
// A helper next to the facade must not read the database: pages may import
// helpers, so this would be a route to the database that skips the facade.
import { prisma } from "@/lib/prisma";

export const listAllSchools = () => prisma.school.findMany();
