// lint-as: src/proxy.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Presentation must not import feature services or @/lib/prisma
import { prisma } from "@/lib/prisma";

export { prisma };
