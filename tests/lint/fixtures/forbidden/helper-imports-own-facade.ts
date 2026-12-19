// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: Feature helpers and schemas.ts are plain code
// Helpers sit below the facade: the facade imports them, not the other way.
import * as facade from "@/features/schools/facade";

export { facade };
