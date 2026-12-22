// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
import { headers } from "next/headers";

export { headers };
