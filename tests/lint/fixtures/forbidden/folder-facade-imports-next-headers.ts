// lint-as: src/features/schools/facade/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
// A helper (here a folder-style facade) is held to the request-context rule by
// both checks, like a real facade.
import { headers } from "next/headers";

export { headers };
