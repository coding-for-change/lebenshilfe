// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Feature helpers and schemas.ts are plain code
import { auth } from "@/lib/auth";

export { auth };
