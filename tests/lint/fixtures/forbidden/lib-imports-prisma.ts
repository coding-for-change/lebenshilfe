// lint-as: src/lib/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Only feature services may import @/lib/prisma
// Only src/lib/auth.ts and src/lib/child-matching.ts may (see allowed/).
import { prisma } from "@/lib/prisma";

export { prisma };
