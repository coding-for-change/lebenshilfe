// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: A feature index.ts is also loaded in the browser
export { requireAdmin } from "@/lib/auth-guards";
