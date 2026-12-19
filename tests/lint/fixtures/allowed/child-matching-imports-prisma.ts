// lint-as: src/lib/child-matching.ts
// Queries children directly. Whether it moves into a feature service is an
// open decision; until then only facades and use cases may import it.
import { prisma } from "@/lib/prisma";

export { prisma };
