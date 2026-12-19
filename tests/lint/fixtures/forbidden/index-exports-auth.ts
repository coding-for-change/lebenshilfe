// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: A feature index.ts is also loaded in the browser
// The better-auth server holds the auth secret and the database adapter.
export { auth } from "@/lib/auth";
