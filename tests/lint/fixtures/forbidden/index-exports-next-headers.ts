// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
export { cookies } from "next/headers";
