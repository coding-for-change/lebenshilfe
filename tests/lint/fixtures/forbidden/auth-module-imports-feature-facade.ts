// lint-as: src/lib/auth.ts
// expect: boundaries/dependencies
// message: src/lib must not import features or use cases.
import * as facade from "@/features/schools/facade";

export { facade };
