// lint-as: src/lib/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: src/lib must not import features or use cases.
import * as serialize from "@/features/schools/serialize";

export { serialize };
