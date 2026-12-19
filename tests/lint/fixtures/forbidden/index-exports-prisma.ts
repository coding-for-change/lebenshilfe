// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: A feature index.ts is the feature's public API
// The database rule forbids this too; the index.ts rule comes later and names
// the fix.
export { prisma } from "@/lib/prisma";
