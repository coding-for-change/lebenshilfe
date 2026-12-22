// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: Facades stay free of session context and import only downward
import * as preview from "@/features/schools/components/school-preview";

export { preview };
