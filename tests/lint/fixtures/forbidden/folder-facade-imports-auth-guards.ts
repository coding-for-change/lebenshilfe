// lint-as: src/features/schools/facade/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: must be named facade.ts, actions.ts and services/**
// A facade split into a folder is not a facade to the layer map: it counts as
// a helper, which has the strictest rules, so it cannot escape the facade's.
import * as authGuards from "@/lib/auth-guards";

export { authGuards };
