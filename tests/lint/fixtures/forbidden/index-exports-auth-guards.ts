// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: A feature index.ts is the feature's public API
export { requireAdmin } from "@/lib/auth-guards";
