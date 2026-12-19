// lint-as: src/app/admin/children/page.tsx
// expect: boundaries/dependencies, no-restricted-imports
// message: Presentation must not import feature services or @/lib/prisma
// Every file in services/ is a service, not only services/index.ts.
import { listChildren } from "@/features/children/services/children";

export { listChildren };
