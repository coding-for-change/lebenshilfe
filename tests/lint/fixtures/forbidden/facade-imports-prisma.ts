// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Facades stay free of session context
// A facade reaches the database through its own services.
import { prisma } from "@/lib/prisma";

export { prisma };
