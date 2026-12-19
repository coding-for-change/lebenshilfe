// lint-as: src/lib/child-matching.ts
// expect: boundaries/dependencies
// message: src/lib must not import features or use cases.
import * as services from "@/features/schools/services";

export { services };
