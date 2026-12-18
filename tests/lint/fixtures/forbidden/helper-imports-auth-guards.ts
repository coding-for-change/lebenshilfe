// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Feature helpers and schemas.ts are plain code
import * as authGuards from "@/lib/auth-guards";

export { authGuards };
