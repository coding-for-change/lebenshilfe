// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Services are dumb data access
import * as authGuards from "@/lib/auth-guards";

export { authGuards };
