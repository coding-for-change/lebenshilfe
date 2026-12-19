// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: must not import anything from another feature (holiday-plans)
import * as services from "@/features/holiday-plans/services";

export { services };
