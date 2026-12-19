// lint-as: src/components/ui/zz-lint-fixture.tsx
// expect: boundaries/dependencies, no-restricted-imports
// message: Presentation must not import feature services or @/lib/prisma
// services/children.ts, not services/index.ts: every file in services/ is a
// service.
import { listChildren } from "@/features/children/services/children";
import { prisma } from "@/lib/prisma";

export { listChildren, prisma };
