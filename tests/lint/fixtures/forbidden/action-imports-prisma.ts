// lint-as: src/features/schools/actions.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Server actions and use cases must not import
// The database rule forbids this too; the action rule comes later and names
// the fix.
import { prisma } from "@/lib/prisma";

export { prisma };
