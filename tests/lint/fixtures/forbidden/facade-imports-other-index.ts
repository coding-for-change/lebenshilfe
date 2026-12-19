// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// Not even through the other feature's public index.
import * as holidayPlans from "@/features/holiday-plans";

export { holidayPlans };
