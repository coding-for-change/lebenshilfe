// lint-as: src/features/schools/components/zz-lint-fixture.tsx
// expect: boundaries/dependencies, no-restricted-imports
// message: Presentation must not import feature services or @/lib/prisma
// Components get no type-only exemption: the second check for helpers (which
// allows service types) must not reach src/features/*/components/.
import type { SchoolWithRelations } from "@/features/schools/services";

export type { SchoolWithRelations };
