// lint-as: src/features/schools/facade.tsx
// expect: boundaries/dependencies, no-restricted-imports
// message: must be named facade.ts, actions.ts and services/**
import * as authGuards from "@/lib/auth-guards";

export { authGuards };
