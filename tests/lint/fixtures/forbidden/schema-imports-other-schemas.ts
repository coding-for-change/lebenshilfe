// lint-as: src/features/schools/schemas.ts
// expect: boundaries/dependencies
// message: must not import anything from another feature (holiday-plans)
import * as holidayPlanSchemas from "@/features/holiday-plans/schemas";

export { holidayPlanSchemas };
