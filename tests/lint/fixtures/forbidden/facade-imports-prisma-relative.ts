// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Database access goes through a feature's services and facade.
// A relative path is caught by the second check too.
// @ts-expect-error -- resolves only at the lint-as path.
import { prisma } from "../../lib/prisma";

export { prisma };
