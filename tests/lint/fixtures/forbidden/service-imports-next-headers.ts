// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
import { cookies } from "next/headers";

export { cookies };
