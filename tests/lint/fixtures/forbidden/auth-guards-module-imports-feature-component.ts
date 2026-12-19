// lint-as: src/lib/auth-guards.ts
// expect: boundaries/dependencies
// message: src/lib must not import features or use cases.
import * as preview from "@/features/schools/components/school-preview";

export { preview };
