// lint-as: src/components/ui/zz-lint-fixture.tsx
// expect: no-restricted-imports
// Types and enums from the generated client are fine, the client is not.
import { PrismaClient } from "@/generated/prisma/client";

export { PrismaClient };
