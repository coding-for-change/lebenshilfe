// lint-as: src/features/schools/schemas.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Only the facade may call the feature's services
import { listSchools } from "@/features/schools/services";

export { listSchools };
