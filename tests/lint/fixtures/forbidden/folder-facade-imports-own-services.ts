// lint-as: src/features/schools/facade/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: must be named facade.ts, actions.ts and services/**
// The error names the fix: a facade has to be src/features/<x>/facade.ts.
import { listSchools } from "@/features/schools/services";

export { listSchools };
