// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: must not import anything from another feature (holiday-plans)
import * as services from "@/features/holiday-plans/services";

export { services };
